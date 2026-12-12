# Taper — Specification

> Status: Draft · Contract: `taper` · This document defines *what* the protocol
> does, independently of the implementation in `on-chain/validators/taper.ak`.
> It follows the layout of the ContractsLibrary specs (summary, roles, state,
> actions, invariants, threat model).

## 1. Summary

Taper sells a fixed supply of a Cardano native token by **descending-price
(Dutch) auction**, and makes **both sides of the sale vest**:

- The price per lot starts at `start_price` and falls linearly to
  `floor_price` between `start_time` and `end_time`. Anyone may buy whole lots
  at the current price until the supply is gone or the auction ends.
- Every purchase is delivered into a ContractsLibrary **linear vesting** UTxO
  whose beneficiary is the buyer. Buyers cannot sell on day one.
- When the auction is over, anyone may **settle** it. The ada raised, minus
  the protocol fee, is locked in a second ContractsLibrary linear vesting UTxO
  whose beneficiary is the seller. The seller receives the raise on the
  schedule buyers saw before they bid. The fee goes to the protocol; unsold
  tokens and the creation deposit go back to the seller.
- The protocol fee is read at creation from a ContractsLibrary **Settings**
  instance (propose → delay → apply), capped on-chain at 5 %, and frozen into
  the auction. Later fee changes never touch a live auction.

## 2. Design choices

| Decision | Choice | Rationale |
|---|---|---|
| Price discovery | Linear descending price, buyer pays `price(lower_bound) × lots` | Price only falls, and the ledger never admits a lower bound in the future, so a buyer can only overpay. No bids to aggregate, no batcher. |
| Delivery | Library linear vesting UTxO per purchase | Reuses an audited-path contract instead of a new lock. Taper validates every lock it creates; the library's vesting lock is not validated on-chain by itself ("Nothing on-chain checks a lock"). |
| Raise custody | Library linear vesting UTxO for the seller | A vesting lock has no admin path. A multisig or smart-wallet treasury would leave the seller (or its admin) able to move the raise at once. |
| Fee governance | Library Settings instance, snapshot at creation, capped at 500 bps | Fee changes go through Settings' propose/delay/apply; the snapshot and cap protect live auctions and sellers from a captured Settings. |
| Identity | One NFT per auction, name = `blake2b_256(seed output reference)` | ContractsLibrary's `token_name_from_ref` convention; one script hash serves every auction. |
| Batching | Exactly one Taper input and no vesting input per transaction | Closes double satisfaction between auctions, and stops a lock Taper creates from also serving as a library claim's continuation (§7). Taper still composes with other contracts in the same transaction. |
| Authorization | None needed for Buy and Settle | Buying for someone else is a gift; settling only moves value to fixed destinations. |

## 3. Roles

- **Seller**: creates the auction, locking the full supply and a small ada
  deposit. Receives the raise (vested), unsold tokens and the deposit.
  Identified by a `Credential`.
- **Buyer**: buys whole lots at the current price. Receives the tokens in a
  vesting UTxO with `beneficiary = locker = buyer`.
- **Settler**: anyone. Settles an auction once it is over. Gains nothing
  except a finished auction.
- **Fee governor**: holds `propose_auth` / `apply_auth` of the fee Settings
  instance. Can change the fee for *future* auctions only, after the Settings
  delay, and never above 500 bps.

## 4. Parameters

The `taper` validator (mint and spend share one script hash) is parameterized
by:

| Parameter | Meaning |
|---|---|
| `vesting_hash` | Script hash of the ContractsLibrary linear vesting reference validator. |
| `settings_policy`, `settings_name` | Policy and asset name of the fee Settings NFT. |

Constant: `max_fee_bps = 500`.

The fee Settings `current` value is `FeeConfig { fee_bps: Int, fee_address: Address }`.

## 5. State model

An auction is a single UTxO at the Taper script address holding the auction
NFT, the unsold supply and ada (deposit + proceeds so far), with an inline,
**immutable** `AuctionDatum`:

| Field | Meaning |
|---|---|
| `seller` | `Credential` that receives the raise stream, unsold tokens and deposit. |
| `token_policy`, `token_name` | The token being sold. |
| `lot_size`, `total_lots` | Tokens per lot; supply = `lot_size × total_lots`. |
| `start_time`, `end_time` | Auction window, POSIX ms. |
| `start_price`, `floor_price` | Lovelace per lot at `start_time` and from `end_time`. |
| `buyer_vesting` | `Schedule { start, end, recovery }` applied to every buyer lock. |
| `raise_vesting` | `Schedule` applied to the seller's raise lock. |
| `fee_bps`, `fee_address` | Fee snapshot from Settings at creation. |
| `deposit` | Lovelace locked at creation; returned at settle. |

Remaining supply = the token quantity in the UTxO. Proceeds = lovelace in the
UTxO − `deposit`.

Price per lot at time `t` (rounded up, in the seller's favour):

```
price(t) = start_price                                   if t <= start_time
         = floor_price                                   if t >= end_time
         = start_price − ⌊(start_price − floor_price) × (t − start_time) / (end_time − start_time)⌋
```

## 6. Actions

### 6.1 Create (mint)

| | |
|---|---|
| **Redeemer** | `Create { seed, out_ix }` |
| **Mint** | Exactly one token under the Taper policy, named `blake2b_256(seed)`. |
| **Inputs** | `seed` must be spent. |
| **Reference inputs** | The fee Settings UTxO (holding its NFT). |
| **Outputs** | `out_ix`: at the Taper script, holding exactly the NFT, `lot_size × total_lots` of the token and `deposit` lovelace; inline `AuctionDatum`; no reference script. |
| **Constraints** | `lot_size > 0`, `total_lots > 0`, `start_time < end_time`, `0 < floor_price <= start_price`, `deposit > 0`, both schedules satisfy `start < end < recovery`, the token is not ada and not the Taper policy, the seller is not the Taper or vesting script, `fee_bps`/`fee_address` equal the Settings `current` value and `0 <= fee_bps <= 500`. |

### 6.2 Buy (spend)

| | |
|---|---|
| **Redeemer** | `Buy { lots, buyer, out_ix, lock_ix }` |
| **Inputs** | The auction UTxO; it is the only Taper input. No input is at the vesting script. |
| **Validity** | Finite bounds with `start_time <= lower` and `upper <= end_time`. |
| **Outputs** | `out_ix`: continuation at the same address with the same inline datum and no reference script; non-ada value = input non-ada value minus `lots × lot_size` tokens; lovelace ≥ input lovelace + `price(lower) × lots`. `lock_ix`: at the vesting script with no stake part, inline `VestingDatum { beneficiary: buyer, locker: buyer, vesting: [(token, lots × lot_size)], start/end/recovery: buyer_vesting }`, non-ada value exactly the purchased tokens, no reference script. |
| **Constraints** | `lots > 0`; `lots × lot_size` ≤ remaining supply. |

### 6.3 Settle (spend + burn)

| | |
|---|---|
| **Redeemer** | `Settle { raise_ix, fee_ix, return_ix }` (spend) and `Burn` (mint) |
| **Inputs** | The auction UTxO; it is the only Taper input. No input is at the vesting script. |
| **Validity** | Remaining supply is 0, **or** a finite lower bound `>= end_time`. |
| **Mint** | The auction NFT is burned (−1). |
| **Outputs** | With `fee = ⌊proceeds × fee_bps / 10000⌋` and `raise = proceeds − fee`: if `raise > 0`, `raise_ix` is at the vesting script, with no stake part and inline `VestingDatum { beneficiary: seller, locker: seller, vesting: [(ada, raise)], start/end/recovery: raise_vesting }`, no tokens and ≥ `raise` lovelace; if `fee > 0`, `fee_ix` pays ≥ `fee` lovelace to `fee_address`; `return_ix` pays the seller's payment credential the remaining supply and ≥ `deposit` lovelace. Used indices are pairwise distinct. |

## 7. Invariants

- **T1 — Unique identity.** Each auction NFT is minted once (its seed is
  spent), only inside a valid Create, and leaves the Taper script only when it
  is burned at Settle.
- **T2 — Supply conservation.** Tokens leave the auction UTxO only into a
  buyer lock (Buy) or back to the seller (Settle). A Buy removes exactly the
  purchased tokens and nothing else.
- **T3 — Fair price.** A Buy pays at least `price(lower) × lots`. Because
  `price` is non-increasing and `lower` cannot be in the future, the buyer never
  pays less than the price at the moment of execution.
- **T4 — Buyers vest.** Every purchased token lands in a vesting UTxO for the
  named buyer on the auction's buyer schedule, with a well-formed inline datum,
  at the vesting script address with no stake part. No vesting UTxO is spent in
  the same transaction, so the new lock cannot also count as the continuation
  of an earlier lock being claimed.
- **T5 — The raise vests.** At Settle, all proceeds except the fee land in a
  vesting UTxO for the seller on the auction's raise schedule, with no stake
  part, and no vesting UTxO is spent in the same transaction.
- **T6 — Bounded fee.** The fee is fixed at creation, equals the Settings value
  at that time, and is at most 5 % of proceeds.
- **T7 — No double satisfaction.** A transaction spends at most one Taper
  input, so one output can never be counted by two auctions; it spends no
  vesting input, so a lock Taper checks can never also be a library claim's
  continuation; within Settle the fee, raise and return outputs are distinct.
- **T8 — Immutable terms.** The datum never changes during an auction.

## 8. Threat model

### Defended

| Attack | Defence |
|---|---|
| Two auctions in one transaction share one buyer lock or one raise lock | T7: exactly one Taper input per transaction. |
| Underpaying by backdating or post-dating the validity range | T3: price at the lower bound, which the ledger requires to be in the past. |
| Buying before the start or after the end | Validity window checks on Buy. |
| Receiving liquid tokens, or a lock for someone else / a different schedule | T4: the lock datum, address and value are checked field by field. |
| Claiming an earlier, identical lock inside a new buy, so the new lock doubles as the claim's continuation and frees the earlier tokens (and the same at Settle with an identical raise lock) | T4, T5, T7: no vesting input in a Buy or Settle. Found in the self-review of 11 Dec 2026 and reproduced on a devnet before the fix. |
| Choosing a lock's stake part, to stake and vote with the seller's raise for its whole schedule (the library keeps a lock's address on every claim) | T4, T5: every lock must have no stake part. Found in the same self-review. |
| A malformed lock that freezes funds (datum hash, `start >= end`) | Inline datum required; schedules validated at Create and copied into every lock. |
| Seller draining the raise | T5: the raise goes to a vesting lock with no admin path. |
| Settling early to dump unsold supply | Settle requires the end time or a sold-out auction. |
| Redirecting the raise, the fee or the unsold supply | Fixed destinations, distinct indices. |
| Fee governor raising the fee on live auctions | T6: snapshot at creation, 500 bps cap. |
| Forged auction (fake NFT or datum) | The NFT policy is the Taper script itself and mints only in a valid Create. |

### Assumptions / out of scope

- **Contention.** One auction is one UTxO, so buys serialize (one per block in
  practice). Parallel lots are future work.
- **Smallest buy.** A buy is at least one lot, and a lot costs at least
  `floor_price`, so the seller sizes the smallest purchase through `lot_size`.
  A buyer who splits a purchase into one-lot buys pays the curve price for
  each and only slows itself down; it cannot buy below the curve.
- **Pay-as-bid.** Early buyers pay more than later buyers; there is no
  uniform-price refund. Taper is a descending-price (Dutch) sale where each
  buyer pays the price at their own transaction, not a uniform clearing price.
- **Recovery.** The library lets a lock's `locker` take whatever is left after
  `recovery_time`. Taper sets `locker = beneficiary` in every lock, so only the
  buyer (or, for the raise, the seller) can recover. A seller who picks an
  early `buyer_vesting.recovery` only lets buyers unlock sooner; the schedule
  is in the auction datum for buyers to read before they buy. The reference
  off-chain code sets recovery a year after full vesting.
- **No sales.** If nothing sold, Settle creates no raise lock and no fee
  output; the seller gets the supply and the deposit back.
- **Settings authenticity.** `settings_policy` must be a genuine
  ContractsLibrary settings instance (validator parameter, never a datum).
- **Min-ada.** Lock outputs carry min-ada supplied by the transaction builder;
  ada beyond the scheduled totals in a lock is not schedule-protected (library
  behaviour).
- **Raise or fee below min-ada.** If `raise` or `fee` is smaller than the
  ledger's minimum output, the settler pads that output up to min-ada (the
  validator checks "at least", so padding is allowed). The seller is the
  natural settler, and the 3 ada deposit returned at Settle covers it. The
  padding in a raise lock is the seller's.
- **Token behaviour.** Plain native tokens only; programmable (CIP-113) tokens
  are out of scope.
- **The seller must be able to receive.** The validator accepts any seller
  credential except the Taper and vesting scripts. The raise lock names the
  seller as beneficiary and locker, and a script claims or recovers it only
  through a withdrawal keyed by that script; the settler (anyone) builds the
  return output. ContractsLibrary's smart-wallet validator cannot be invoked by
  a withdrawal, so as a seller it would lose the raise; its delegate withdraw-0
  scripts have no spend handler, so as a seller one would lose the return
  (contracts-library#149). A native multisig works once its stake credential
  is registered (a devnet test and a preprod sale). The off-chain builders
  refuse script sellers unless the caller opts in (`checkSeller`).
- **Schedules are the seller's.** Taper enforces the buyer and raise schedules
  in the datum, not a minimum length: a seller may pick a short raise schedule,
  and buyers see it before they buy. A launchpad that wants minimums sets them
  in its own listing rules.
- **The return output is not tagged.** Settle checks that some output pays the
  seller's payment credential at least the deposit and the unsold supply. A
  payment to the seller from another contract in the same transaction (a
  marketplace sale, say) could be counted as that return, so a settler could keep
  the deposit, at most a few ada. Tagging the return with the auction's NFT name
  would close it; left for a later version.
- **One deployment's view.** T7 counts the inputs of this deployment's script.
  Two Taper deployments with different Settings, both selling the same token to
  the same buyer with identical lots and schedules, could share one lock in one
  transaction. Sellers run one deployment per sale; a lock stake part tied to
  the deployment would close it in a later version.
