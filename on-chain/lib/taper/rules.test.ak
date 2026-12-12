//// Unit and property tests for Taper's rules, including the attacks in
//// spec/taper.md §8. `fail` tests pass only if the transaction is rejected.

use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/dao/utils.{token_name_from_ref}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use taper/rules.{price_at, validate_buy, validate_create, validate_settle}
use taper/types.{AuctionDatum, FeeConfig, Schedule}

// ---------------------------------------------------------------- fixtures

const own = #"7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a"

const vesting = #"5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e"

const settings_policy = #"5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f"

const settings_name = "settings"

const token = #"cafecafecafecafecafecafecafecafecafecafecafecafecafecafe"

const token_name = "TAPER"

const seller_key = #"11111111111111111111111111111111111111111111111111111111"

const buyer_key = #"22222222222222222222222222222222222222222222222222222222"

const attacker_key = #"66666666666666666666666666666666666666666666666666666666"

const fee_key = #"33333333333333333333333333333333333333333333333333333333"

fn seed() -> OutputReference {
  OutputReference { transaction_id: #"aa", output_index: 0 }
}

fn nft() -> ByteArray {
  token_name_from_ref(seed())
}

fn auction_ref(i: Int) -> OutputReference {
  OutputReference { transaction_id: #"bb", output_index: i }
}

fn datum() -> AuctionDatum {
  AuctionDatum {
    seller: VerificationKey(seller_key),
    token_policy: token,
    token_name,
    lot_size: 100,
    total_lots: 10,
    start_time: 1000,
    end_time: 11000,
    start_price: 10_000_000,
    floor_price: 1_000_000,
    buyer_vesting: Schedule { start: 20000, end: 30000, recovery: 40000 },
    raise_vesting: Schedule { start: 20000, end: 50000, recovery: 60000 },
    fee_bps: 200,
    fee_address: address.from_verification_key(fee_key),
    deposit: 2_000_000,
  }
}

fn auction_output(d: AuctionDatum, remaining: Int, proceeds: Int) -> Output {
  Output {
    address: address.from_script(own),
    value: assets.from_lovelace(d.deposit + proceeds)
      |> assets.add(own, nft(), 1)
      |> assets.add(token, token_name, remaining),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn auction_input(i: Int, d: AuctionDatum, remaining: Int, proceeds: Int) -> Input {
  Input { output_reference: auction_ref(i), output: auction_output(d, remaining, proceeds) }
}

fn lock(
  beneficiary_key: ByteArray,
  bundle: List<VestedAsset>,
  s: Schedule,
  value: assets.Assets,
) -> Output {
  Output {
    address: address.from_script(vesting),
    value,
    datum: InlineDatum(
      VestingDatum {
        beneficiary: VerificationKey(beneficiary_key),
        locker: VerificationKey(beneficiary_key),
        vesting: bundle,
        start_time: s.start,
        end_time: s.end,
        recovery_time: s.recovery,
      },
    ),
    reference_script: None,
  }
}

fn buyer_lock(key: ByteArray, s: Schedule, sold: Int) -> Output {
  lock(
    key,
    [VestedAsset { policy: token, name: token_name, total: sold }],
    s,
    assets.from_lovelace(2_000_000) |> assets.add(token, token_name, sold),
  )
}

fn pay(key: ByteArray, value: assets.Assets) -> Output {
  Output {
    address: address.from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

// ---------------------------------------------------------------- price

test price_endpoints() {
  let d = datum()
  price_at(d, 0) == 10_000_000 && price_at(d, 1000) == 10_000_000 && price_at(
    d,
    11000,
  ) == 1_000_000 && price_at(d, 99999) == 1_000_000
}

test price_midpoint_rounds_up() {
  // 10M − ⌊9M × 3333 / 10000⌋ = 10M − 2_999_700
  price_at(datum(), 4333) == 7_000_300
}

test prop_price_never_increases((a, b) via fuzz.both(fuzz.int_between(0, 20000), fuzz.int_between(0, 20000))) {
  let d = datum()
  let (t1, t2) =
    if a <= b {
      (a, b)
    } else {
      (b, a)
    }
  price_at(d, t2) <= price_at(d, t1)
}

test prop_price_between_floor_and_start(t via fuzz.int_between(-5000, 30000)) {
  let p = price_at(datum(), t)
  p >= 1_000_000 && p <= 10_000_000
}

// ---------------------------------------------------------------- buy

/// Buy 2 lots at t = 6000: price 5.5M per lot, cost 11M, 200 tokens.
fn buy_tx(
  inputs: List<Input>,
  cont: Output,
  lock_out: Output,
  lo: Int,
  hi: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: inputs,
    outputs: [cont, lock_out],
    validity_range: interval.between(lo, hi),
  }
}

fn good_buy(cost: Int, lock_out: Output, lo: Int, hi: Int) -> Bool {
  let d = datum()
  validate_buy(
    d,
    2,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    buy_tx(
      [auction_input(0, d, 1000, 0)],
      auction_output(d, 800, cost),
      lock_out,
      lo,
      hi,
    ),
  )
}

test buy_at_the_curve_price() {
  good_buy(11_000_000, buyer_lock(buyer_key, datum().buyer_vesting, 200), 6000, 7000)
}

test buy_underpays_by_one_lovelace() fail {
  good_buy(10_999_999, buyer_lock(buyer_key, datum().buyer_vesting, 200), 6000, 7000)
}

test buy_backdated_lower_bound_pays_the_earlier_price() fail {
  // Same payment, but a lower bound of 5000 prices each lot at 6.4M.
  good_buy(11_000_000, buyer_lock(buyer_key, datum().buyer_vesting, 200), 5000, 7000)
}

test buy_lock_for_someone_else() fail {
  good_buy(11_000_000, buyer_lock(attacker_key, datum().buyer_vesting, 200), 6000, 7000)
}

test buy_lock_with_a_shorter_schedule() fail {
  good_buy(
    11_000_000,
    buyer_lock(buyer_key, Schedule { start: 20000, end: 20001, recovery: 40000 }, 200),
    6000,
    7000,
  )
}

test buy_liquid_tokens_instead_of_a_lock() fail {
  good_buy(
    11_000_000,
    pay(buyer_key, assets.from_lovelace(2_000_000) |> assets.add(token, token_name, 200)),
    6000,
    7000,
  )
}

test buy_before_start() fail {
  good_buy(20_000_000, buyer_lock(buyer_key, datum().buyer_vesting, 200), 500, 7000)
}

test buy_valid_past_end() fail {
  good_buy(11_000_000, buyer_lock(buyer_key, datum().buyer_vesting, 200), 6000, 12000)
}

test buy_more_than_remaining() fail {
  let d = datum()
  validate_buy(
    d,
    3,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    buy_tx(
      [auction_input(0, d, 200, 0)],
      auction_output(d, -100, 30_000_000),
      buyer_lock(buyer_key, d.buyer_vesting, 300),
      6000,
      7000,
    ),
  )
}

test buy_rewrites_the_terms() fail {
  let d = datum()
  let cheap = AuctionDatum { ..d, floor_price: 1 }
  validate_buy(
    d,
    2,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    buy_tx(
      [auction_input(0, d, 1000, 0)],
      auction_output(cheap, 800, 11_000_000),
      buyer_lock(buyer_key, d.buyer_vesting, 200),
      6000,
      7000,
    ),
  )
}

test buy_from_a_fake_auction_without_nft() fail {
  let d = datum()
  let fake =
    Input {
      output_reference: auction_ref(0),
      output: Output {
        address: address.from_script(own),
        value: assets.from_lovelace(2_000_000) |> assets.add(token, token_name, 1000),
        datum: InlineDatum(d),
        reference_script: None,
      },
    }
  let cont =
    Output {
      ..fake.output,
      value: assets.from_lovelace(13_000_000) |> assets.add(token, token_name, 800),
    }
  validate_buy(
    d,
    2,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    buy_tx([fake], cont, buyer_lock(buyer_key, d.buyer_vesting, 200), 6000, 7000),
  )
}

test double_satisfaction_two_auctions_one_lock() fail {
  // Two genuine auctions of the same token, one 200-token lock: each auction
  // alone would accept it, so together they would deliver half the tokens.
  let d = datum()
  validate_buy(
    d,
    2,
    VerificationKey(buyer_key),
    0,
    2,
    auction_ref(0),
    vesting,
    Transaction {
      ..placeholder,
      inputs: [auction_input(0, d, 1000, 0), auction_input(1, d, 1000, 0)],
      outputs: [
        auction_output(d, 800, 11_000_000),
        auction_output(d, 800, 11_000_000),
        buyer_lock(buyer_key, d.buyer_vesting, 200),
      ],
      validity_range: interval.between(6000, 7000),
    },
  )
}

// ---------------------------------------------------------------- settle

/// 200 tokens sold for 11M: fee 220_000, raise 10_780_000, 800 tokens back.
fn settle_tx(
  inputs: List<Input>,
  outputs: List<Output>,
  burn: Int,
  lo: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: inputs,
    outputs: outputs,
    mint: assets.from_asset(own, nft(), burn),
    validity_range: interval.after(lo),
  }
}

fn raise_lock(key: ByteArray, s: Schedule, raise: Int) -> Output {
  lock(key, [VestedAsset { policy: #"", name: #"", total: raise }], s, assets.from_lovelace(raise))
}

fn fee_out() -> Output {
  Output {
    address: datum().fee_address,
    value: assets.from_lovelace(220_000),
    datum: NoDatum,
    reference_script: None,
  }
}

fn return_out(remaining: Int) -> Output {
  pay(seller_key, assets.from_lovelace(2_000_000) |> assets.add(token, token_name, remaining))
}

fn settle(outputs: List<Output>, raise_ix: Int, fee_ix: Int, return_ix: Int, burn: Int, lo: Int, remaining: Int) -> Bool {
  let d = datum()
  validate_settle(
    d,
    raise_ix,
    fee_ix,
    return_ix,
    auction_ref(0),
    vesting,
    settle_tx([auction_input(0, d, remaining, 11_000_000)], outputs, burn, lo),
  )
}

test settle_after_end() {
  settle(
    [raise_lock(seller_key, datum().raise_vesting, 10_780_000), fee_out(), return_out(800)],
    0, 1, 2, -1, 11000, 800,
  )
}

test settle_sold_out_before_end() {
  settle(
    [raise_lock(seller_key, datum().raise_vesting, 10_780_000), fee_out(), return_out(0)],
    0, 1, 2, -1, 5000, 0,
  )
}

test settle_early_with_supply_left() fail {
  settle(
    [raise_lock(seller_key, datum().raise_vesting, 10_780_000), fee_out(), return_out(800)],
    0, 1, 2, -1, 10999, 800,
  )
}

test settle_raise_to_someone_else() fail {
  settle(
    [raise_lock(attacker_key, datum().raise_vesting, 10_780_000), fee_out(), return_out(800)],
    0, 1, 2, -1, 11000, 800,
  )
}

test settle_raise_paid_liquid_to_the_seller() fail {
  settle(
    [pay(seller_key, assets.from_lovelace(10_780_000)), fee_out(), return_out(800)],
    0, 1, 2, -1, 11000, 800,
  )
}

test settle_raise_streams_faster_than_promised() fail {
  settle(
    [raise_lock(seller_key, Schedule { start: 20000, end: 20001, recovery: 60000 }, 10_780_000), fee_out(), return_out(800)],
    0, 1, 2, -1, 11000, 800,
  )
}

test settle_one_output_counted_as_fee_and_return() fail {
  settle(
    [raise_lock(seller_key, datum().raise_vesting, 10_780_000), return_out(800)],
    0, 1, 1, -1, 11000, 800,
  )
}

test settle_without_burning_the_nft() fail {
  settle(
    [raise_lock(seller_key, datum().raise_vesting, 10_780_000), fee_out(), return_out(800)],
    0, 1, 2, 0, 11000, 800,
  )
}

test double_satisfaction_two_settles_one_raise() fail {
  let d = datum()
  validate_settle(
    d,
    0,
    1,
    2,
    auction_ref(0),
    vesting,
    settle_tx(
      [auction_input(0, d, 800, 11_000_000), auction_input(1, d, 800, 11_000_000)],
      [raise_lock(seller_key, d.raise_vesting, 10_780_000), fee_out(), return_out(1600)],
      -1,
      11000,
    ),
  )
}

// ---------------------------------------------------------------- create

fn settings_ref(cfg: FeeConfig) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: 0 },
    output: Output {
      address: address.from_script(settings_policy),
      value: assets.from_lovelace(2_000_000) |> assets.add(settings_policy, settings_name, 1),
      datum: InlineDatum(SettingsDatum { current: cfg, next: None, next_apply: None }),
      reference_script: None,
    },
  }
}

fn create(d: AuctionDatum, cfg: FeeConfig, supply: Int) -> Bool {
  let seed_in =
    Input { output_reference: seed(), output: pay(seller_key, assets.from_lovelace(50_000_000)) }
  validate_create(
    seed(),
    0,
    own,
    vesting,
    settings_policy,
    settings_name,
    Transaction {
      ..placeholder,
      inputs: [seed_in],
      reference_inputs: [settings_ref(cfg)],
      outputs: [Output { ..auction_output(d, supply, 0), datum: InlineDatum(d) }],
      mint: assets.from_asset(own, nft(), 1),
    },
  )
}

fn live_fee() -> FeeConfig {
  FeeConfig { fee_bps: 200, fee_address: datum().fee_address }
}

test create_with_the_settings_fee() {
  create(datum(), live_fee(), 1000)
}

test create_fee_above_the_cap() fail {
  let cfg = FeeConfig { ..live_fee(), fee_bps: 600 }
  create(AuctionDatum { ..datum(), fee_bps: 600 }, cfg, 1000)
}

test create_fee_not_matching_settings() fail {
  create(AuctionDatum { ..datum(), fee_bps: 100 }, live_fee(), 1000)
}

test create_fee_paid_elsewhere() fail {
  create(AuctionDatum { ..datum(), fee_address: address.from_verification_key(attacker_key) }, live_fee(), 1000)
}

test create_buyer_schedule_that_never_ends() fail {
  create(AuctionDatum { ..datum(), buyer_vesting: Schedule { start: 20000, end: 30000, recovery: 30000 } }, live_fee(), 1000)
}

test create_with_less_supply_than_promised() fail {
  create(datum(), live_fee(), 999)
}

test create_seller_is_the_vesting_script() fail {
  create(AuctionDatum { ..datum(), seller: Script(vesting) }, live_fee(), 1000)
}

// ---------------------------------------------------------------- self-review

fn with_stake(o: Output, key: ByteArray) -> Output {
  Output {
    ..o,
    address: Address {
      ..o.address,
      stake_credential: Some(Inline(VerificationKey(key))),
    },
  }
}

fn earlier(o: Output) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: 0 },
    output: o,
  }
}

test buy_while_claiming_an_earlier_identical_lock() fail {
  // The buyer's earlier 2-lot lock carries the same datum as the new one, so
  // the library's claim would take the new lock as its continuation and free
  // the earlier lock's 200 tokens: only the last purchase would stay vested.
  let d = datum()
  validate_buy(
    d,
    2,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    Transaction {
      ..placeholder,
      inputs: [
        auction_input(0, d, 1000, 0),
        earlier(buyer_lock(buyer_key, d.buyer_vesting, 200)),
      ],
      outputs: [
        auction_output(d, 800, 11_000_000),
        buyer_lock(buyer_key, d.buyer_vesting, 200),
        pay(
          buyer_key,
          assets.from_lovelace(2_000_000) |> assets.add(token, token_name, 200),
        ),
      ],
      validity_range: interval.between(6000, 7000),
    },
  )
}

test buy_lock_with_a_stake_credential() fail {
  // Whoever builds a lock would pick who stakes its ada for the whole schedule.
  good_buy(
    11_000_000,
    with_stake(buyer_lock(buyer_key, datum().buyer_vesting, 200), attacker_key),
    6000,
    7000,
  )
}

test settle_while_claiming_an_earlier_identical_raise_lock() fail {
  // Same trick on the seller's side: an earlier raise lock with the same datum.
  let d = datum()
  validate_settle(
    d,
    0,
    1,
    2,
    auction_ref(0),
    vesting,
    settle_tx(
      [
        auction_input(0, d, 800, 11_000_000),
        earlier(raise_lock(seller_key, d.raise_vesting, 10_780_000)),
      ],
      [
        raise_lock(seller_key, d.raise_vesting, 10_780_000),
        fee_out(),
        return_out(800),
        pay(seller_key, assets.from_lovelace(10_780_000)),
      ],
      -1,
      11000,
    ),
  )
}

test settle_raise_lock_with_a_stake_credential() fail {
  // A third-party settler would stake, and vote with, the seller's raise.
  settle(
    [
      with_stake(
        raise_lock(seller_key, datum().raise_vesting, 10_780_000),
        attacker_key,
      ),
      fee_out(),
      return_out(800),
    ],
    0,
    1,
    2,
    -1,
    11000,
    800,
  )
}

// ---------------------------------------------------------------- properties over random buys and settles
//
// Each property drives the validator's own rules with random lots, times and
// amounts. A `fail` property passes only if every random case is refused.

/// A buy of `lots` from an auction holding `held` tokens, at time `t`,
/// paying `cost`, with the tokens locked for `beneficiary`.
fn random_buy(lots: Int, held: Int, t: Int, cost: Int, beneficiary: ByteArray) -> Bool {
  let d = datum()
  let sold = lots * d.lot_size
  validate_buy(
    d,
    lots,
    VerificationKey(buyer_key),
    0,
    1,
    auction_ref(0),
    vesting,
    buy_tx(
      [auction_input(0, d, held, 0)],
      auction_output(d, held - sold, cost),
      buyer_lock(beneficiary, d.buyer_vesting, sold),
      t,
      t + 1,
    ),
  )
}

/// Lots to buy, extra lots left over, and a time inside the sale.
fn buy_case() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(fuzz.int_between(1, 10), fuzz.int_between(0, 10), fuzz.int_between(1000, 10999))
}

test prop_buy_at_the_curve_price_is_accepted((lots, extra, t) via buy_case()) {
  random_buy(lots, ( lots + extra ) * 100, t, price_at(datum(), t) * lots, buyer_key)
}

test prop_buy_underpaying_by_any_amount_is_refused(
  ((lots, extra, t), short) via fuzz.both(buy_case(), fuzz.int_between(1, 1_000_000)),
) fail {
  random_buy(lots, ( lots + extra ) * 100, t, price_at(datum(), t) * lots - short, buyer_key)
}

test prop_buy_more_lots_than_remain_is_refused(
  (held_lots, over, t) via fuzz.tuple3(
    fuzz.int_between(0, 9),
    fuzz.int_between(1, 5),
    fuzz.int_between(1000, 10999),
  ),
) fail {
  let lots = held_lots + over
  random_buy(lots, held_lots * 100, t, price_at(datum(), t) * lots, buyer_key)
}

/// Any 28-byte key hash other than the buyer's.
fn other_key() -> Fuzzer<ByteArray> {
  fuzz.such_that(fuzz.bytearray_fixed(28), fn(k) { k != buyer_key })
}

test prop_buy_lock_for_any_other_key_is_refused(
  ((lots, extra, t), other) via fuzz.both(buy_case(), other_key()),
) fail {
  random_buy(lots, ( lots + extra ) * 100, t, price_at(datum(), t) * lots, other)
}

/// A settle at time `t` of an auction with `proceeds` lovelace raised and
/// `remaining` tokens unsold, sending `raise` to the seller's lock.
fn random_settle(proceeds: Int, remaining: Int, t: Int, raise: Int) -> Bool {
  let d = datum()
  let fee = proceeds * d.fee_bps / 10000
  validate_settle(
    d,
    0,
    1,
    2,
    auction_ref(0),
    vesting,
    settle_tx(
      [auction_input(0, d, remaining, proceeds)],
      [
        raise_lock(seller_key, d.raise_vesting, raise),
        Output {
          address: d.fee_address,
          value: assets.from_lovelace(fee),
          datum: NoDatum,
          reference_script: None,
        },
        return_out(remaining),
      ],
      -1,
      t,
    ),
  )
}

fn exact_raise(proceeds: Int) -> Int {
  proceeds - proceeds * datum().fee_bps / 10000
}

test prop_settle_with_the_exact_split_is_accepted(
  (proceeds, remaining, t) via fuzz.tuple3(
    fuzz.int_between(100, 10_000_000_000),
    fuzz.int_between(0, 1000),
    fuzz.int_between(11000, 100_000),
  ),
) {
  random_settle(proceeds, remaining, t, exact_raise(proceeds))
}

test prop_settle_raise_short_by_any_amount_is_refused(
  (proceeds, short, t) via fuzz.tuple3(
    fuzz.int_between(100, 10_000_000_000),
    fuzz.int_between(1, 98),
    fuzz.int_between(11000, 100_000),
  ),
) fail {
  random_settle(proceeds, 800, t, exact_raise(proceeds) - short)
}

test prop_settle_before_the_end_with_supply_left_is_refused(
  (proceeds, remaining, t) via fuzz.tuple3(
    fuzz.int_between(100, 10_000_000_000),
    fuzz.int_between(1, 1000),
    fuzz.int_between(1000, 10999),
  ),
) fail {
  random_settle(proceeds, remaining, t, exact_raise(proceeds))
}
