//// On-chain types for Taper. See `spec/taper.md` §4–§6.

use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// Highest protocol fee an auction accepts, in basis points (5 %).
pub const max_fee_bps = 500

/// The fee Settings instance's `current` value.
pub type FeeConfig {
  fee_bps: Int,
  fee_address: Address,
}

/// A vesting schedule copied into every lock Taper creates. POSIX ms.
pub type Schedule {
  start: Int,
  end: Int,
  recovery: Int,
}

/// Immutable auction terms. Remaining supply and proceeds live in the UTxO value.
pub type AuctionDatum {
  seller: Credential,
  token_policy: PolicyId,
  token_name: AssetName,
  lot_size: Int,
  total_lots: Int,
  start_time: Int,
  end_time: Int,
  /// Lovelace per lot at `start_time`.
  start_price: Int,
  /// Lovelace per lot from `end_time`.
  floor_price: Int,
  buyer_vesting: Schedule,
  raise_vesting: Schedule,
  fee_bps: Int,
  fee_address: Address,
  /// Lovelace locked at creation and returned to the seller at settle.
  deposit: Int,
}

pub type MintAction {
  Create { seed: OutputReference, out_ix: Int }
  Burn
}

pub type SpendAction {
  Buy { lots: Int, buyer: Credential, out_ix: Int, lock_ix: Int }
  Settle { raise_ix: Int, fee_ix: Int, return_ix: Int }
}
