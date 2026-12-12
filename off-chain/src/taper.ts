import {
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  mint,
  output,
  pubKeyAddress,
  referenceInput,
  scriptAddress,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  spend,
  validity,
  type Data,
  type NativeScript,
  type PartEntry,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";
import {
  addressToData,
  credentialToData,
  launchParts,
  nftNameFromRef,
  outputRefToData,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
  type Credential,
  type VestingDatum,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

// Framework-agnostic Taper bindings (no Node-only imports), safe for a browser
// frontend. Encodings mirror on-chain/lib/taper/types.ak field for field.

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export const LANGUAGE_VERSION = "V3" as const;
export const MAX_FEE_BPS = 500;

export type Schedule = { start: number; end: number; recovery: number };

export type FeeConfig = { feeBps: number; feeAddress: string };

export type AuctionDatum = {
  seller: Credential;
  tokenPolicy: string;
  tokenName: string;
  lotSize: bigint;
  totalLots: bigint;
  startTime: number;
  endTime: number;
  startPrice: bigint;
  floorPrice: bigint;
  buyerVesting: Schedule;
  raiseVesting: Schedule;
  feeBps: number;
  feeAddress: string;
  deposit: bigint;
};

/** Everything a client needs to talk to one Taper deployment. */
export type Deployment = {
  network: string;
  networkId: 0 | 1;
  vestingHash: string;
  settingsPolicy: string;
  settingsName: string;
  settingsAddress: string;
  taperHash: string;
  taperAddress: string;
  vestingAddress: string;
};

// ------------------------------------------------------------- scripts

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

function taperCompiledCode(blueprint: Blueprint | null = bundledBlueprint): string {
  const v = blueprint?.validators.find((x) => x.title === "taper.taper.spend");
  if (!v) throw new Error("No taper validator in the bundled blueprint: run the on-chain `just build`.");
  return v.compiledCode;
}

export function vestingHash(): string {
  return resolveScriptHash(vestingScript().code, LANGUAGE_VERSION);
}

/** The Taper validator with its three parameters applied (spec §4). */
export function taperScript(p: { vestingHash: string; settingsPolicy: string; settingsName: string }): PlutusScript {
  const code = applyParamsToScript(taperCompiledCode(), [p.vestingHash, p.settingsPolicy, p.settingsName], "Mesh");
  return { code, version: LANGUAGE_VERSION };
}

export function deploymentScript(d: Deployment): PlutusScript {
  return taperScript(d);
}

export function taperAddress(script: PlutusScript, networkId = 0): string {
  return serializePlutusScript(script, undefined, networkId).address;
}

/** Fee Settings script for a given seed and governor key (library `settings`). */
export function feeSettingsScript(p: { seedUtxo: UTxO; governor: Credential; applyDelayMs: number }): PlutusScript {
  return settingsScript({
    seedUtxo: p.seedUtxo.input,
    proposeAuth: p.governor,
    applyAuth: p.governor,
    applyDelay: p.applyDelayMs,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
}

export function deploymentFor(settings: PlutusScript, network: string, networkId: 0 | 1): Deployment {
  const params = {
    vestingHash: vestingHash(),
    settingsPolicy: resolveScriptHash(settings.code, settings.version),
    settingsName: SETTINGS_TOKEN_NAME,
  };
  const script = taperScript(params);
  return {
    network,
    networkId,
    ...params,
    settingsAddress: settingsScriptAddress(settings, networkId),
    taperHash: resolveScriptHash(script.code, script.version),
    taperAddress: taperAddress(script, networkId),
    vestingAddress: vestingScriptAddress(networkId),
  };
}

// ------------------------------------------------------------- encoding

export function keyCredential(bech32: string): Credential {
  const { pubKeyHash, scriptHash } = deserializeAddress(bech32);
  return pubKeyHash ? { kind: "key", hash: pubKeyHash } : { kind: "script", hash: scriptHash };
}

/** The address of a bare credential (no stake part). */
export function credentialAddress(c: Credential, networkId = 0): string {
  return serializeAddressObj(c.kind === "key" ? pubKeyAddress(c.hash) : scriptAddress(c.hash), networkId);
}

const scheduleToData = (s: Schedule): Data => mConStr0([s.start, s.end, s.recovery]);

export function feeConfigToData(c: FeeConfig): Data {
  return mConStr0([c.feeBps, addressToData(c.feeAddress)]);
}

export function auctionDatumToData(d: AuctionDatum): Data {
  return mConStr0([
    credentialToData(d.seller),
    d.tokenPolicy,
    d.tokenName,
    d.lotSize,
    d.totalLots,
    d.startTime,
    d.endTime,
    d.startPrice,
    d.floorPrice,
    scheduleToData(d.buyerVesting),
    scheduleToData(d.raiseVesting),
    d.feeBps,
    addressToData(d.feeAddress),
    d.deposit,
  ]);
}

type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string; list?: J[] };
const int = (j: J) => BigInt(j.int as number | bigint);
const credFrom = (j: J): Credential => ({ kind: Number(j.constructor) === 0 ? "key" : "script", hash: j.fields![0].bytes! });
const scheduleFrom = (j: J): Schedule => ({
  start: Number(int(j.fields![0])),
  end: Number(int(j.fields![1])),
  recovery: Number(int(j.fields![2])),
});

/** Plutus-JSON Address → bech32. Supports no stake or an inline stake credential. */
function addressFrom(j: J, networkId: number): string {
  return serializeAddressObj(j as never, networkId);
}

/** Decode an auction UTxO's inline datum (CBOR hex). */
export function auctionDatumFromCbor(cbor: string, networkId = 0): AuctionDatum {
  const f = deserializeDatum<J>(cbor).fields!;
  return {
    seller: credFrom(f[0]),
    tokenPolicy: f[1].bytes!,
    tokenName: f[2].bytes!,
    lotSize: int(f[3]),
    totalLots: int(f[4]),
    startTime: Number(int(f[5])),
    endTime: Number(int(f[6])),
    startPrice: int(f[7]),
    floorPrice: int(f[8]),
    buyerVesting: scheduleFrom(f[9]),
    raiseVesting: scheduleFrom(f[10]),
    feeBps: Number(int(f[11])),
    feeAddress: addressFrom(f[12], networkId),
    deposit: int(f[13]),
  };
}

/** The fee in force: `current` of the Settings datum, a FeeConfig. */
export function feeConfigFromSettingsCbor(cbor: string, networkId = 0): FeeConfig {
  const current = deserializeDatum<J>(cbor).fields![0];
  return { feeBps: Number(int(current.fields![0])), feeAddress: addressFrom(current.fields![1], networkId) };
}

const createRedeemer = (seed: UTxO, outIx: number): Data => mConStr0([outputRefToData(seed.input), outIx]);
const burnRedeemer = (): Data => mConStr1([]);
const buyRedeemer = (lots: bigint, buyer: Credential, outIx: number, lockIx: number): Data =>
  mConStr0([lots, credentialToData(buyer), outIx, lockIx]);
const settleRedeemer = (raiseIx: number, feeIx: number, returnIx: number): Data =>
  mConStr1([raiseIx, feeIx, returnIx]);

// ------------------------------------------------------------- auction terms

const MINUTE = 60_000;
const RECOVERY_GRACE = 365 * 24 * 60 * MINUTE;
export const DEFAULT_DEPOSIT = 3_000_000n;

/**
 * The raise lock names the seller as beneficiary and locker, and ContractsLibrary vesting lets a script claim or
 * recover a lock only through a withdrawal keyed by that script. The library's smart-wallet validator has no
 * withdraw handler, so a raise locked for it could never leave the lock; its delegate withdraw-0 scripts have no
 * spend handler, so a return output paid to one could never be spent. The validator accepts any seller credential, so
 * Taper's builders refuse a script seller unless the caller has checked the script and passes `allowScriptSeller`.
 */
export function checkSeller(seller: Credential, allowScriptSeller = false): void {
  if (seller.kind === "script" && !allowScriptSeller)
    throw new Error(
      "The seller is a script. The raise lock can be claimed by a script only through a withdrawal, and ContractsLibrary's " +
        "smart-wallet validator cannot be invoked by one, so its raise would be stranded. Sell from a key, or pass allowScriptSeller for a script you have checked.",
    );
}

/**
 * Terms for an auction starting `now`: the price falls linearly over `minutes`,
 * and both vesting streams start when the auction ends. The seller can only
 * cancel a lock (recover what is unclaimed) a year after it fully vests.
 */
export function newAuctionDatum(p: {
  seller: Credential;
  unit: string;
  lotSize: bigint;
  lots: bigint;
  startAda: number;
  floorAda: number;
  minutes: number;
  buyerVestMinutes: number;
  raiseVestMinutes: number;
  fee: FeeConfig;
  now: number;
  allowScriptSeller?: boolean;
}): AuctionDatum {
  checkSeller(p.seller, p.allowScriptSeller);
  const end = p.now + p.minutes * MINUTE;
  const vest = (m: number): Schedule => ({ start: end, end: end + m * MINUTE, recovery: end + m * MINUTE + RECOVERY_GRACE });
  return {
    seller: p.seller,
    tokenPolicy: p.unit.slice(0, 56),
    tokenName: p.unit.slice(56),
    lotSize: p.lotSize,
    totalLots: p.lots,
    startTime: p.now,
    endTime: end,
    startPrice: BigInt(Math.round(p.startAda * 1e6)),
    floorPrice: BigInt(Math.round(p.floorAda * 1e6)),
    buyerVesting: vest(p.buyerVestMinutes),
    raiseVesting: vest(p.raiseVestMinutes),
    feeBps: p.fee.feeBps,
    feeAddress: p.fee.feeAddress,
    deposit: DEFAULT_DEPOSIT,
  };
}

// ------------------------------------------------------------- price & settlement maths

/** Lovelace per lot at `t` (POSIX ms); mirrors `price_at` in on-chain/lib/taper/rules.ak. */
export function priceAt(d: AuctionDatum, t: number): bigint {
  if (t <= d.startTime) return d.startPrice;
  if (t >= d.endTime) return d.floorPrice;
  const drop = ((d.startPrice - d.floorPrice) * BigInt(t - d.startTime)) / BigInt(d.endTime - d.startTime);
  return d.startPrice - drop;
}

export function settlement(d: AuctionDatum, lovelaceInAuction: bigint) {
  const proceeds = lovelaceInAuction - d.deposit;
  const fee = (proceeds * BigInt(d.feeBps)) / 10000n;
  return { proceeds, fee, raise: proceeds - fee };
}

// ------------------------------------------------------------- reading the chain

type Fetcher = { fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> };

/** The Settings UTxO and the fee it sets. */
export async function readFeeSettings(f: Fetcher, d: Deployment): Promise<{ utxo: UTxO; fee: FeeConfig }> {
  const [utxo] = await f.fetchAddressUTxOs(d.settingsAddress, d.settingsPolicy + d.settingsName);
  if (!utxo?.output.plutusData) throw new Error("Fee settings UTxO not found");
  return { utxo, fee: feeConfigFromSettingsCbor(utxo.output.plutusData, d.networkId) };
}

export async function listAuctions(f: Fetcher, d: Deployment): Promise<Auction[]> {
  return (await f.fetchAddressUTxOs(d.taperAddress)).map((u) => readAuction(u, d)).filter((a): a is Auction => a !== null);
}

const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
const quantityOf = (u: UTxO, unit: string) => BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

export type Auction = {
  utxo: UTxO;
  datum: AuctionDatum;
  nft: string;
  remaining: bigint;
  lovelace: bigint;
};

/** Read an auction UTxO. Returns null for anything without exactly one Taper NFT. */
export function readAuction(utxo: UTxO, d: Deployment): Auction | null {
  const nfts = utxo.output.amount.filter((a) => a.unit.startsWith(d.taperHash) && a.unit.length > 56);
  if (nfts.length !== 1 || nfts[0].quantity !== "1" || !utxo.output.plutusData) return null;
  const datum = auctionDatumFromCbor(utxo.output.plutusData, d.networkId);
  return {
    utxo,
    datum,
    nft: nfts[0].unit.slice(56),
    remaining: quantityOf(utxo, datum.tokenPolicy + datum.tokenName),
    lovelace: lovelaceOf(utxo),
  };
}

// ------------------------------------------------------------- slot-exact validity

/** What the builders need to turn POSIX ms into the slots the ledger uses. */
export type Clock = { slotAt(time: number): number; timeAt(slot: number): number };

/**
 * The time to start a transaction's validity from: the latest block's slot.
 * The ledger refuses a start after its tip, and on preprod the tip trails the
 * wall clock by up to a minute, so a start taken from the clock can be refused.
 */
export async function chainNow(f: { fetchLatestBlock?(): Promise<{ slot: string }> }, clock: Clock): Promise<number> {
  if (!f.fetchLatestBlock) throw new Error("This provider can't report the chain tip");
  return clock.timeAt(Number((await f.fetchLatestBlock()).slot));
}

// ------------------------------------------------------------- transaction parts

/** Every lock Taper creates holds at least this; a partial claim keeps it in the remainder (same datum and assets, so it always covers min-UTxO). */
export const MIN_LOCK_LOVELACE = 2_000_000n;
const MIN_PAY_LOVELACE = 1_000_000n;

/** Launch the fee Settings instance (library `launchParts`) with a FeeConfig value. */
export function launchFeeSettingsParts(p: {
  script: PlutusScript;
  seedUtxo: UTxO;
  governor: Credential;
  fee: FeeConfig;
  networkId: 0 | 1;
}): PartEntry[] {
  if (p.fee.feeBps < 0 || p.fee.feeBps > MAX_FEE_BPS) throw new Error(`fee must be 0..${MAX_FEE_BPS} bps`);
  return launchParts({
    script: p.script,
    seedUtxo: p.seedUtxo,
    datum: { current: feeConfigToData(p.fee), next: null, nextApply: null },
    applyAuth: p.governor,
    networkId: p.networkId,
  });
}

/** §6.1 Create. `settingsUtxo` is the fee Settings UTxO; the fee is copied from it. */
export function createParts(p: {
  deployment: Deployment;
  seedUtxo: UTxO;
  settingsUtxo: UTxO;
  datum: AuctionDatum;
  allowScriptSeller?: boolean;
  /** The native script locking the seed, for a seller (a multisig treasury, say) that holds its tokens at one. */
  seedScript?: NativeScript;
}): { parts: PartEntry[]; nft: string } {
  const { deployment: dep, datum: d } = p;
  checkSeller(d.seller, p.allowScriptSeller);
  const script = deploymentScript(dep);
  const nft = nftNameFromRef(p.seedUtxo.input);
  const supply = d.lotSize * d.totalLots;
  return {
    nft,
    parts: [
      p.seedScript ? spend.native({ utxo: p.seedUtxo, script: p.seedScript }) : spend.pubKey({ utxo: p.seedUtxo }),
      referenceInput({ utxo: p.settingsUtxo }),
      mint.plutus({
        script,
        redeemer: { data: (tx) => createRedeemer(p.seedUtxo, tx.output("auction")) },
        assets: { [nft]: 1n },
      }),
      output({
        label: "auction",
        address: dep.taperAddress,
        value: { lovelace: d.deposit, [dep.taperHash + nft]: 1n, [d.tokenPolicy + d.tokenName]: supply },
        datum: { type: "inline", data: auctionDatumToData(d) },
      }),
    ],
  };
}

/**
 * §6.2 Buy `lots` at the price of the validity range's lower bound. The bound
 * is set to the start of the slot containing `now`, so the price charged is
 * exactly the one the validator computes.
 */
export function buyParts(p: {
  deployment: Deployment;
  auction: Auction;
  lots: bigint;
  buyer: Credential;
  now: number;
  clock: Clock;
  ttlMs?: number;
  /** Suffix for this buy's output labels, to put two buys' parts side by side. */
  tag?: string;
  // Attack hooks, used by the integration tests to show the validator refusing.
  /** Pay this much instead of the curve price. */
  overridePayment?: bigint;
  /** Lock the tokens for this beneficiary instead of `buyer`. */
  overrideLockBeneficiary?: Credential;
  /** Send the tokens, unlocked, to this address. */
  liquidTo?: string;
  /** Emit no lock or validity; point the redeemer at the lock of the buy tagged so. */
  shareLockWith?: string;
}): { parts: PartEntry[]; price: bigint; cost: bigint } {
  const { auction: a, deployment: dep } = p;
  const d = a.datum;
  const tag = p.tag ?? "";
  const fromSlot = p.clock.slotAt(p.now);
  const from = p.clock.timeAt(fromSlot);
  // 10 minutes: on preprod a submitted transaction once took ~100 s to reach a block, and a 2-minute window
  // (counted from the latest block, already some seconds old) let a buy expire on the way. A late buy pays the
  // price as of `from`, slightly more, never less.
  const untilSlot = p.clock.slotAt(Math.min(from + (p.ttlMs ?? 600_000), d.endTime));
  const price = priceAt(d, from);
  const cost = p.overridePayment ?? price * p.lots;
  const sold = p.lots * d.lotSize;
  const unit = d.tokenPolicy + d.tokenName;

  const cont: Record<string, bigint> = {};
  for (const x of a.utxo.output.amount) cont[x.unit] = BigInt(x.quantity);
  cont.lovelace += cost;
  cont[unit] -= sold;
  if (cont[unit] === 0n) delete cont[unit];

  const lock: VestingDatum = {
    beneficiary: p.overrideLockBeneficiary ?? p.buyer,
    locker: p.overrideLockBeneficiary ?? p.buyer,
    vesting: [{ policyId: d.tokenPolicy, assetName: d.tokenName, total: sold }],
    startTime: d.buyerVesting.start,
    endTime: d.buyerVesting.end,
    recoveryTime: d.buyerVesting.recovery,
  };

  return {
    price,
    cost,
    parts: [
      spend.plutus({
        utxo: a.utxo,
        script: deploymentScript(dep),
        redeemer: {
          data: (tx) => buyRedeemer(p.lots, p.buyer, tx.output(`auction${tag}`), tx.output(`lock${p.shareLockWith ?? tag}`)),
        },
      }),
      output({
        label: `auction${tag}`,
        address: a.utxo.output.address,
        value: cont,
        datum: { type: "inline", data: auctionDatumToData(d) },
      }),
      p.shareLockWith === undefined &&
        output(
          p.liquidTo
            ? { label: `lock${tag}`, address: p.liquidTo, value: { lovelace: MIN_LOCK_LOVELACE, [unit]: sold } }
            : {
                label: `lock${tag}`,
                address: dep.vestingAddress,
                value: { lovelace: MIN_LOCK_LOVELACE, [unit]: sold },
                datum: { type: "inline", data: vestingDatumToData(lock) },
              },
        ),
      p.shareLockWith === undefined && validity({ invalidBefore: fromSlot, invalidHereafter: untilSlot }),
    ],
  };
}

/**
 * §6.3 Settle. Anyone may call it once the auction is sold out or over. The
 * raise goes to a library vesting lock for the seller; the fee to the
 * snapshotted fee address; unsold tokens and the deposit back to the seller.
 */
export function settleParts(p: {
  deployment: Deployment;
  auction: Auction;
  now: number;
  clock: Clock;
  /** Where the seller's return goes; must have the seller's payment credential. */
  sellerAddress: string;
  /** Test hook: send the raise to this address instead of the vesting lock. */
  overrideRaiseAddress?: string;
}): { parts: PartEntry[]; fee: bigint; raise: bigint } {
  const { auction: a, deployment: dep } = p;
  const d = a.datum;
  const { fee, raise } = settlement(d, a.lovelace);
  const unit = d.tokenPolicy + d.tokenName;
  const raiseLock: VestingDatum = {
    beneficiary: d.seller,
    locker: d.seller,
    vesting: [{ policyId: "", assetName: "", total: raise }],
    startTime: d.raiseVesting.start,
    endTime: d.raiseVesting.end,
    recoveryTime: d.raiseVesting.recovery,
  };
  const ret: Record<string, bigint> = { lovelace: d.deposit };
  if (a.remaining > 0n) ret[unit] = a.remaining;
  const max = (x: bigint, y: bigint) => (x > y ? x : y);
  const script = deploymentScript(dep);

  return {
    fee,
    raise,
    parts: [
      spend.plutus({
        utxo: a.utxo,
        script,
        redeemer: {
          data: (tx) =>
            settleRedeemer(
              raise > 0n ? tx.output("raise") : 0,
              fee > 0n ? tx.output("fee") : 0,
              tx.output("return"),
            ),
        },
      }),
      mint.plutus({ script, redeemer: { data: burnRedeemer() }, assets: { [a.nft]: -1n } }),
      raise > 0n &&
        (p.overrideRaiseAddress
          ? output({ label: "raise", address: p.overrideRaiseAddress, value: { lovelace: max(raise, MIN_LOCK_LOVELACE) } })
          : output({
              label: "raise",
              address: dep.vestingAddress,
              value: { lovelace: max(raise, MIN_LOCK_LOVELACE) },
              datum: { type: "inline", data: vestingDatumToData(raiseLock) },
            })),
      fee > 0n && output({ label: "fee", address: d.feeAddress, value: { lovelace: max(fee, MIN_PAY_LOVELACE) } }),
      output({ label: "return", address: p.sellerAddress, value: ret }),
      validity({ invalidBefore: p.clock.slotAt(p.now) }),
    ],
  };
}

/** Vesting terms of a buyer lock or the seller's raise lock, for library `claimParts`. */
export function lockDatumFromCbor(cbor: string): VestingDatum {
  const f = deserializeDatum<J>(cbor).fields!;
  return {
    beneficiary: credFrom(f[0]),
    locker: credFrom(f[1]),
    vesting: f[2].list!.map((v) => ({
      policyId: v.fields![0].bytes!,
      assetName: v.fields![1].bytes!,
      total: int(v.fields![2]),
    })),
    startTime: Number(int(f[3])),
    endTime: Number(int(f[4])),
    recoveryTime: Number(int(f[5])),
  };
}
