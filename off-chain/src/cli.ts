import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deserializeAddress, mint, resolveNativeScriptHash, stringToHex, type NativeScript, type PartEntry, type UTxO } from "@meshsdk/core";
import { claimParts } from "@contracts-library/meshjs";

import {
  buyParts,
  chainNow,
  createParts,
  credentialAddress,
  deploymentFor,
  feeSettingsScript,
  hasBundledBlueprint,
  keyCredential,
  launchFeeSettingsParts,
  listAuctions,
  lockDatumFromCbor,
  MIN_LOCK_LOVELACE,
  newAuctionDatum,
  priceAt,
  readFeeSettings,
  settleParts,
  type Auction,
  type Deployment,
} from "./taper.js";
import { createContextFromEnv, deploymentPath, loadDeployment, loadEnv } from "./node.js";

// Taper command line. Each command builds, signs and submits one transaction
// with the wallet in MNEMONIC, on the network set in ../.env.
//
//   npm start                                  status
//   npx tsx src/cli.ts deploy <feeBps> [feeAddress] [applyDelayMinutes]
//   npx tsx src/cli.ts mint-token <name> <amount>
//   npx tsx src/cli.ts create <unit> <lotSize> <lots> <startAda> <floorAda> <minutes> [buyerVestMin] [raiseVestMin]
//   npx tsx src/cli.ts auctions
//   npx tsx src/cli.ts buy <auctionNft> <lots>
//   npx tsx src/cli.ts settle <auctionNft>
//   npx tsx src/cli.ts locks
//   npx tsx src/cli.ts claim <txHash#index>

const MIN = 60_000;
const ada = (l: bigint) => `${(Number(l) / 1e6).toLocaleString("en", { maximumFractionDigits: 6 })} ADA`;

type Ctx = Awaited<ReturnType<typeof context>>;

async function context() {
  if (!hasBundledBlueprint()) throw new Error("No blueprint bundled. Run `just build` first.");
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")} (see .env.example)`);
  const ctx = await createContextFromEnv(env.env);
  // A local devnet restarts with a new genesis, so its record never mixes with a public network's.
  const net = env.env.provider.kind === "yaci" ? "devnet" : env.env.network;
  return { env: env.env, net, ...ctx, me: await ctx.wallet.getChangeAddress() };
}

async function submit(ctx: Ctx, parts: PartEntry[]): Promise<string> {
  const built = await ctx.builder.build(parts, { payer: ctx.wallet });
  await built.sign();
  await built.submit();
  return built.txHash;
}

function deployment(ctx: Ctx): Deployment {
  if (!existsSync(deploymentPath(ctx.net))) throw new Error(`No deployment for ${ctx.net}: run \`deploy\` first.`);
  return loadDeployment(ctx.net);
}

async function findAuction(ctx: Ctx, dep: Deployment, nft: string): Promise<Auction> {
  const a = (await listAuctions(ctx.provider, dep)).find((x) => x.nft === nft);
  if (!a) throw new Error(`No live auction with NFT ${nft}`);
  return a;
}

function describe(a: Auction, now: number): string {
  const d = a.datum;
  const state = now < d.startTime ? "not started" : now >= d.endTime || a.remaining === 0n ? "over: settle it" : "live";
  return [
    `auction ${a.nft}  [${state}]`,
    `  token   ${d.tokenPolicy}.${d.tokenName}, lots of ${d.lotSize}, ${a.remaining / d.lotSize} of ${d.totalLots} left`,
    `  price   ${ada(priceAt(d, now))} per lot now (${ada(d.startPrice)} falling to ${ada(d.floorPrice)})`,
    `  window  ${new Date(d.startTime).toISOString()} to ${new Date(d.endTime).toISOString()}`,
    `  raised  ${ada(a.lovelace - d.deposit)}, fee ${d.feeBps} bps`,
  ].join("\n");
}

async function main([cmd = "status", ...args]: string[]): Promise<void> {
  const ctx = await context();
  const myKey = deserializeAddress(ctx.me).pubKeyHash;

  switch (cmd) {
    case "status": {
      const balance = (await ctx.wallet.getBalance()).find((b) => b.unit === "lovelace")?.quantity ?? "0";
      console.log(`network  ${ctx.net}\nwallet   ${ctx.me}\nbalance  ${ada(BigInt(balance))}`);
      if (existsSync(deploymentPath(ctx.net))) console.log(JSON.stringify(deployment(ctx), null, 2));
      return;
    }
    case "deploy": {
      const [bps, feeAddress = ctx.me, delayMin = "60"] = args;
      const utxos: UTxO[] = await ctx.wallet.getUtxos();
      const seed = utxos[0];
      const governor = keyCredential(ctx.me);
      const script = feeSettingsScript({ seedUtxo: seed, governor, applyDelayMs: Number(delayMin) * MIN });
      const fee = { feeBps: Number(bps), feeAddress };
      const tx = await submit(ctx, launchFeeSettingsParts({ script, seedUtxo: seed, governor, fee, networkId: ctx.env.networkId }));
      const record = { ...deploymentFor(script, ctx.net, ctx.env.networkId), settingsLaunchTx: tx, applyDelayMinutes: Number(delayMin) };
      mkdirSync(dirname(deploymentPath(ctx.net)), { recursive: true });
      writeFileSync(deploymentPath(ctx.net), JSON.stringify(record, null, 2) + "\n");
      console.log(`fee settings launched (${bps} bps): ${tx}\n${JSON.stringify(record, null, 2)}`);
      return;
    }
    case "mint-token": {
      const [name, amount] = args;
      const policy: NativeScript = { type: "sig", keyHash: myKey };
      const tx = await submit(ctx, [mint.native({ script: policy, assets: { [stringToHex(name)]: BigInt(amount) } })]);
      console.log(`minted ${amount} ${name}: ${tx}\nunit ${resolveNativeScriptHash(policy)}${stringToHex(name)}`);
      return;
    }
    case "create": {
      const dep = deployment(ctx);
      const [unit, lotSize, lots, startAda, floorAda, minutes, buyerVestMin = "60", raiseVestMin = "120"] = args;
      const settings = await readFeeSettings(ctx.provider, dep);
      const datum = newAuctionDatum({
        seller: keyCredential(ctx.me),
        unit,
        lotSize: BigInt(lotSize),
        lots: BigInt(lots),
        startAda: Number(startAda),
        floorAda: Number(floorAda),
        minutes: Number(minutes),
        buyerVestMinutes: Number(buyerVestMin),
        raiseVestMinutes: Number(raiseVestMin),
        fee: settings.fee,
        now: Date.now(),
      });
      const utxos: UTxO[] = await ctx.wallet.getUtxos();
      const seed = utxos.find((u) => u.output.amount.length === 1) ?? utxos[0];
      const { parts, nft } = createParts({ deployment: dep, seedUtxo: seed, settingsUtxo: settings.utxo, datum });
      console.log(`created auction ${nft}: ${await submit(ctx, parts)}`);
      return;
    }
    case "auctions": {
      const now = Date.now();
      for (const a of await listAuctions(ctx.provider, deployment(ctx))) console.log(describe(a, now) + "\n");
      return;
    }
    case "buy": {
      const dep = deployment(ctx);
      const a = await findAuction(ctx, dep, args[0]);
      const now = await chainNow(ctx.provider, ctx.builder);
      const r = buyParts({ deployment: dep, auction: a, lots: BigInt(args[1]), buyer: keyCredential(ctx.me), now, clock: ctx.builder });
      console.log(`bought ${args[1]} lot(s) at ${ada(r.price)} (${ada(r.cost)}), tokens locked for you: ${await submit(ctx, r.parts)}`);
      return;
    }
    case "settle": {
      const dep = deployment(ctx);
      const a = await findAuction(ctx, dep, args[0]);
      // The seller's return keeps their stake part when they settle themselves.
      const sellerAddress = a.datum.seller.hash === myKey ? ctx.me : credentialAddress(a.datum.seller, ctx.env.networkId);
      const now = await chainNow(ctx.provider, ctx.builder);
      if (now < a.datum.endTime && a.remaining > 0n) throw new Error(`The chain hasn't reached the end time (${new Date(a.datum.endTime).toISOString()}) yet; try again after the next block.`);
      const r = settleParts({ deployment: dep, auction: a, now, clock: ctx.builder, sellerAddress });
      console.log(`settled: ${ada(r.raise)} vesting to the seller, fee ${ada(r.fee)}: ${await submit(ctx, r.parts)}`);
      return;
    }
    case "locks": {
      for (const u of await ctx.provider.fetchAddressUTxOs(deployment(ctx).vestingAddress)) {
        let d;
        try { d = lockDatumFromCbor(u.output.plutusData ?? ""); } catch { continue; }
        if (d.beneficiary.hash !== myKey) continue;
        const what = d.vesting.map((v) => (v.policyId ? `${v.total} ${v.policyId.slice(0, 8)}….${v.assetName}` : ada(v.total))).join(", ");
        console.log(`${u.input.txHash}#${u.input.outputIndex}  ${what}  vests ${new Date(d.startTime).toISOString()} to ${new Date(d.endTime).toISOString()}`);
      }
      return;
    }
    case "claim": {
      const [txHash, ix] = args[0].split("#");
      const u: UTxO | undefined = (await ctx.provider.fetchUTxOs(txHash, Number(ix)))[0];
      if (!u?.output.plutusData || u.output.address !== deployment(ctx).vestingAddress) throw new Error("No vesting lock at that output");
      const validFrom = await chainNow(ctx.provider, ctx.builder);
      console.log(`claimed: ${await submit(ctx, claimParts({ vestingUtxo: u, datum: lockDatumFromCbor(u.output.plutusData), validFrom, minUtxoLovelace: MIN_LOCK_LOVELACE }))}`);
      return;
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
