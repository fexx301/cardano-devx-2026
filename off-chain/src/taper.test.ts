import { serializeData } from "@meshsdk/core";
import { claimParts, settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";
import {
  auctionDatumFromCbor,
  auctionDatumToData,
  checkSeller,
  credentialAddress,
  feeConfigFromSettingsCbor,
  feeConfigToData,
  MIN_LOCK_LOVELACE,
  priceAt,
  settlement,
  type AuctionDatum,
} from "./taper.js";

const FEE_ADDRESS =
  "addr_test1qr7a44mcw6aclpcunhq2p9d3hs6xqn8lhgz0n3vhc0x62398e54wch6s5g2knwe3lp0flwc63wz2yrr0ukm8wnzv2gxs0k06wm";

// Same terms as datum() in on-chain/lib/taper/rules.test.ak.
const d: AuctionDatum = {
  seller: { kind: "key", hash: "11".repeat(28) },
  tokenPolicy: "cafe".repeat(14),
  tokenName: "5441504552",
  lotSize: 100n,
  totalLots: 10n,
  startTime: 1000,
  endTime: 11000,
  startPrice: 10_000_000n,
  floorPrice: 1_000_000n,
  buyerVesting: { start: 20000, end: 30000, recovery: 40000 },
  raiseVesting: { start: 20000, end: 50000, recovery: 60000 },
  feeBps: 200,
  feeAddress: FEE_ADDRESS,
  deposit: 2_000_000n,
};

describe("price curve (mirrors price_at on-chain)", () => {
  it("matches the on-chain test values", () => {
    expect(priceAt(d, 0)).toBe(10_000_000n);
    expect(priceAt(d, 1000)).toBe(10_000_000n);
    expect(priceAt(d, 4333)).toBe(7_000_300n);
    expect(priceAt(d, 6000)).toBe(5_500_000n);
    expect(priceAt(d, 11000)).toBe(1_000_000n);
    expect(priceAt(d, 99999)).toBe(1_000_000n);
  });

  it("never rises and stays between floor and start", () => {
    let last = priceAt(d, -5000);
    for (let t = -5000; t <= 20000; t += 7) {
      const p = priceAt(d, t);
      expect(p <= last && p >= d.floorPrice && p <= d.startPrice).toBe(true);
      last = p;
    }
  });
});

describe("settlement split", () => {
  it("rounds the fee down, so the seller keeps the remainder", () => {
    // 11 ADA sold at 200 bps: fee 0.22 ADA, raise 10.78 ADA.
    expect(settlement(d, 13_000_000n)).toEqual({ proceeds: 11_000_000n, fee: 220_000n, raise: 10_780_000n });
    expect(settlement(d, 2_000_049n)).toEqual({ proceeds: 49n, fee: 0n, raise: 49n });
  });
});

describe("datum encoding", () => {
  it("round-trips an auction datum through CBOR", () => {
    expect(auctionDatumFromCbor(serializeData(auctionDatumToData(d), "Mesh"), 0)).toEqual(d);
  });

  it("reads the fee from a library Settings datum", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: feeConfigToData({ feeBps: 200, feeAddress: FEE_ADDRESS }), next: null, nextApply: null }),
      "Mesh",
    );
    expect(feeConfigFromSettingsCbor(cbor, 0)).toEqual({ feeBps: 200, feeAddress: FEE_ADDRESS });
  });

  it("derives a bare key address", () => {
    expect(credentialAddress({ kind: "key", hash: "00".repeat(28) }, 0)).toBe(
      "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
    );
  });
});

describe("claiming part of a lock", () => {
  // The library defaults the remainder to 1.5 ada, below min-UTxO for a lock with tokens and an inline datum
  // (preprod refused 1,500,000 < 1,689,520). Taper passes the 2 ada every lock it creates already holds.
  it("keeps MIN_LOCK_LOVELACE in the remainder lock", () => {
    const unit = d.tokenPolicy + d.tokenName;
    const lock = { input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: "addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq", amount: [{ unit: "lovelace", quantity: "2000000" }, { unit, quantity: "1000" }] } };
    const datum = { beneficiary: d.seller, locker: d.seller, vesting: [{ policyId: d.tokenPolicy, assetName: d.tokenName, total: 1000n }], startTime: 0, endTime: 1000, recoveryTime: 2000 };
    const parts = claimParts({ vestingUtxo: lock, datum, validFrom: 500, minUtxoLovelace: MIN_LOCK_LOVELACE } as Parameters<typeof claimParts>[0]);
    const out = parts.find((p) => p && typeof p === "object" && "kind" in p && p.kind === "output") as { output: { amount: { coin: bigint; multiasset: Record<string, Record<string, bigint>> } } };
    expect(BigInt(out.output.amount.coin)).toBe(MIN_LOCK_LOVELACE);
    expect(BigInt(out.output.amount.multiasset[d.tokenPolicy][d.tokenName])).toBe(500n);
  });
});

describe("seller credential", () => {
  // A library smart wallet could never claim its raise lock: a script claims through a withdrawal, and its validator has no withdraw handler.
  it("refuses a script seller unless the caller opts in", () => {
    const script = { kind: "script" as const, hash: "ab".repeat(28) };
    expect(() => checkSeller(script)).toThrow(/smart-wallet validator/);
    expect(() => checkSeller(script, true)).not.toThrow();
    expect(() => checkSeller(d.seller)).not.toThrow();
  });
});
