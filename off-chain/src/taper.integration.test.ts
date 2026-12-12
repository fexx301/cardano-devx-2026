import { existsSync } from "node:fs";
import { config as loadDotenv } from "dotenv";
import {
  MeshWallet,
  TxBuilder,
  YaciProvider,
  certificate,
  collateral,
  deserializeAddress,
  mint,
  output,
  resolveNativeScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializeRewardAddress,
  spend,
  stringToHex,
  withdrawal,
  type NativeScript,
  type PartEntry,
  type UTxO,
} from "@meshsdk/core";
import { claimParts } from "@contracts-library/meshjs";
import { beforeAll, describe, expect, it } from "vitest";

import { resolveNetwork } from "./node.js";
import {
  buyParts,
  chainNow,
  createParts,
  credentialAddress,
  deploymentFor,
  feeSettingsScript,
  keyCredential,
  launchFeeSettingsParts,
  listAuctions,
  lockDatumFromCbor,
  MIN_LOCK_LOVELACE,
  readFeeSettings,
  settleParts,
  type Auction,
  type AuctionDatum,
  type Deployment,
} from "./taper.js";

// End to end on a local Yaci devnet: launch fee Settings, run two auctions,
// buy, try eight attacks (each must be refused by the validator), settle, and
// claim both vesting locks with the library's claim builder. Skips itself
// when no devnet is configured (INDEXER_URL).

for (const path of ["../.env", ".env.local", ".env"]) if (existsSync(path)) loadDotenv({ path, override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (ok(v)) return v;
    } catch {
      // indexer not caught up yet
    }
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

let provider: YaciProvider;
let builder: TxBuilder;
type Actor = { wallet: MeshWallet; address: string; key: string };

async function actor(ada: string): Promise<Actor> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await provider.addressTopup(address, ada);
  await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length > 0);
  return { wallet, address, key: deserializeAddress(address).pubKeyHash };
}

async function run(who: Actor, parts: PartEntry[]): Promise<string> {
  const built = await builder.build(parts, { payer: who.wallet });
  await built.sign();
  await built.submit();
  await poll(() => provider.fetchUTxOs(built.txHash), (u) => u.length > 0);
  return built.txHash;
}

/** Build must fail in script evaluation: the validator, not the builder, says no. */
async function refused(who: Actor, parts: PartEntry[]): Promise<string> {
  let message = "";
  try {
    await builder.build(parts, { payer: who.wallet });
  } catch (e) {
    message = e instanceof Error ? `${e.message} ${JSON.stringify((e as { details?: unknown }).details ?? "")}` : String(e);
  }
  expect(message, "transaction should have been refused").not.toBe("");
  expect(message).toMatch(/script|evaluat|validator|plutus|redeemer/i);
  expect(message).not.toMatch(/insufficient|not enough|balance/i);
  return message;
}

const lovelace = (u: UTxO[]) => u.reduce((s, x) => s + BigInt(x.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
const quantity = (u: UTxO[], unit: string) =>
  u.reduce((s, x) => s + BigInt(x.output.amount.find((a) => a.unit === unit)?.quantity ?? "0"), 0n);

(indexerUrl ? describe : describe.skip)("Taper on Yaci devnet", () => {
  let operator: Actor, seller: Actor, buyer: Actor, attacker: Actor;
  let dep: Deployment;
  let unit: string;
  let base: AuctionDatum;
  const nfts: string[] = [];
  let lockRef = "";
  // A 2-of-3 native multisig treasury as a seller: seller and trustee sign, a third key does not.
  let trustee: Actor, treasury: string, treasuryScript: NativeScript, treasuryHash = "", treasuryNft = "", treasuryUnit = "";

  /** Build with the treasury taking the change, signed by two of its three members. */
  async function runTreasury(parts: PartEntry[]): Promise<string> {
    const built = await builder.build(parts, { payer: { changeAddress: treasury, utxos: [] } });
    await built.sign({ signers: [seller.wallet, trustee.wallet], partial: false });
    await built.submit();
    await poll(() => provider.fetchUTxOs(built.txHash), (u) => u.length > 0);
    return built.txHash;
  }

  const auction = async (nft: string): Promise<Auction> => {
    const a = (await listAuctions(provider, dep)).find((x) => x.nft === nft);
    if (!a) throw new Error(`auction ${nft} not found`);
    return a;
  };

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    [operator, seller, buyer, attacker] = [await actor("200"), await actor("200"), await actor("300"), await actor("200")];
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    builder = new TxBuilder({ network, provider });
  }, 240_000);

  it("launches the fee Settings instance (200 bps to the operator)", async () => {
    const [seed] = await operator.wallet.getUtxos();
    const governor = keyCredential(operator.address);
    const script = feeSettingsScript({ seedUtxo: seed, governor, applyDelayMs: 3_600_000 });
    await run(operator, launchFeeSettingsParts({ script, seedUtxo: seed, governor, fee: { feeBps: 200, feeAddress: operator.address }, networkId: 0 }));
    dep = deploymentFor(script, "devnet", 0);
    const { fee } = await poll(() => readFeeSettings(provider, dep), () => true);
    expect(fee).toEqual({ feeBps: 200, feeAddress: operator.address });
  }, 120_000);

  it("creates two auctions with the fee copied from Settings", async () => {
    const policy: NativeScript = { type: "sig", keyHash: seller.key };
    unit = resolveNativeScriptHash(policy) + stringToHex("TAPE");
    await run(seller, [mint.native({ script: policy, assets: { [stringToHex("TAPE")]: 2000n } })]);

    const settings = await readFeeSettings(provider, dep);
    const start = Date.now() - 5_000;
    const end = start + 150_000;
    base = {
      seller: keyCredential(seller.address),
      tokenPolicy: unit.slice(0, 56),
      tokenName: unit.slice(56),
      lotSize: 100n,
      totalLots: 10n,
      startTime: start,
      endTime: end,
      startPrice: 10_000_000n,
      floorPrice: 2_000_000n,
      buyerVesting: { start, end: end + 20_000, recovery: end + 3_600_000 },
      raiseVesting: { start, end: end + 20_000, recovery: end + 3_600_000 },
      feeBps: settings.fee.feeBps,
      feeAddress: settings.fee.feeAddress,
      deposit: 3_000_000n,
    };
    for (let i = 0; i < 2; i++) {
      const utxos = await seller.wallet.getUtxos();
      const [seed] = utxos;
      const { parts, nft } = createParts({ deployment: dep, seedUtxo: seed, settingsUtxo: settings.utxo, datum: base });
      await run(seller, parts);
      nfts.push(nft);
    }
    const live = await poll(() => listAuctions(provider, dep), (a) => a.length === 2);
    expect(live.map((a) => a.remaining)).toEqual([1000n, 1000n]);
  }, 180_000);

  it("a 2-of-3 native multisig treasury lists its tokens and registers its stake credential; someone buys", async () => {
    trustee = await actor("20");
    const third = await actor("5");
    treasuryScript = { type: "atLeast", required: 2, scripts: [seller, trustee, third].map((m) => ({ type: "sig" as const, keyHash: m.key })) };
    treasuryHash = resolveNativeScriptHash(treasuryScript);
    treasury = serializeAddressObj(scriptAddress(treasuryHash, treasuryHash, true), 0);
    const policy: NativeScript = { type: "sig", keyHash: seller.key };
    treasuryUnit = resolveNativeScriptHash(policy) + stringToHex("DAOT");
    await run(seller, [
      mint.native({ script: policy, assets: { [stringToHex("DAOT")]: 1000n } }),
      output({ address: treasury, value: { lovelace: 20_000_000n, [treasuryUnit]: 1000n } }),
    ]);
    const [seed] = await poll(() => provider.fetchAddressUTxOs(treasury), (u) => u.length > 0);
    const settings = await readFeeSettings(provider, dep);
    const datum = { ...base, seller: { kind: "script" as const, hash: treasuryHash }, tokenPolicy: treasuryUnit.slice(0, 56), tokenName: treasuryUnit.slice(56) };
    const { parts, nft } = createParts({ deployment: dep, seedUtxo: seed, settingsUtxo: settings.utxo, datum, allowScriptSeller: true, seedScript: treasuryScript });
    const [coll] = await trustee.wallet.getUtxos();
    await runTreasury([
      ...parts,
      certificate.stakeRegistration({ stake: serializeRewardAddress(treasuryHash, true, 0), witness: { native: treasuryScript } }),
      collateral({ utxo: coll }),
    ]);
    treasuryNft = nft;
    const a = await poll(() => auction(nft), () => true);
    const r = buyParts({ deployment: dep, auction: a, lots: 1n, buyer: keyCredential(operator.address), now: await chainNow(provider, builder), clock: builder });
    await run(operator, r.parts);
    expect((await poll(() => auction(nft), (x) => x.remaining === 900n)).remaining).toBe(900n);
  }, 180_000);

  it("REFUSES an auction whose fee differs from Settings", async () => {
    const settings = await readFeeSettings(provider, dep);
    const [seed] = await seller.wallet.getUtxos();
    // The seller has no unminted TAPE left, so this tries 0 lots' worth of a fresh token: the fee check fails first.
    const policy: NativeScript = { type: "sig", keyHash: seller.key };
    const extra = resolveNativeScriptHash(policy) + stringToHex("TAPE2");
    const { parts } = createParts({
      deployment: dep,
      seedUtxo: seed,
      settingsUtxo: settings.utxo,
      datum: { ...base, tokenPolicy: extra.slice(0, 56), tokenName: extra.slice(56), totalLots: 1n, feeBps: 100 },
    });
    console.log("fee mismatch:", (await refused(seller, [mint.native({ script: policy, assets: { [stringToHex("TAPE2")]: 100n } }), ...parts])).slice(0, 160));
  }, 60_000);

  it("buys 2 lots at the curve price; the tokens land in a vesting lock for the buyer", async () => {
    const a = await auction(nfts[0]);
    const r = buyParts({ deployment: dep, auction: a, lots: 2n, buyer: keyCredential(buyer.address), now: await chainNow(provider, builder), clock: builder });
    expect(r.price).toBeLessThan(base.startPrice);
    expect(r.price).toBeGreaterThan(base.floorPrice);
    const tx = await run(buyer, r.parts);
    const after = await poll(() => auction(nfts[0]), (x) => x.remaining === 800n);
    expect(after.lovelace).toBe(base.deposit + r.cost);
    const locks = (await provider.fetchUTxOs(tx)).filter((u) => u.output.address === dep.vestingAddress);
    expect(locks).toHaveLength(1);
    expect(quantity(locks, unit)).toBe(200n);
    expect(lockDatumFromCbor(locks[0].output.plutusData!).beneficiary).toEqual(keyCredential(buyer.address));
    expect(quantity(await buyer.wallet.getUtxos(), unit)).toBe(0n);
    lockRef = `${tx}#${locks[0].input.outputIndex}`;
    console.log(`bought 2 lots at ${r.price} lovelace each: ${tx}`);
  }, 120_000);

  it("REFUSES a buy that underpays by one lovelace", async () => {
    const a = await auction(nfts[0]);
    // One clock reading for both: a block landing between two reads lowers the price, and cost − 1 would no longer underpay.
    const now = await chainNow(provider, builder);
    const honest = buyParts({ deployment: dep, auction: a, lots: 1n, buyer: keyCredential(buyer.address), now, clock: builder });
    const r = buyParts({ deployment: dep, auction: a, lots: 1n, buyer: keyCredential(buyer.address), now, clock: builder, overridePayment: honest.cost - 1n });
    console.log("underpay:", (await refused(buyer, r.parts)).slice(0, 160));
  }, 60_000);

  it("REFUSES a buy that sends the tokens to someone else's lock", async () => {
    const a = await auction(nfts[0]);
    const r = buyParts({ deployment: dep, auction: a, lots: 1n, buyer: keyCredential(buyer.address), now: await chainNow(provider, builder), clock: builder, overrideLockBeneficiary: keyCredential(attacker.address) });
    console.log("diverted lock:", (await refused(buyer, r.parts)).slice(0, 160));
  }, 60_000);

  it("REFUSES a buy that takes the tokens liquid instead of locked", async () => {
    const a = await auction(nfts[0]);
    const r = buyParts({ deployment: dep, auction: a, lots: 1n, buyer: keyCredential(buyer.address), now: await chainNow(provider, builder), clock: builder, liquidTo: buyer.address });
    console.log("liquid tokens:", (await refused(buyer, r.parts)).slice(0, 160));
  }, 60_000);

  it("REFUSES double satisfaction: two auctions paid, one lock counted twice", async () => {
    const [a1, a2] = [await auction(nfts[0]), await auction(nfts[1])];
    const now = await chainNow(provider, builder);
    const buyerCred = keyCredential(buyer.address);
    const first = buyParts({ deployment: dep, auction: a1, lots: 2n, buyer: buyerCred, now, clock: builder, tag: "1" });
    const second = buyParts({ deployment: dep, auction: a2, lots: 2n, buyer: buyerCred, now, clock: builder, tag: "2", shareLockWith: "1" });
    console.log("double satisfaction:", (await refused(buyer, [...first.parts, ...second.parts])).slice(0, 160));
  }, 60_000);

  it("REFUSES a buy that also claims the buyer's earlier, identical lock", async () => {
    // The earlier 2-lot lock has the same datum as the new one, so the library's claim would take the new lock
    // as its continuation and free the earlier lock's tokens. Taper refuses any vesting input in a Buy.
    const a = await auction(nfts[0]);
    const now = await chainNow(provider, builder);
    const r = buyParts({ deployment: dep, auction: a, lots: 2n, buyer: keyCredential(buyer.address), now, clock: builder });
    const [txHash, ix] = lockRef.split("#");
    const [earlier] = await provider.fetchUTxOs(txHash, Number(ix));
    const claim = claimParts({ vestingUtxo: earlier, datum: lockDatumFromCbor(earlier.output.plutusData!), validFrom: now, minUtxoLovelace: MIN_LOCK_LOVELACE });
    // Keep the claim's spend and signer; drop its own continuation and validity.
    console.log("claim inside a buy:", (await refused(buyer, [...r.parts, claim[0], claim[2]] as PartEntry[])).slice(0, 160));
  }, 60_000);

  it("REFUSES settling early while supply is left", async () => {
    const a = await auction(nfts[0]);
    const r = settleParts({ deployment: dep, auction: a, now: await chainNow(provider, builder), clock: builder, sellerAddress: seller.address });
    console.log("early settle:", (await refused(attacker, r.parts)).slice(0, 160));
  }, 60_000);

  it("after the end: REFUSES a settle that pays the raise to the settler", async () => {
    await wait(Math.max(0, base.endTime + 6_000 - Date.now()));
    const a = await auction(nfts[0]);
    const r = settleParts({ deployment: dep, auction: a, now: await chainNow(provider, builder), clock: builder, sellerAddress: seller.address, overrideRaiseAddress: attacker.address });
    console.log("diverted raise:", (await refused(attacker, r.parts)).slice(0, 160));
  }, 240_000);

  it("anyone settles the treasury's auction: its raise vests to the treasury's script, its unsold tokens go back", async () => {
    const a = await auction(treasuryNft);
    const r = settleParts({ deployment: dep, auction: a, now: await chainNow(provider, builder), clock: builder, sellerAddress: credentialAddress({ kind: "script", hash: treasuryHash }) });
    const outs = await provider.fetchUTxOs(await run(buyer, r.parts));
    const raiseLock = outs.find((u) => u.output.address === dep.vestingAddress)!;
    expect(lockDatumFromCbor(raiseLock.output.plutusData!).beneficiary).toEqual({ kind: "script", hash: treasuryHash });
    expect(quantity(outs.filter((u) => u.output.address === credentialAddress({ kind: "script", hash: treasuryHash })), treasuryUnit)).toBe(900n);
  }, 120_000);

  it("anyone settles: raise vests to the seller, fee to the operator, unsold tokens back", async () => {
    const a = await auction(nfts[0]);
    const operatorBefore = lovelace(await provider.fetchAddressUTxOs(operator.address));
    const r = settleParts({ deployment: dep, auction: a, now: await chainNow(provider, builder), clock: builder, sellerAddress: seller.address });
    const tx = await run(attacker, r.parts);
    const outs = await provider.fetchUTxOs(tx);
    const raiseLock = outs.find((u) => u.output.address === dep.vestingAddress)!;
    const d = lockDatumFromCbor(raiseLock.output.plutusData!);
    expect(d.beneficiary).toEqual(keyCredential(seller.address));
    expect(d.vesting).toEqual([{ policyId: "", assetName: "", total: r.raise }]);
    expect(r.fee + r.raise).toBe(a.lovelace - base.deposit);
    expect(lovelace(await poll(() => provider.fetchAddressUTxOs(operator.address), (u) => lovelace(u) > operatorBefore)) - operatorBefore).toBeGreaterThanOrEqual(r.fee);
    expect(quantity(outs.filter((u) => u.output.address === seller.address), unit)).toBe(800n);
    console.log(`settled by a third party: raise ${r.raise}, fee ${r.fee}: ${tx}`);

    // The unsold second auction settles with no raise and no fee: everything goes back.
    const empty = await auction(nfts[1]);
    const r2 = settleParts({ deployment: dep, auction: empty, now: await chainNow(provider, builder), clock: builder, sellerAddress: seller.address });
    expect([r2.raise, r2.fee]).toEqual([0n, 0n]);
    await run(seller, r2.parts);
    expect(await poll(() => listAuctions(provider, dep), (x) => x.length === 0)).toEqual([]);
  }, 120_000);

  it("buyer and seller claim their vested locks with the library's claimParts", async () => {
    await wait(Math.max(0, base.buyerVesting.end + 3_000 - Date.now()));
    const [txHash, ix] = lockRef.split("#");
    const [lock] = await provider.fetchUTxOs(txHash, Number(ix));
    const validFrom = await chainNow(provider, builder);
    await run(buyer, claimParts({ vestingUtxo: lock, datum: lockDatumFromCbor(lock.output.plutusData!), validFrom, minUtxoLovelace: MIN_LOCK_LOVELACE }));
    expect(await poll(() => buyer.wallet.getUtxos().then((u) => quantity(u, unit)), (q) => q === 200n)).toBe(200n);

    const sellerLock = (await provider.fetchAddressUTxOs(dep.vestingAddress)).find(
      (u) => u.output.plutusData && lockDatumFromCbor(u.output.plutusData).beneficiary.hash === seller.key,
    )!;
    await run(seller, claimParts({ vestingUtxo: sellerLock, datum: lockDatumFromCbor(sellerLock.output.plutusData!), validFrom: await chainNow(provider, builder), minUtxoLovelace: MIN_LOCK_LOVELACE }));
    const ours = (await poll(() => provider.fetchAddressUTxOs(dep.vestingAddress), () => true)).filter((u) => {
      const b = u.output.plutusData ? lockDatumFromCbor(u.output.plutusData).beneficiary.hash : "";
      return b === seller.key || b === buyer.key;
    });
    expect(ours).toEqual([]);
  }, 120_000);

  it("the treasury claims its raise by a withdraw-0 of its native script and sweeps the return, two of three signing", async () => {
    await wait(Math.max(0, base.raiseVesting.end + 3_000 - Date.now()));
    const raiseLock = (await provider.fetchAddressUTxOs(dep.vestingAddress)).find(
      (u) => u.output.plutusData && lockDatumFromCbor(u.output.plutusData).beneficiary.hash === treasuryHash,
    )!;
    const raise = lovelace([raiseLock]);
    const [ret] = await provider.fetchAddressUTxOs(credentialAddress({ kind: "script", hash: treasuryHash }));
    const claim = claimParts({ vestingUtxo: raiseLock, datum: lockDatumFromCbor(raiseLock.output.plutusData!), validFrom: await chainNow(provider, builder), authorizer: { manual: true }, minUtxoLovelace: MIN_LOCK_LOVELACE });
    const [coll] = await trustee.wallet.getUtxos();
    const before = lovelace(await provider.fetchAddressUTxOs(treasury));
    await runTreasury([...claim, withdrawal.native({ amount: 0n, script: treasuryScript }), spend.native({ utxo: ret, script: treasuryScript }), collateral({ utxo: coll })]);
    const after = await poll(() => provider.fetchAddressUTxOs(treasury), (u) => quantity(u, treasuryUnit) === 900n);
    expect(lovelace(after) - before).toBeGreaterThan(raise);
    const left = (await provider.fetchAddressUTxOs(dep.vestingAddress)).filter((u) => u.output.plutusData && lockDatumFromCbor(u.output.plutusData).beneficiary.hash === treasuryHash);
    expect(left).toEqual([]);
  }, 120_000);
});
