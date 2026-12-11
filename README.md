<h1><img src="brand/taper-banner.png" alt="Taper" width="520"></h1>

**The price falls until buyers step in. Every purchase vests, and so does the raise.**

Taper is a descending-price (Dutch) token sale for Cardano. A project lists
100,000 tokens in lots of 1,000, starting at 50 ada a lot and falling to 5 ada
over a week. Each buyer pays the price at the moment their transaction becomes
valid, so the market sets the price and bots gain nothing by rushing. The
tokens a buyer receives go straight into a vesting lock for that buyer, and
when the sale ends, the ada raised goes into a vesting lock that streams to the
project. Neither side can dump on day one, and the validator checks these
rules; nobody has to take them on trust.

```
seller creates auction ──► buyers buy at the curve price ──► anyone settles ──► both sides claim as it vests
 (tokens + terms locked;     (tokens locked for each buyer     (raise locked for the       (library claim builder)
  fee read from Settings)     in a library vesting UTxO)        seller, fee paid, rest back)
```

## Why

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

## Live on preprod

Deployment record: [`deployments/preprod.json`](deployments/preprod.json).

| What | Value |
|---|---|
| Taper validator (spend + mint) script hash, also the auction NFT **policy ID** | `9947f3894fc230d680c2905d0ac4aaebbebe5afae0f94acc7c73c80a` |
| Taper script address (live auctions) | `addr_test1wzv50uufflprp45qc2g96zky4t4ma0j6lts0jjkv03euszstq4fkl` |
| ContractsLibrary vesting script hash | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Vesting script address (buyer and raise locks) | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| ContractsLibrary Settings **policy ID** (fee settings NFT) | `ae6ec5ed8df411ae35147a11f712326ed494f7588d01d2a25bf335af` |
| Settings script address | `addr_test1wzhxa30d3h6prt34z3apracjxfhdf98htzxsr54zt0enttcu3skmr` |
| Demo token `TAPER` policy ID | `50017a268a9aa5222627b12b5905258373c504e043345b1f6a21e6c8` |

A complete sale on preprod (10 lots of 1,000 TAPER, 10 ada falling to 2 ada over 15 minutes, 2% fee):

| Step | Transaction |
|---|---|
| Launch fee Settings (200 bps) | [`f05fb016…4dd2`](https://preprod.cardanoscan.io/transaction/f05fb0164f9f9fc1f2cbc11f60bf53a2252bd034a4dcd08d774d758bc2cd4dd2) |
| Create the auction | [`119bdb16…deca`](https://preprod.cardanoscan.io/transaction/119bdb16a4bc4c1bc64821f0388694109e51b726c77a8cc6d3c27d1887dfdeca) |
| Buy 3 lots at 9.383512 ada each; 3,000 TAPER locked for the buyer | [`3c6cb105…39bf`](https://preprod.cardanoscan.io/transaction/3c6cb10549b4ca08a563263f88fa53e810fb68b2f5d645f32a518c6b1a6839bf) |
| Buy 2 lots at 7.854623 ada each, later and cheaper | [`dccade65…4ebf`](https://preprod.cardanoscan.io/transaction/dccade65175f12e723122f60430100e32197bc7eb2756e53d64ed13a21334ebf) |
| Settle, sent by the buyer: 42.982587 ada locked for the seller, 0.877195 ada fee, unsold tokens back | [`270f0d8f…cffd`](https://preprod.cardanoscan.io/transaction/270f0d8f3b76ebdfa6a015bdcd5d74e1c90f612dce34d5f4c126a1beb567cffd) |
| Buyer claims both vested locks, 5,000 TAPER (library `claimParts`) | [`95e528ed…ff70`](https://preprod.cardanoscan.io/transaction/95e528ed6d930bcaa30c08043371686c7bea122523ee424b4b45797699edff70), [`24057fed…7555`](https://preprod.cardanoscan.io/transaction/24057fed4d8bc25e4da73f919ed8d1ee338602de37220cee85f5cb23615c7555) |
| Seller claims the vested raise, 42.982587 ada (library `claimParts`) | [`3a43b2b7…cbcc`](https://preprod.cardanoscan.io/transaction/3a43b2b7edeeb976866848490ec76560413deaee24ffe70d40e3ea808929cbcc) |

The web app ran the same lifecycle on preprod from its own buttons, with a
test wallet (the CLI's buyer key) attached to the page as `window.cardano`: start an
auction ([`aade254d…422c`](https://preprod.cardanoscan.io/transaction/aade254de907a540c46a8f4c0638fa5c6f3131b63b9b3d51af40bf64e1e0422c)),
buy 2 lots ([`756256e0…4ccc`](https://preprod.cardanoscan.io/transaction/756256e0da42e8bd98f83941233588b9b900dc766edcac8d6e16ab4891314ccc)),
settle ([`3307b70d…1a64`](https://preprod.cardanoscan.io/transaction/3307b70d42f80e3469a28aa14591ef86a05ca112e994cdcb98a65d3923b81a64))
and claim both locks ([`9dcd52f5…6d7b`](https://preprod.cardanoscan.io/transaction/9dcd52f5d7b95f7c05d95e6828bc7f40c9c9077fd8dc7268dcbfedc2208f6d7b),
[`576db102…d524`](https://preprod.cardanoscan.io/transaction/576db102fec10a3163d700b3a506b254d9e0ecbbf7f8629b584bacc67ac0d524)).

A buy from Lace, a browser-extension wallet, went through the same page into the
open auction: 1 lot at 49.583278 ADA
([`07ef164c…0da3`](https://preprod.cardanoscan.io/transaction/07ef164c549fe4500b3d5fe39cca9a0039e1085581c732c3b11ec0ffb3850da3)).

A claim part-way through vesting, from the page: 641 of a buyer's 1,000 TAPER had
vested when the transaction became valid, and the other 359 stayed locked with
the lock's 2 ada
([`ccace16f…d4eb`](https://preprod.cardanoscan.io/transaction/ccace16f07fbb73585635e6c2c23213b5c6e054e8d72f0a791f4e24ccd3ad4eb)).
The library's claim builder puts 1.5 ada in the remaining lock by default, which
is below the minimum for a lock that holds tokens, so Taper passes the 2 ada its
locks already hold (reported upstream as
[contracts-library#139](https://github.com/input-output-hk/contracts-library/issues/139)).

A second auction is open until about 12:00 UTC on 20 Dec 2026 so you can buy into it
from the frontend: 100 lots of 1,000 TAPER, 50 ada falling to 5 ada, tokens
vest over 7 days and the raise over 30 days
([create tx](https://preprod.cardanoscan.io/transaction/80c4c6b91bf86ff49329f45089bffef2aa7b8f10b33db73601d092a2ed398d12)).

## Try it

**Hosted, nothing to install:** [taper-wheat.vercel.app](https://taper-wheat.vercel.app), on preprod.
Connect a CIP-30 wallet (Lace, Eternl) set to preprod with some test ada from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet), then buy into the open auction or start your own.
It reads the chain through Koios's free public API, relayed by [`vercel.json`](vercel.json); every visitor
shares that relay, so if Koios starts refusing requests, run the page locally as below.

Needs [just](https://github.com/casey/just), Node 20+, [Aiken](https://aiken-lang.org) 1.1.24 and, for the devnet test,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).

```bash
just build      # compile the validator, bundle the blueprint, build the off-chain library
just test       # Aiken tests, off-chain unit tests, then a full devnet run (about 6 minutes)
just frontend   # the web app on http://localhost:5173, against preprod
```

**Frontend.** Connect a CIP-30 wallet (Lace, Eternl) set to preprod with some
test ada from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
It reads the chain through Koios's public API by default, which needs no key.
To use your own provider, copy [`frontend/.env.example`](frontend/.env.example)
to `frontend/.env.local` and set `BLOCKFROST` to the Blockfrost-compatible
endpoint URL Demeter gives you for preprod (it carries the key:
`https://<key>.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`), or to a
Blockfrost preprod project id until Blockfrost closes preprod on 30 December
2026, or set `KOIOS_TOKEN`. The dev server forwards the page's chain requests
and adds the key itself, so no key is sent to the browser. Checked with a
Demeter preprod key: the page reads the auctions through it, and the key
appears nowhere in what the browser downloads.

**Command line.** The same builders drive a CLI. Put a preprod wallet's
mnemonic in `off-chain/.env` as `MNEMONIC=…`, then:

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

## How it works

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
[`on-chain/lib/taper/rules.test.ak`](on-chain/lib/taper/rules.test.ak) (32 tests: 24 refusals, 6 happy paths, 2
property tests); devnet tests are in
[`off-chain/src/taper.integration.test.ts`](off-chain/src/taper.integration.test.ts), where each attack must fail in
script evaluation while the honest transaction succeeds in the same state.

| Attack | Aiken test | Also on devnet |
|---|---|---|
| Pay one lovelace less than the curve price | `buy_underpays_by_one_lovelace` | ✓ |
| Pay a later, lower price on a transaction valid from an earlier time | `buy_backdated_lower_bound_pays_the_earlier_price` | |
| Lock the buyer's tokens for someone else | `buy_lock_for_someone_else` | ✓ |
| Take the tokens unlocked | `buy_liquid_tokens_instead_of_a_lock` | ✓ |
| Lock with a shorter schedule than advertised | `buy_lock_with_a_shorter_schedule` | |
| Two auctions in one transaction share one lock (double satisfaction) | `double_satisfaction_two_auctions_one_lock` | ✓ |
| Two settles share one raise lock | `double_satisfaction_two_settles_one_raise` | |
| Buy from a fake auction UTxO without the NFT | `buy_from_a_fake_auction_without_nft` | |
| Rewrite the auction terms in the continuing output | `buy_rewrites_the_terms` | |
| Settle early with supply left, to dump it | `settle_early_with_supply_left` | ✓ |
| Pay the raise to the settler | `settle_raise_to_someone_else` | ✓ |
| Pay the raise to the seller unlocked | `settle_raise_paid_liquid_to_the_seller` | |
| Count one output as both fee and return | `settle_one_output_counted_as_fee_and_return` | |
| Create with a fee that differs from Settings | `create_fee_not_matching_settings` | ✓ |
| Create with a fee above the 5% cap | `create_fee_above_the_cap` | |

The other nine Aiken refusals cover buying before the start or past the end,
overselling, settling without burning the NFT, a raise streamed faster than
promised, a fee paid to another address, an unending buyer schedule, short
supply at creation and a seller set to the vesting script. A mutation check
backs the double-satisfaction rows: removing the one-Taper-input-per-transaction
rule makes exactly those two tests fail.

### How ContractsLibrary is used

| Library piece | Where | What breaks without it |
|---|---|---|
| Linear vesting (`VestingDatum`, Aiken types) | Buy and Settle check the exact lock datum | Taper would have to ship and audit its own lock contract, and buyers would have to trust a new one |
| Vesting off-chain (`vestingScript`, `vestingDatumToData`, `claimParts`) | buyer and raise locks; both claims | Lock outputs and claims would be hand-built, with no shared encoding |
| Settings (`get_settings_datum`, `launchParts`) | Create reads the fee; deploy launches the instance | The fee would be a hard-coded parameter, or a datum a seller could fake |
| DAO utility `token_name_from_ref` | auction NFT name from the seed UTxO | One-shot NFT naming would be reimplemented |

## Limits and design choices

- **Pay-as-bid, not a uniform clearing price.** Early buyers pay more than later
  ones; there are no refunds down to a final price.
- **One auction is one UTxO**, so buys are serialized, about one per block.
  Splitting an auction into parallel lots is future work.
- **The smallest buy is one lot**, and the seller sizes the lot.
- **Plain native tokens only**; CIP-113 programmable tokens are out of scope.
- A buy is valid from the slot of the latest block, because the ledger refuses
  a start after its tip. On preprod the tip can trail the clock by up to a
  minute, so the buyer pays the price as of that block: slightly more, never less.

More in [`spec/taper.md`](spec/taper.md#assumptions--out-of-scope).

## Business model

The protocol earns its fee on every completed sale, `fee_bps` of the raise, set
in the Settings instance (200 bps on preprod) and capped at 500 bps by the
validator. Sellers pay it out of proceeds, so listing costs nothing upfront.
At 2%, every 1M ada raised through Taper earns the protocol 20,000 ada. The fee
is fixed per auction at creation, so changing it never touches live sales.
Pitch deck: [`pitch/taper-pitch.pdf`](pitch/taper-pitch.pdf) (source: [`pitch/pitch.html`](pitch/pitch.html)).

## Repository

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
```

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
