<h1><img src="brand/taper-banner.png" alt="Taper" width="520"></h1>

**The price falls until buyers step in. Every purchase vests, and so does the raise.**

[![ci](https://github.com/fexx301/cardano-devx-2026/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/fexx301/cardano-devx-2026/actions/workflows/ci.yml)

Taper lets a project sell its token on Cardano at a price the market sets, while its validator refuses any sale that locks a buyer's tokens for the wrong person, on a shorter schedule or not at all, or that pays the raise out faster than the schedule buyers saw.

**[▶ Watch the 2-minute demo](https://youtu.be/UyZrNYmN9TA)** · **[Try it live on preprod](https://taper-wheat.vercel.app)**

<img src="brand/sale-chart.gif" alt="A falling price line from 50 ada a lot with a buy marked at 42.86; at settlement two rising lines start: the raise lock of 42.01 ada streaming to the seller and the buyer's lock of 1,000 TAPER streaming to the buyer, each over 4 minutes" width="760">

**One sale on preprod** *(animation drawn from the run's numbers, from the demo video)*. A buyer took one lot of 1,000 TAPER at 42.86 ada as the price fell from 50. At settlement the 42.01 ada raise (after the 2% fee) went into a lock streaming to the seller over 4 minutes, while the buyer's 1,000 TAPER streamed to the buyer over the same 4 minutes. [The transactions](#earlier-runs-on-the-first-validator).

Taper is a descending-price (Dutch) token sale for Cardano. A project lists
100,000 tokens in lots of 1,000, starting at 50 ada a lot and falling to 5 ada
over a week. Each buyer pays the price at the moment their transaction becomes
valid, so the market sets the price and bots gain nothing by rushing. The
tokens a buyer receives go straight into a vesting lock for that buyer, and
when the sale ends, the ada raised goes into a vesting lock that streams to the
project. Neither side can dump on day one, and the validator checks these
rules; nobody has to take them on trust.

| **Event** | Cardano DevX Hackathon 2026 · team Fex, solo builder |
|:---|:---|
| **For** | Projects launching a token, DAOs selling treasury tokens for ada, and launchpads that want a sale engine with verifiable locks |
| **Cardano stack** | cardano-init scaffold · one Aiken (Plutus V3) validator for spend and mint · ContractsLibrary linear vesting, Settings and claim builder · MeshJS 2 · Yaci DevKit devnet · Demeter for the hosted site's chain reads ([how the library is used](#how-contractslibrary-is-used)) |
| **Network & license** | Live on preprod ([addresses and policy IDs](#live-on-preprod)) · web app hosted at [taper-wheat.vercel.app](https://taper-wheat.vercel.app) · [MIT License](LICENSE) |
| **Verified results** | `43/43` Aiken tests (28 refusals, 9 property tests over random cases) · `8/8` attacks refused on a local devnet · `24/24` off-chain tests · a [security self-review](#security-self-review) whose two findings are fixed and redeployed · a full sale, a web-app buy and a 2-of-3 multisig treasury's sale on preprod on the fixed validator · five attacks on the live auction, refused by a preprod node, from the page · earlier, a partial claim and a Lace buy through the hosted site |
| **Honest scope** | Plain native tokens · pay-as-bid, with no refund down to a final price · one auction is one UTxO, so buys queue at about one per block · vesting schedules are the seller's choice, shown to buyers before they buy · every visitor to the hosted site shares one Demeter port |

**[▶ Demo](https://youtu.be/UyZrNYmN9TA)** · **[Live app](https://taper-wheat.vercel.app)** · **[Verify it](#verify-it)** · **[A sale, step by step](#a-sale-with-taper)** · **[What it refuses](#what-the-validator-refuses)** · **[Results](#results)** · **[Traps we hit](#real-cardano-traps-we-hit-and-fixed)** · **[Specification](spec/taper.md)** · **[Pitch deck](pitch/taper-pitch.pdf)**

## Why it matters

Launching a token on Cardano today forces two bad choices.

- **Price.** Fixed-price sales make the team guess. Guess low and bots buy the
  supply in the first block, then sell to the community; guess high and the sale
  stalls. A falling price lets buyers reveal what the token is worth.
- **Trust.** Vesting is usually a promise. ContractsLibrary's own vesting docs say
  it plainly: nothing on-chain checks a lock someone else creates. A launchpad can
  "vest" buyers' tokens in a lock with the wrong beneficiary, a shorter schedule,
  or not lock them at all, and the raise usually lands in a wallet the team can
  spend the same day.

Taper makes every lock it creates part of the transaction the validator checks:
the buyer's lock at Buy and the seller's raise lock at Settle. Buyers can read
the full vesting terms in the auction datum before they bid.

**Picture a team selling 100,000 tokens through a launchpad.** Today it has to guess a
price, and the vesting the launchpad advertises is a lock nobody on-chain checks. With
Taper the price finds its own level, and every buyer's lock and the team's raise lock are
checked in the same transaction that creates them.

## What sets Taper apart

1. **The market sets the price, and rushing doesn't pay.** Buyers pay the curve price at the
   moment their transaction becomes valid. The price only falls and the ledger refuses a start
   time in the future, so a buyer can only overpay. Property tests check the curve and the buy rule over random
   lots and times ([T3](spec/taper.md#7-invariants)).
2. **Every purchase vests, and the validator checks the lock.** The library doesn't check a
   vesting lock when it's created, so Taper does: a Buy must send the tokens to a lock whose
   datum is exactly the buyer and the advertised schedule. 28 Aiken refusal tests, five refusal properties and 8 devnet
   attacks back it ([what it refuses](#what-the-validator-refuses)), and a self-review's two
   findings are fixed and redeployed ([self-review](#security-self-review)).
3. **The raise vests too, and anyone can settle.** After the end or a sell-out, any wallet can
   settle: the raise minus the fee goes into a vesting lock for the seller with no admin path,
   the fee to the address fixed at creation, and unsold tokens back. If nothing sold, the seller
   gets everything back ([on preprod](https://preprod.cardanoscan.io/transaction/ff2e6e68b8833ab664990e75cf92cbf3cec5c784afe133775120ad1aa7a49c82)).
4. **Built from ContractsLibrary's pieces.** Linear vesting for every lock, Settings for a fee
   capped at 5%, the claim builder for both sides, and its script authorization for a multisig
   treasury that sells and claims its raise. Building on it turned up three issues, all reported
   upstream ([#139](https://github.com/input-output-hk/contracts-library/issues/139), [#140](https://github.com/input-output-hk/contracts-library/issues/140), [#149](https://github.com/input-output-hk/contracts-library/issues/149)).

## A sale with Taper

What each side does, and what is guaranteed at each step. Every row ran on preprod, on the
current validator.

| Step | Who does what | What's guaranteed | Proven on preprod |
|---|---|---|---|
| **Start** | The seller locks 10 lots of 1,000 TAPER with the price curve and both vesting schedules | The auction token is minted once; the auction holds exactly that token, the full supply and the deposit; the fee is copied from Settings and capped at 5% | [`2e3674ac…5dd7`](https://preprod.cardanoscan.io/transaction/2e3674ac6005a740e42b8968f79346e76345f68b0c8b2d43b16b76e6a4085dd7) |
| **Buy** | A buyer picks a number of lots, sees the total and signs | They pay at least the curve price at their transaction's start; the tokens go to a vesting lock for them on the advertised schedule; the terms can't change; no vesting lock can be spent alongside | [`99d318c5…10fd`](https://preprod.cardanoscan.io/transaction/99d318c52972cdc93450cdd7d15f90b6fa65a52c4c02fae8f9f72ecc35e610fd), then [`028ee0cb…447b`](https://preprod.cardanoscan.io/transaction/028ee0cb7388e4e8d8995563b7e60988536b7659987434853e20c0e7b0ef447b) later and cheaper |
| **Sale ends** | Anyone settles, here the buyer | The raise minus the fee goes into a vesting lock for the seller; the fee goes to the address fixed at creation; unsold tokens and the deposit go back; the auction token is burned | [`77a49872…8b3a`](https://preprod.cardanoscan.io/transaction/77a498729a93d1f15c53c65c0bd83e419f1bbdfb1216ebc80fec943859c78b3a) |
| **No buyers** | Anyone settles an auction that sold nothing | No raise lock and no fee; the seller gets the supply and the deposit back | [`ff2e6e68…9c82`](https://preprod.cardanoscan.io/transaction/ff2e6e68b8833ab664990e75cf92cbf3cec5c784afe133775120ad1aa7a49c82) |
| **Vesting** | Each side claims what has vested, all of it or part | The library's vesting validator releases only the vested share; a partial claim leaves the rest locked | [`98eeff24…2682`](https://preprod.cardanoscan.io/transaction/98eeff2499c0cb4ab9ae1061a705895f82f0bdbe9b331678ce1d122480da2682), [`b63ea047…1a47`](https://preprod.cardanoscan.io/transaction/b63ea0471d128c1216fc1722b9c4365c7726d2bef27fdf3ceee49266e53c1a47) (buyer), [`6131bdc4…2f6e`](https://preprod.cardanoscan.io/transaction/6131bdc45d90102bf1641197200aaa8a5e081100e3a8c06fcacfffaa8a7a2f6e) (seller), [`ccace16f…d4eb`](https://preprod.cardanoscan.io/transaction/ccace16f07fbb73585635e6c2c23213b5c6e054e8d72f0a791f4e24ccd3ad4eb) (partial, earlier run; the vesting script is unchanged) |

## Where each judging criterion is shown

The hackathon's five judging criteria and the evidence for each. Eligibility requirements
are in the [next table](#requirements-and-where-each-one-is).

| Criterion | Evidence |
|---|---|
| Technical execution | One validator for spend and mint; price at the validity lower bound; one Taper input and no vesting input per transaction against double satisfaction; builders take the start time from the chain tip ([how it works](#how-it-works), [traps we hit](#real-cardano-traps-we-hit-and-fixed)) |
| Innovation | Price discovery and enforced vesting in one sale. ContractsLibrary lists auctions as unbuilt ([#13](https://github.com/input-output-hk/contracts-library/issues/13)); Taper builds one from the library's own pieces |
| Completion | A full sale on preprod on the fixed validator and a buy from the web app's own button; on the first validator, every step from the web app and a Lace buy through the hosted site; `just build` and `just test` green ([results](#results), [verify it](#verify-it)) |
| Security | 28 Aiken refusal tests, 9 property tests over random cases (5 of them refusals), 8 devnet attacks, five attacks anyone can run against the live auction from the page, two mutation checks and a threat model; a self-review found two holes, both fixed, tested and redeployed ([self-review](#security-self-review), [what it refuses](#what-the-validator-refuses), [spec §8](spec/taper.md#8-threat-model)) |
| Tools | First commit from cardano-init; ContractsLibrary's vesting, Settings, claim builder and NFT naming, each load-bearing; three library issues reported upstream ([how the library is used](#how-contractslibrary-is-used), [#139](https://github.com/input-output-hk/contracts-library/issues/139), [#140](https://github.com/input-output-hk/contracts-library/issues/140), [#149](https://github.com/input-output-hk/contracts-library/issues/149)) |

## Requirements, and where each one is

<details>
<summary>Nine requirements, each linked to where it is met</summary>

| Requirement | Where |
|---|---|
| New project, public from the start, first commit generated by cardano-init | [`7810361`](https://github.com/fexx301/cardano-devx-2026/commit/7810361388fb9fdfcf1f77f23f3beb2fae686b45) "scaffold project with cardano-init", 11 Dec 2026 07:22 UTC |
| Uses ContractsLibrary | [How ContractsLibrary is used](#how-contractslibrary-is-used) |
| `just build` and `just test` pass, including the devnet end-to-end test | [Verify it](#verify-it), step 4, and [CI](https://github.com/fexx301/cardano-devx-2026/actions/workflows/ci.yml) on every push |
| Tests for the validator | [`rules.test.ak`](on-chain/lib/taper/rules.test.ak), [`taper.integration.test.ts`](off-chain/src/taper.integration.test.ts) |
| Validators on preprod, with script addresses and policy IDs | [Live on preprod](#live-on-preprod) |
| Frontend on preprod with one command, `.env.example`, an external provider key | `just frontend`, [`frontend/.env.example`](frontend/.env.example), [Run it locally](#run-it-locally) |
| Team and overview | [Team](#team), and the overview above |
| Pitch showing possible profitability | [`pitch/taper-pitch.pdf`](pitch/taper-pitch.pdf), [Business model](#business-model) |
| Reused open source identified | [Open source used](#open-source-used) |

</details>

## Verify it

From 10 seconds to 6 minutes, the first two with nothing to install:

1. **Use the live app (1 minute, a preprod wallet).** Open [taper-wheat.vercel.app](https://taper-wheat.vercel.app).
   An auction is open until about 12:00 UTC on 20 Dec 2026: 100 lots of 1,000 TAPER,
   50 ada falling to 5 ada, tokens vest over 7 days and the raise over 30 days
   ([create tx](https://preprod.cardanoscan.io/transaction/c3c2f7e23594e184a98f7b968016d21c094e77b76e80f43245d073a83adafad1)). Connect a CIP-30 wallet such as Lace, set to preprod,
   with test ada from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet),
   and buy a lot or start your own auction. With no wallet at all, press **Run the attacks**
   under *Try to break it*: the page builds an honest buy and five attacks against the live
   auction from a test buyer's public address, a preprod node runs the scripts, and each
   attack comes back refused by the Taper validator. Nothing is signed or sent. The page reads the chain through a Demeter port
   from the hackathon's credits, by way of a server function ([`api/chain.ts`](api/chain.ts))
   that keeps the key off the browser. Every visitor shares that port; if the page can't read
   the chain, run it locally.

   <img src="brand/app-auction.png" alt="The live preprod auction in the Taper web app: the price per lot of 1,000 TAPER, falling to a 5 ADA floor, with the buyers' and the seller's vesting terms" width="600">

2. **Read the live auction from the chain (10 seconds, just `curl`):**
   ```bash
   curl -s -X POST https://preprod.koios.rest/api/v1/address_utxos -H 'content-type: application/json' \
     -d '{"_addresses":["addr_test1wr6dwvgagd2yx8v205nkt63uptz99qpj7jkycpv3yaar59c8nmsaa"],"_extended":true}'
   # expected: one UTxO at the Taper script, holding the auction NFT and the TAPER still for sale
   ```
3. **Run the validator tests (seconds, needs Aiken 1.1.24):**
   ```bash
   cd on-chain && aiken check
   # expected: 43 tests | 43 passed | 0 failed
   ```
4. **Run everything, devnet included (about 6 minutes; needs just, Node 20+, Aiken, Yaci DevKit and Docker).** [CI](https://github.com/fexx301/cardano-devx-2026/actions/workflows/ci.yml) runs the same on every push.
   ```bash
   just build && just test
   # expected: 43 Aiken tests pass, 24 off-chain tests pass (16 of them on a fresh Yaci devnet), then "All tests passed"
   ```

## How it works

```mermaid
flowchart LR
  subgraph T["Checked by the Taper validator"]
    direction LR
    C["<b>1 · Create</b><br/>the seller locks the tokens<br/>and the terms; the fee<br/>is read from Settings"]
    B["<b>2 · Buy</b><br/>a buyer pays the curve price;<br/>the tokens go into a<br/>vesting lock for the buyer"]
    S["<b>3 · Settle</b><br/>anyone, after the end:<br/>the raise minus the fee goes into<br/>a vesting lock for the seller"]
    C --> B --> S
  end
  subgraph V["Released by ContractsLibrary vesting"]
    L["<b>4 · Claim</b><br/>each side claims<br/>as its lock vests"]
  end
  S --> L
```

One Aiken validator, [`on-chain/validators/taper.ak`](on-chain/validators/taper.ak), is both the auction's spending
script and its NFT minting policy. The rules live in
[`on-chain/lib/taper/rules.ak`](on-chain/lib/taper/rules.ak); the full specification, with invariants and a threat model, is
[`spec/taper.md`](spec/taper.md).

- **Create** mints a one-shot auction NFT whose name is derived from a spent
  seed UTxO. It reads the fee from the ContractsLibrary Settings instance as a
  reference input, copies it into the auction datum and refuses anything above
  5%. The auction UTxO must hold exactly the NFT, the full supply and the
  seller's deposit.
- **Buy** charges `price(lower bound of the validity range) × lots`. The price
  never rises and the ledger won't accept a lower bound in the future, so a
  buyer can only overpay, never underpay. The purchased tokens must go to a
  ContractsLibrary vesting UTxO whose datum is exactly
  `{beneficiary: buyer, locker: buyer, the tokens, the auction's buyer schedule}`.
- **Settle** is open to anyone once the auction has ended or sold out. It burns
  the NFT, sends the raise minus the fee to a vesting UTxO for the seller on the
  auction's raise schedule, pays the fee to the address snapshotted at creation
  and returns unsold tokens and the deposit to the seller.

### What the validator refuses

Every row is a test that must fail. Aiken tests are in
[`on-chain/lib/taper/rules.test.ak`](on-chain/lib/taper/rules.test.ak) (43 tests: 28 refusals, 6 happy paths and 9 property
tests, each run on 100 random cases); devnet tests are in
[`off-chain/src/taper.integration.test.ts`](off-chain/src/taper.integration.test.ts), where each attack must fail in
script evaluation while the honest transaction succeeds in the same state.

| Attack | Aiken test | Also on devnet |
|---|---|---|
| Pay one lovelace less than the curve price | `buy_underpays_by_one_lovelace`, and `prop_buy_underpaying_by_any_amount_is_refused` | ✓ |
| Pay a later, lower price on a transaction valid from an earlier time | `buy_backdated_lower_bound_pays_the_earlier_price` | |
| Lock the buyer's tokens for someone else | `buy_lock_for_someone_else`, and `prop_buy_lock_for_any_other_key_is_refused` | ✓ |
| Take the tokens unlocked | `buy_liquid_tokens_instead_of_a_lock` | ✓ |
| Lock with a shorter schedule than advertised | `buy_lock_with_a_shorter_schedule` | |
| Two auctions in one transaction share one lock (double satisfaction) | `double_satisfaction_two_auctions_one_lock` | ✓ |
| Two settles share one raise lock | `double_satisfaction_two_settles_one_raise` | |
| Claim an earlier, identical lock inside a new buy, so the new lock doubles as the claim's continuation | `buy_while_claiming_an_earlier_identical_lock` | ✓ |
| The same at settle, with an earlier, identical raise lock | `settle_while_claiming_an_earlier_identical_raise_lock` | |
| Give a lock a stake part, so whoever builds it stakes and votes with the locked ada | `buy_lock_with_a_stake_credential`, `settle_raise_lock_with_a_stake_credential` | |
| Buy from a fake auction UTxO without the NFT | `buy_from_a_fake_auction_without_nft` | |
| Rewrite the auction terms in the continuing output | `buy_rewrites_the_terms` | |
| Settle early with supply left, to dump it | `settle_early_with_supply_left`, and `prop_settle_before_the_end_with_supply_left_is_refused` | ✓ |
| Pay the raise to the settler | `settle_raise_to_someone_else` | ✓ |
| Pay the raise to the seller unlocked | `settle_raise_paid_liquid_to_the_seller` | |
| Count one output as both fee and return | `settle_one_output_counted_as_fee_and_return` | |
| Create with a fee that differs from Settings | `create_fee_not_matching_settings` | ✓ |
| Create with a fee above the 5% cap | `create_fee_above_the_cap` | |

The other nine Aiken refusals cover buying before the start or past the end,
overselling, settling without burning the NFT, a raise streamed faster than
promised, a fee paid to another address, an unending buyer schedule, short
supply at creation and a seller set to the vesting script. Mutation checks back
the double-satisfaction rows: removing the one-Taper-input rule makes exactly the
two shared-lock tests fail, and removing the no-vesting-input rule makes exactly
the two claim-inside tests fail.

Property tests drive the same rules over 100 random cases each. Five must be refused in
every case: underpaying by any amount, buying more lots than remain, locking for any other
key, a raise lock short by any amount, and settling early with any supply left. Two must be
accepted in every case: a buy at the curve price and a settle with the exact split, across
random lots, times and amounts. Removing the payment rule makes exactly the two
underpayment tests and the underpayment property fail; removing the settle end-time rule,
exactly the early-settle test and its property.

### Security self-review

On 11 December we reviewed the validator against the rules of the library it builds on,
and found two holes. Both are fixed, tested and redeployed: the addresses and policy ID
below are the fixed validator, and the runs before the fix are listed separately.

| Finding | Severity | Fix | Tests |
|---|---|---|---|
| A buyer could claim an earlier lock inside a new buy of the same size. The library's claim accepts any output with the lock's address and datum as its continuation, and the new lock has exactly that datum, so the earlier lock's tokens came out unlocked; only the last purchase stayed vested. Reproduced on a devnet; the seller's raise had the same hole with an identical earlier raise lock | High | A Buy or Settle may not spend any vesting UTxO | `buy_while_claiming_an_earlier_identical_lock`, `settle_while_claiming_an_earlier_identical_raise_lock`, a devnet attack, and refused on preprod by the fixed validator |
| Lock addresses could carry any stake part. Whoever settled chose who stakes, and votes with, the seller's raise for its whole schedule, because the library keeps a lock's address | Medium-low | Every lock must have no stake part | `buy_lock_with_a_stake_credential`, `settle_raise_lock_with_a_stake_credential` |

Each new test fails against the earlier validator and passes against the fixed one.
The first finding comes from how the library's claim recognises a continuing lock, so other
projects that create vesting locks can meet it too; it is reported upstream as
[contracts-library#140](https://github.com/input-output-hk/contracts-library/issues/140).
Documented rather than fixed, with the reasons in [spec §8](spec/taper.md#assumptions--out-of-scope):
a payment to the seller from another contract in the same Settle could be counted as the
seller's return (at most the deposit is at stake), and two separate Taper deployments
with identical terms could share a lock.

### How ContractsLibrary is used

| Library piece | Where | What breaks without it |
|---|---|---|
| Linear vesting (`VestingDatum`, Aiken types) | Buy and Settle check the exact lock datum | Taper would have to ship and audit its own lock contract, and buyers would have to trust a new one |
| Vesting off-chain (`vestingScript`, `vestingDatumToData`, `claimParts`) | buyer and raise locks; both claims, and a multisig treasury's claim through its withdraw-0 (`authorizer`) | Lock outputs and claims would be hand-built, with no shared encoding |
| Settings (`get_settings_datum`, `launchParts`) | Create reads the fee; deploy launches the instance | The fee would be a hard-coded parameter, or a datum a seller could fake |
| DAO utility `token_name_from_ref` | auction NFT name from the seed UTxO | One-shot NFT naming would be reimplemented |

## Live on preprod

Deployment record: [`deployments/preprod.json`](deployments/preprod.json).

| What | Value |
|---|---|
| Taper validator (spend + mint) script hash, also the auction NFT **policy ID** | `f4d7311d4354431d8a7d2765ea3c0ac4528032f4ac4c0591277a3a17` |
| Taper script address (live auctions) | `addr_test1wr6dwvgagd2yx8v205nkt63uptz99qpj7jkycpv3yaar59c8nmsaa` |
| ContractsLibrary vesting script hash | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Vesting script address (buyer and raise locks) | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| ContractsLibrary Settings **policy ID** (fee settings NFT) | `ae6ec5ed8df411ae35147a11f712326ed494f7588d01d2a25bf335af` |
| Settings script address | `addr_test1wzhxa30d3h6prt34z3apracjxfhdf98htzxsr54zt0enttcu3skmr` |
| Demo token `TAPER` policy ID | `50017a268a9aa5222627b12b5905258373c504e043345b1f6a21e6c8` |
| First Taper validator, before the [self-review](#security-self-review) | `9947f3894fc230d680c2905d0ac4aaebbebe5afae0f94acc7c73c80a` at `addr_test1wzv50uufflprp45qc2g96zky4t4ma0j6lts0jjkv03euszstq4fkl` |

### Results

On the current validator (`f4d7311d…`):

| Run | What happened | Evidence |
|---|---|---|
| Complete sale | 10 lots, 10 ada falling to 2 ada over 12 minutes; buys at 9.553912 and 8.298356 ada; settled by the buyer; three claims ([all 8 transactions](#the-complete-sale)) | [`2e3674ac…5dd7`](https://preprod.cardanoscan.io/transaction/2e3674ac6005a740e42b8968f79346e76345f68b0c8b2d43b16b76e6a4085dd7), [`77a49872…8b3a`](https://preprod.cardanoscan.io/transaction/77a498729a93d1f15c53c65c0bd83e419f1bbdfb1216ebc80fec943859c78b3a) |
| The self-review's attack | Between the two buys, a buy that also claims the buyer's first lock, built on preprod: refused in script evaluation by the Taper script (`Spend[0] failed`); built only, never submitted | the devnet test of the same attack, in [`taper.integration.test.ts`](off-chain/src/taper.integration.test.ts) |
| No-sale settle | 5 lots, nothing bought: supply and deposit back to the seller; no fee and no raise lock; the auction token burned | [`5becd4f1…f442`](https://preprod.cardanoscan.io/transaction/5becd4f1be0bdf487dbc6261fb332f925697afb1c22ea078ddba334c85fdf442), [`ff2e6e68…9c82`](https://preprod.cardanoscan.io/transaction/ff2e6e68b8833ab664990e75cf92cbf3cec5c784afe133775120ad1aa7a49c82) |
| Web-app buy | 1 lot of the judges' auction from the page's own Buy button, with a test wallet, reading and submitting through Demeter: 49.883109 ada paid; 1,000 TAPER locked for the buyer's key, with no stake part | [`f17b7dcc…fdd6`](https://preprod.cardanoscan.io/transaction/f17b7dcc213f2420fadb893ccf791d0c66d7033e5735b1ea2c9d12774eb0fdd6) |
| 2-of-3 treasury sale | A native multisig treasury (any 2 of 3 keys) sold 1,000 DAOT. Two members signed the listing, which also registered the treasury's stake credential; a buyer bought 2 lots and settled; then one transaction, signed by two members, claimed the 18.566786 ada raise through the treasury's withdraw-0 and swept the 800 unsold DAOT and the deposit back into the treasury | create [`10ce5835…248a`](https://preprod.cardanoscan.io/transaction/10ce5835b2b6f93bafb0c233f3b37a059a676ed0941548ff544a2cef881f248a), settle [`faf3df76…9aae`](https://preprod.cardanoscan.io/transaction/faf3df76d7c6a6eef3b9983456a9966e07449c66c5f93894a207d88cacfe9aae), claim [`10466941…f363`](https://preprod.cardanoscan.io/transaction/1046694109a90c7acf7015a44b599fc8b4437e9040337aa4d142501647e6f363) |
| Judges' auction | 100 lots of 1,000 TAPER, 50 ada falling to 5 ada until about 12:00 UTC on 20 Dec 2026; tokens vest over 7 days, the raise over 30 | [`c3c2f7e2…fad1`](https://preprod.cardanoscan.io/transaction/c3c2f7e23594e184a98f7b968016d21c094e77b76e80f43245d073a83adafad1) |
| Devnet attacks | On a fresh Yaci devnet, 8 attacks fail in script evaluation while the honest transaction passes in the same state; the same suite runs the 2-of-3 treasury sale end to end | [`taper.integration.test.ts`](off-chain/src/taper.integration.test.ts) |
| Validator tests | 43 Aiken tests: 28 refusals, 6 happy paths, 9 property tests over 100 random cases each; mutation checks back the double-satisfaction, claim-inside, payment and settle-timing rules | [`rules.test.ak`](on-chain/lib/taper/rules.test.ak) |

#### The complete sale

<details>
<summary>10 lots of 1,000 TAPER, 10 ada falling to 2 ada over 12 minutes, 2% fee: 8 transactions</summary>

| Step | Transaction |
|---|---|
| Fee Settings (200 bps), launched for the first deployment and reused | [`f05fb016…4dd2`](https://preprod.cardanoscan.io/transaction/f05fb0164f9f9fc1f2cbc11f60bf53a2252bd034a4dcd08d774d758bc2cd4dd2) |
| Create the auction | [`2e3674ac…5dd7`](https://preprod.cardanoscan.io/transaction/2e3674ac6005a740e42b8968f79346e76345f68b0c8b2d43b16b76e6a4085dd7) |
| Buy 1 lot at 9.553912 ada; 1,000 TAPER locked for the buyer | [`99d318c5…10fd`](https://preprod.cardanoscan.io/transaction/99d318c52972cdc93450cdd7d15f90b6fa65a52c4c02fae8f9f72ecc35e610fd) |
| Buy 1 lot at 8.298356 ada, later and cheaper | [`028ee0cb…447b`](https://preprod.cardanoscan.io/transaction/028ee0cb7388e4e8d8995563b7e60988536b7659987434853e20c0e7b0ef447b) |
| Settle, sent by the buyer: 17.495223 ada locked for the seller, 0.357045 ada fee, 8,000 unsold TAPER and the deposit back | [`77a49872…8b3a`](https://preprod.cardanoscan.io/transaction/77a498729a93d1f15c53c65c0bd83e419f1bbdfb1216ebc80fec943859c78b3a) |
| Buyer claims both vested locks, 2,000 TAPER (library `claimParts`) | [`98eeff24…2682`](https://preprod.cardanoscan.io/transaction/98eeff2499c0cb4ab9ae1061a705895f82f0bdbe9b331678ce1d122480da2682), [`b63ea047…1a47`](https://preprod.cardanoscan.io/transaction/b63ea0471d128c1216fc1722b9c4365c7726d2bef27fdf3ceee49266e53c1a47) |
| Seller claims the vested raise, 17.495223 ada (library `claimParts`) | [`6131bdc4…2f6e`](https://preprod.cardanoscan.io/transaction/6131bdc45d90102bf1641197200aaa8a5e081100e3a8c06fcacfffaa8a7a2f6e) |

</details>

#### Earlier runs, on the first validator

Before the [self-review](#security-self-review), at `addr_test1wzv50uufflprp45qc2g96zky4t4ma0j6lts0jjkv03euszstq4fkl`.
The demo video shows the first of these.

<details>
<summary>Seven runs: the demo video's sale, the first complete sale, the web app with a test wallet, two Lace buys, a partial claim and a no-sale settle</summary>

| Run | What happened | Evidence |
|---|---|---|
| Demo-video sale, from the web app | 10 lots, 50 ada falling to 5 ada over 6 minutes; 1 lot bought at 42.8645 ada; settled; the buyer claimed 1,000 TAPER and the seller the 42.00721 ada raise, each vesting over 4 minutes | [`2e1d7276…e6c9`](https://preprod.cardanoscan.io/transaction/2e1d7276d5b4255d0c79d59584fc96d0f12c2284ce39c3f8b6fbe5a61a73e6c9), [`7ef0dd37…ea02`](https://preprod.cardanoscan.io/transaction/7ef0dd37a1e929a329a05a1147c2a56c6509fc109f90b7cd10279112ec0cea02), [`308d29ed…1e1b`](https://preprod.cardanoscan.io/transaction/308d29ed0a3db9b0fd4eb7737accc6bfcc7e509be251eabd1c0c4c3db5ed1e1b), [`3e7766cc…04fe`](https://preprod.cardanoscan.io/transaction/3e7766cc2de9fd8ba12e9e2467d19ff0ff70e9da9422c4e53e47c20f04aa04fe), [`61ecb4ce…bd66`](https://preprod.cardanoscan.io/transaction/61ecb4cec08756c53b69fa84aba7176ee869e3cabe6bccc4ce9fb1ed6dbfbd66) |
| First complete sale | 10 lots, 10 ada falling to 2 ada over 15 minutes; 3 lots at 9.383512 ada, then 2 at 7.854623; settled by the buyer: 42.982587 ada locked for the seller, 0.877195 ada fee; three claims | [`119bdb16…deca`](https://preprod.cardanoscan.io/transaction/119bdb16a4bc4c1bc64821f0388694109e51b726c77a8cc6d3c27d1887dfdeca), [`3c6cb105…39bf`](https://preprod.cardanoscan.io/transaction/3c6cb10549b4ca08a563263f88fa53e810fb68b2f5d645f32a518c6b1a6839bf), [`dccade65…4ebf`](https://preprod.cardanoscan.io/transaction/dccade65175f12e723122f60430100e32197bc7eb2756e53d64ed13a21334ebf), [`270f0d8f…cffd`](https://preprod.cardanoscan.io/transaction/270f0d8f3b76ebdfa6a015bdcd5d74e1c90f612dce34d5f4c126a1beb567cffd), [`95e528ed…ff70`](https://preprod.cardanoscan.io/transaction/95e528ed6d930bcaa30c08043371686c7bea122523ee424b4b45797699edff70), [`24057fed…7555`](https://preprod.cardanoscan.io/transaction/24057fed4d8bc25e4da73f919ed8d1ee338602de37220cee85f5cb23615c7555), [`3a43b2b7…cbcc`](https://preprod.cardanoscan.io/transaction/3a43b2b7edeeb976866848490ec76560413deaee24ffe70d40e3ea808929cbcc) |
| Web app with a test wallet | Start an auction, buy 2 lots, settle, claim both locks, from the page's own buttons | [`aade254d…422c`](https://preprod.cardanoscan.io/transaction/aade254de907a540c46a8f4c0638fa5c6f3131b63b9b3d51af40bf64e1e0422c), [`756256e0…4ccc`](https://preprod.cardanoscan.io/transaction/756256e0da42e8bd98f83941233588b9b900dc766edcac8d6e16ab4891314ccc), [`3307b70d…1a64`](https://preprod.cardanoscan.io/transaction/3307b70d42f80e3469a28aa14591ef86a05ca112e994cdcb98a65d3923b81a64), [`9dcd52f5…6d7b`](https://preprod.cardanoscan.io/transaction/9dcd52f5d7b95f7c05d95e6828bc7f40c9c9077fd8dc7268dcbfedc2208f6d7b), [`576db102…d524`](https://preprod.cardanoscan.io/transaction/576db102fec10a3163d700b3a506b254d9e0ecbbf7f8629b584bacc67ac0d524) |
| Lace through the web app | 1 lot at 49.583278 ADA | [`07ef164c…0da3`](https://preprod.cardanoscan.io/transaction/07ef164c549fe4500b3d5fe39cca9a0039e1085581c732c3b11ec0ffb3850da3) |
| Lace through the hosted site | 1 lot at 48.738639 ADA; 1,000 TAPER locked for the buyer's key | [`5900ec3d…f5a5`](https://preprod.cardanoscan.io/transaction/5900ec3d201cfc609413cab772a4431faac3434ae9ab95c1fac3cd6d7176f5a5) |
| Partial claim from the web app | 641 of 1,000 TAPER had vested and were claimed; the other 359 stayed locked with the lock's 2 ada | [`ccace16f…d4eb`](https://preprod.cardanoscan.io/transaction/ccace16f07fbb73585635e6c2c23213b5c6e054e8d72f0a791f4e24ccd3ad4eb) |
| First no-sale settle | Supply and deposit back to the seller; no fee and no raise lock; the auction token burned | [`0114dd3c…df47`](https://preprod.cardanoscan.io/transaction/0114dd3c4a0227a3745622fabd81b8f3e8b2dc990f114e0306027441a8c9df47), [`9204a965…94d9`](https://preprod.cardanoscan.io/transaction/9204a96556515d992d00ebfb3735771cb8d7bef0a00d4b686fe6f0a0ec4894d9) |

</details>

## Real Cardano traps we hit and fixed

- **The library's claim builder left too little ada in a partial claim.** `claimParts` defaults
  the remaining lock to 1.5 ada, below the 1.69 ada a lock holding tokens needs. Taper passes the
  lock's own 2 ada ([`9836c19`](https://github.com/fexx301/cardano-devx-2026/commit/9836c19), with a unit test), a [partial claim](https://preprod.cardanoscan.io/transaction/ccace16f07fbb73585635e6c2c23213b5c6e054e8d72f0a791f4e24ccd3ad4eb)
  on preprod proves it, and it is reported as [contracts-library#139](https://github.com/input-output-hk/contracts-library/issues/139).
- **The ledger checks a transaction's start against its tip, not the clock.** The preprod tip can
  trail the clock by a minute, and a claim starting at the clock was refused
  (`OutsideValidityIntervalUTxO`). Builders now start at the latest block's slot ([`3fee29f`](https://github.com/fexx301/cardano-devx-2026/commit/3fee29f));
  a buyer pays that block's price, slightly more, never less.
- **Mesh's Koios client sends `Authorization: Bearer undefined` without a token, and Koios refuses
  it.** The header is gone from the CLI ([`c95807d`](https://github.com/fexx301/cardano-devx-2026/commit/c95807d)) and the web app ([`f72ebec`](https://github.com/fexx301/cardano-devx-2026/commit/f72ebec)); until then
  the hosted site listed no auctions.
- **Koios answers the CORS preflight but leaves the header off its responses.** The dev server relays
  `/chain` ([`5cc14db`](https://github.com/fexx301/cardano-devx-2026/commit/5cc14db)) and the hosted site uses a Vercel function ([`f17d9d1`](https://github.com/fexx301/cardano-devx-2026/commit/f17d9d1)) that adds the
  Demeter key on the server. The hosted page's JavaScript was checked and holds no key.
- **Mesh's Koios fetch returns an empty list on any error,** so a refused read looked like "No live
  auctions". The page now reads the Settings record first and shows a retrying error ([`9afe71e`](https://github.com/fexx301/cardano-devx-2026/commit/9afe71e)).
- **A wallet on the other testnet connects but shows nothing.** The page now says which network it
  expects ([`adb79c6`](https://github.com/fexx301/cardano-devx-2026/commit/adb79c6)).
- **A buy can expire on its way to a block.** One page buy was accepted by Demeter but never landed,
  and a test payment took about 100 seconds to reach a block. The buy window is now 10 minutes
  instead of 2 ([`573f736`](https://github.com/fexx301/cardano-devx-2026/commit/573f736)), still priced as of the block it was built on.
- **Blockfrost closes preprod on 30 December 2026.** The provider-key path leads with Demeter's
  Blockfrost-compatible endpoint, checked with a real key ([`3636230`](https://github.com/fexx301/cardano-devx-2026/commit/3636230), [`9022833`](https://github.com/fexx301/cardano-devx-2026/commit/9022833)).

## Business model

- **Who pays:** the seller, out of the raise at settlement. Listing costs nothing
  upfront, and a sale with no buyers pays no fee.
- **How much:** `fee_bps` of the raise, set in the Settings instance (200 bps on
  preprod) and capped at 500 bps by the validator. It is fixed per auction at
  creation, so changing it never touches a live sale.
- **Who else earns:** any launchpad can run its own Settings instance with its own
  fee address and use Taper as its sale engine.
- **First users:** projects launching a token that want price discovery without a
  bot rush, DAOs selling treasury tokens for ada with buyers' vesting enforced, and
  launchpads that want a sale engine with verifiable locks.

| Raised through Taper a year | Revenue at 2% |
|---|---|
| 1M ada | 20,000 ada |
| 5M ada | 100,000 ada |
| 20M ada | 400,000 ada |

With assumed costs of 50,000 ada for an audit before mainnet (once) and 5,000 ada a
month for providers, hosting and support, Taper covers its running costs at 3M ada
raised a year, and 5.5M in the audit year. These figures are illustrative; the costs
are planning assumptions, not quotes. Pitch deck:
[`pitch/taper-pitch.pdf`](pitch/taper-pitch.pdf) (source: [`pitch/pitch.html`](pitch/pitch.html)).

## Run Taper as your launchpad's sale engine

Three steps, with the same validator and the library's vesting:

1. **Launch your own fee Settings.** `npx tsx src/cli.ts deploy <feeBps> [feeAddress] [applyDelayMinutes]`
   launches a ContractsLibrary Settings instance with your fee and fee address and writes
   `deployments/<network>.json`. The validator refuses any fee above 500 bps at Create,
   and later fee changes go through Settings' propose, delay and apply.
2. **List a sale** from the web app's form, or with
   `npx tsx src/cli.ts create <unit> <lotSize> <lots> <startAda> <floorAda> <minutes> [buyerVestMin] [raiseVestMin]`.
3. **Put it in your own frontend.** The transaction builders in
   [`off-chain/src/taper.ts`](off-chain/src/taper.ts) are browser-safe and work with any
   CIP-30 wallet; [`frontend/src/main.ts`](frontend/src/main.ts) shows them wired to a page,
   and the web app picks up the deployment record that `deploy` writes.

## Run it locally

Needs [just](https://github.com/casey/just), Node 20+, [Aiken](https://aiken-lang.org) 1.1.24 and, for the devnet test,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`) with Docker running.

```bash
just build      # compile the validator, bundle the blueprint, build the off-chain library
just test       # Aiken tests, off-chain unit tests, then a full devnet run (about 6 minutes)
just frontend   # the web app on http://localhost:5173, against preprod
```

The local page reads the chain through Koios, with no key. To use your own provider, copy
[`frontend/.env.example`](frontend/.env.example) to `frontend/.env.local` and set `BLOCKFROST`
to Demeter's preprod endpoint URL, which carries the key
(`https://<key>.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`), or to a Blockfrost preprod
project id until Blockfrost closes preprod on 30 December 2026; or set `KOIOS_TOKEN`. The dev
server adds the key to the page's chain requests, so it never reaches the browser (checked with
a Demeter key).

<details>
<summary>Command line</summary>

The same builders drive a CLI. Put a preprod wallet's mnemonic in `off-chain/.env` as
`MNEMONIC=…`, then:

```bash
cd off-chain
npx tsx src/cli.ts auctions                    # list live auctions with the current price
npx tsx src/cli.ts buy <auctionNft> <lots>      # buy; tokens land in a vesting lock for you
npx tsx src/cli.ts settle <auctionNft>          # after the end (or sell-out), anyone can settle
npx tsx src/cli.ts locks                        # your vesting locks
npx tsx src/cli.ts claim <txHash#index>         # claim what has vested
```

`deploy`, `mint-token` and `create` start your own instance; see the header of
[`off-chain/src/cli.ts`](off-chain/src/cli.ts).

</details>

## Known limits and design choices

- **Pay-as-bid, not a uniform clearing price.** Early buyers pay more than later
  ones; there are no refunds down to a final price.
- **One auction is one UTxO**, so buys are serialized, about one per block.
  Splitting an auction into parallel lots is future work.
- **The smallest buy is one lot**, and the seller sizes the lot.
- **Vesting schedules are the seller's choice.** Taper enforces the schedules in the
  auction datum, which the page shows before anyone buys, not a minimum length; a
  launchpad that wants minimums can require them in its own listing rules.
- **Sell from a key or a native multisig, not from a library smart wallet.** Settle locks the
  raise in a vesting UTxO whose beneficiary and locker are both the seller, and the library lets a
  script claim or recover a lock only through a withdrawal keyed by that script. In
  ContractsLibrary v0.2.0 the smart wallet's own validator has only spend and mint handlers (its
  `else` fails), so a raise locked for it could never be claimed or recovered. Its delegate
  withdraw-0 scripts can be invoked, but they have no spend handler, so with a delegate as the
  seller the return output (deposit and unsold tokens) would be stranded instead. Reported as
  [contracts-library#149](https://github.com/input-output-hk/contracts-library/issues/149). A native multisig works: once its stake credential is
  registered it can be invoked by a withdraw-0, and it spends its own outputs, as the
  [2-of-3 treasury sale](#results) on preprod and its devnet test show. The validator accepts any
  seller credential, so Taper's builders refuse a script seller unless the caller opts in
  (`allowScriptSeller`, checked by `checkSeller` in [`off-chain/src/taper.ts`](off-chain/src/taper.ts)).
- **Plain native tokens only**; CIP-113 programmable tokens are out of scope.
- A buy is valid from the slot of the latest block, because the ledger refuses
  a start after its tip. On preprod the tip can trail the clock by up to a
  minute, so the buyer pays the price as of that block: slightly more, never less.

More in [`spec/taper.md`](spec/taper.md#assumptions--out-of-scope).

## Repository

<details>
<summary>Where things are</summary>

```
on-chain/validators/taper.ak       validator entry point (spend + mint)
on-chain/lib/taper/                rules, types, Aiken tests
off-chain/src/taper.ts             transaction builders, datum codecs, chain readers (browser-safe)
off-chain/src/cli.ts               command line
off-chain/src/node.ts              provider and wallet wiring (Yaci, Demeter, Blockfrost, Koios)
off-chain/src/*.test.ts            unit and devnet end-to-end tests
frontend/                          Vite web app (CIP-30)
spec/taper.md                      specification, invariants, threat model
deployments/preprod.json           deployed addresses and hashes
pitch/                             pitch deck (PDF and its HTML source)
vercel.json                        hosting: the build, and /chain routed to the relay
api/chain.ts                       hosted chain relay: adds the Demeter key on the server (Koios without one)
```

</details>

## Team

- **Fex**: solo builder ([fexx301](https://github.com/fexx301) on GitHub).

## Open source used

The first commit is the unmodified output of
[cardano-init](https://github.com/input-output-hk/cardano-init) (`--on-chain aiken --off-chain meshjs --devnet yaci`);
its Justfiles, devnet scripts, blueprint bundler and provider wiring remain, and
history shows every change made to them. Taper uses
[ContractsLibrary](https://github.com/input-output-hk/contracts-library-aiken) (Aiken v0.2.0 and
`@contracts-library/meshjs` 0.2.0), [Aiken stdlib](https://github.com/aiken-lang/stdlib) v4,
[aiken-lang/fuzz](https://github.com/aiken-lang/fuzz), [MeshJS](https://meshjs.dev) 2.0.1,
[Yaci DevKit](https://devkit.yaci.xyz), [Vite](https://vite.dev) and vite-plugin-node-polyfills.
Everything under `on-chain/lib/taper`, `on-chain/validators/taper.ak`,
`off-chain/src/taper*.ts`, `off-chain/src/cli.ts`, `frontend/src` and `spec/taper.md` is new.

## License

[MIT](LICENSE). The open-source projects listed above keep their own licenses.
