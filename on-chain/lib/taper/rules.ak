//// Taper validation rules. See `spec/taper.md` §6 (actions) and §7 (invariants).

use aiken/collection/dict
use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/dao/utils.{token_name_from_ref} as dao_utils
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use taper/types.{AuctionDatum, FeeConfig, Schedule, max_fee_bps}

/// Lovelace per lot at time `t`: linear from `start_price` to `floor_price`,
/// rounded up so the seller is never short-changed (spec §5).
pub fn price_at(d: AuctionDatum, t: Int) -> Int {
  if t <= d.start_time {
    d.start_price
  } else if t >= d.end_time {
    d.floor_price
  } else {
    d.start_price - ( d.start_price - d.floor_price ) * ( t - d.start_time ) / (
      d.end_time - d.start_time
    )
  }
}

pub fn schedule_ok(s: Schedule) -> Bool {
  s.start < s.end && s.end < s.recovery
}

fn lower_bound(self: Transaction) -> Int {
  expect Finite(t) = self.validity_range.lower_bound.bound_type
  t
}

fn upper_bound(self: Transaction) -> Int {
  expect Finite(t) = self.validity_range.upper_bound.bound_type
  t
}

/// T7: number of inputs locked by the Taper script (must be exactly one).
fn taper_inputs(inputs: List<Input>, own_hash: ByteArray) -> Int {
  list.count(
    inputs,
    fn(i) { i.output.address.payment_credential == Script(own_hash) },
  )
}

/// No ContractsLibrary vesting UTxO may be spent in a Buy or Settle. The library's
/// claim accepts any output at the lock's address with the same datum as its
/// continuation, so a lock Taper creates could also stand in for an earlier,
/// identical lock being claimed in the same transaction, freeing its tokens.
fn no_vesting_inputs(inputs: List<Input>, vesting_hash: ByteArray) -> Bool {
  !list.any(
    inputs,
    fn(i) { i.output.address.payment_credential == Script(vesting_hash) },
  )
}

/// The single auction NFT held by an auction UTxO. Fails if there is none, so a
/// UTxO sent to the script without a minted NFT can never be bought or settled.
fn auction_nft(value: Assets, own_hash: PolicyId) -> AssetName {
  expect [Pair(name, 1)] = dict.to_pairs(assets.tokens(value, own_hash))
  name
}

fn holds_auction_nft(value: Assets, own_hash: PolicyId) -> Bool {
  when dict.to_pairs(assets.tokens(value, own_hash)) is {
    [Pair(_, 1)] -> True
    _ -> False
  }
}

/// A ContractsLibrary linear-vesting lock with exactly these terms (T4, T5).
/// The library does not check locks on-chain; Taper checks every lock it makes.
pub fn is_lock(
  o: Output,
  vesting_hash: ByteArray,
  beneficiary: Credential,
  vesting: List<VestedAsset>,
  s: Schedule,
  non_ada: Assets,
) -> Bool {
  expect Output { address, value, datum: InlineDatum(raw), reference_script: None } =
    o
  expect d: VestingDatum = raw
  and {
    // No stake part: whoever builds the lock would otherwise choose who stakes,
    // and votes with, its ada for the whole schedule (the library keeps the address).
    address == Address {
      payment_credential: Script(vesting_hash),
      stake_credential: None,
    },
    d == VestingDatum {
      beneficiary,
      locker: beneficiary,
      vesting,
      start_time: s.start,
      end_time: s.end,
      recovery_time: s.recovery,
    },
    assets.without_lovelace(value) == non_ada,
  }
}

/// §6.1 Create.
pub fn validate_create(
  seed: OutputReference,
  out_ix: Int,
  own_policy: PolicyId,
  vesting_hash: ByteArray,
  settings_policy: PolicyId,
  settings_name: AssetName,
  self: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = self
  expect [Pair(minted, 1)] = dict.to_pairs(assets.tokens(mint, own_policy))
  expect Some(_) = find_input(inputs, seed)
  expect Some(Output {
    address,
    value,
    datum: InlineDatum(raw),
    reference_script: None,
  }) = list.at(outputs, out_ix)
  expect d: AuctionDatum = raw
  expect cfg: FeeConfig =
    get_settings_datum(self, settings_policy, settings_name).current
  let supply = d.lot_size * d.total_lots
  and {
    minted == token_name_from_ref(seed),
    address.payment_credential == Script(own_policy),
    assets.without_lovelace(value) == assets.merge(
      assets.from_asset(own_policy, minted, 1),
      assets.from_asset(d.token_policy, d.token_name, supply),
    ),
    assets.lovelace_of(value) == d.deposit,
    d.lot_size > 0,
    d.total_lots > 0,
    d.start_time < d.end_time,
    0 < d.floor_price,
    d.floor_price <= d.start_price,
    d.deposit > 0,
    schedule_ok(d.buyer_vesting),
    schedule_ok(d.raise_vesting),
    d.token_policy != #"",
    d.token_policy != own_policy,
    d.seller != Script(own_policy),
    d.seller != Script(vesting_hash),
    d.fee_bps == cfg.fee_bps,
    d.fee_address == cfg.fee_address,
    0 <= cfg.fee_bps,
    cfg.fee_bps <= max_fee_bps,
  }
}

/// Burn side of Settle: only burns under the Taper policy. The spend side
/// (validate_settle) ties the burn to a finished auction.
pub fn validate_burn(own_policy: PolicyId, self: Transaction) -> Bool {
  expect [Pair(_, -1)] = dict.to_pairs(assets.tokens(self.mint, own_policy))
  True
}

/// §6.2 Buy.
pub fn validate_buy(
  d: AuctionDatum,
  lots: Int,
  buyer: Credential,
  out_ix: Int,
  lock_ix: Int,
  own_ref: OutputReference,
  vesting_hash: ByteArray,
  self: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, .. } = self
  expect Some(own) = find_input(inputs, own_ref)
  expect Script(own_hash) = own.output.address.payment_credential
  let in_value = own.output.value
  let sold = lots * d.lot_size
  let now = lower_bound(self)
  expect Some(cont) = list.at(outputs, out_ix)
  expect Some(lock) = list.at(outputs, lock_ix)
  and {
    taper_inputs(inputs, own_hash) == 1,
    no_vesting_inputs(inputs, vesting_hash),
    holds_auction_nft(in_value, own_hash),
    lots > 0,
    sold <= assets.quantity_of(in_value, d.token_policy, d.token_name),
    now >= d.start_time,
    upper_bound(self) <= d.end_time,
    cont.address == own.output.address,
    cont.datum == own.output.datum,
    cont.reference_script == None,
    assets.without_lovelace(cont.value) == assets.without_lovelace(
      assets.add(in_value, d.token_policy, d.token_name, -sold),
    ),
    assets.lovelace_of(cont.value) >= assets.lovelace_of(in_value) + price_at(
      d,
      now,
    ) * lots,
    is_lock(
      lock,
      vesting_hash,
      buyer,
      [VestedAsset { policy: d.token_policy, name: d.token_name, total: sold }],
      d.buyer_vesting,
      assets.from_asset(d.token_policy, d.token_name, sold),
    ),
  }
}

/// §6.3 Settle.
pub fn validate_settle(
  d: AuctionDatum,
  raise_ix: Int,
  fee_ix: Int,
  return_ix: Int,
  own_ref: OutputReference,
  vesting_hash: ByteArray,
  self: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = self
  expect Some(own) = find_input(inputs, own_ref)
  expect Script(own_hash) = own.output.address.payment_credential
  let in_value = own.output.value
  let nft = auction_nft(in_value, own_hash)
  let remaining = assets.quantity_of(in_value, d.token_policy, d.token_name)
  let proceeds = assets.lovelace_of(in_value) - d.deposit
  let fee = proceeds * d.fee_bps / 10000
  let raise = proceeds - fee
  expect Some(ret) = list.at(outputs, return_ix)
  and {
    taper_inputs(inputs, own_hash) == 1,
    no_vesting_inputs(inputs, vesting_hash),
    assets.quantity_of(mint, own_hash, nft) == -1,
    remaining == 0 || lower_bound(self) >= d.end_time,
    ret.address.payment_credential == d.seller,
    assets.quantity_of(ret.value, d.token_policy, d.token_name) >= remaining,
    assets.lovelace_of(ret.value) >= d.deposit,
    if raise > 0 {
      expect Some(lock) = list.at(outputs, raise_ix)
      and {
        raise_ix != return_ix,
        is_lock(
          lock,
          vesting_hash,
          d.seller,
          [VestedAsset { policy: #"", name: #"", total: raise }],
          d.raise_vesting,
          assets.zero,
        ),
        assets.lovelace_of(lock.value) >= raise,
      }
    } else {
      True
    },
    if fee > 0 {
      expect Some(f) = list.at(outputs, fee_ix)
      and {
        fee_ix != return_ix,
        fee_ix != raise_ix,
        f.address == d.fee_address,
        assets.lovelace_of(f.value) >= fee,
      }
    } else {
      True
    },
  }
}
