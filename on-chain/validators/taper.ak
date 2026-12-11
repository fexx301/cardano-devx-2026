use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use taper/rules
use taper/types.{AuctionDatum, Burn, Buy, Create, MintAction, Settle, SpendAction}

/// Taper: descending-price token sales where the buyers' tokens and the
/// seller's raise both vest in ContractsLibrary linear-vesting locks.
/// Mint and spend share one hash: the auction NFT policy is the script itself.
validator taper(
  vesting_hash: ByteArray,
  settings_policy: PolicyId,
  settings_name: ByteArray,
) {
  mint(redeemer: MintAction, policy_id: PolicyId, self: Transaction) {
    when redeemer is {
      Create { seed, out_ix } ->
        rules.validate_create(
          seed,
          out_ix,
          policy_id,
          vesting_hash,
          settings_policy,
          settings_name,
          self,
        )
      Burn -> rules.validate_burn(policy_id, self)
    }
  }

  spend(
    datum: Option<AuctionDatum>,
    redeemer: SpendAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      Buy { lots, buyer, out_ix, lock_ix } ->
        rules.validate_buy(d, lots, buyer, out_ix, lock_ix, own_ref, vesting_hash, self)
      Settle { raise_ix, fee_ix, return_ix } ->
        rules.validate_settle(d, raise_ix, fee_ix, return_ix, own_ref, vesting_hash, self)
    }
  }

  else(_) {
    fail
  }
}
