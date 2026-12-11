import { BlockfrostProvider, KoiosProvider, TxBuilder, deserializeAddress, toMeshUtxo, type Cip30WalletApi, type PartEntry, type UTxO } from "@meshsdk/core";
import { claimParts } from "@contracts-library/meshjs";
import {
  buyParts,
  chainNow,
  createParts,
  credentialAddress,
  keyCredential,
  listAuctions,
  lockDatumFromCbor,
  newAuctionDatum,
  priceAt,
  readFeeSettings,
  settleParts,
  type Auction,
  type Deployment,
} from "../../off-chain/src/taper.ts";

// ------------------------------------------------------------- setup

const network = (import.meta.env.VITE_NETWORK || "preprod") as "preprod" | "preview";
if (network !== "preprod" && network !== "preview") {
  document.getElementById("status")!.textContent = `VITE_NETWORK must be preprod or preview, not "${network}".`;
  throw new Error("unsupported network");
}
const records = import.meta.glob("../../deployments/*.json", { eager: true, import: "default" }) as Record<string, Deployment>;
const dep: Deployment | undefined = records[`../../deployments/${network}.json`];

// The dev server proxies /chain to Blockfrost or Koios and adds any key (see vite.config.ts).
declare const __CHAIN_PROVIDER__: "blockfrost" | "koios";
const chainUrl = `${location.origin}/chain`;
const provider = __CHAIN_PROVIDER__ === "blockfrost" ? new BlockfrostProvider(chainUrl) : new KoiosProvider(chainUrl);
const builder = new TxBuilder({ network, provider });

const explorer = (hash: string) => `https://${network}.cardanoscan.io/transaction/${hash}`;

let api: Cip30WalletApi | null = null;
let me = "";
let myKey = "";
let auctions: Auction[] = [];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ada = (l: bigint) => `${(Number(l) / 1e6).toLocaleString("en", { maximumFractionDigits: 6 })} ADA`;
const ascii = (hex: string) => {
  const text = hex.match(/../g)?.map((b) => String.fromCharCode(parseInt(b, 16))).join("") ?? "";
  return /^[\x20-\x7e]+$/.test(text) ? text : hex;
};
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const span = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

function status(message: string, kind: "info" | "error" = "info", hash?: string) {
  const el = $("status");
  el.className = kind === "error" ? "error" : "";
  el.innerHTML = esc(message) + (hash ? ` <a href="${explorer(hash)}" target="_blank" rel="noreferrer">View transaction</a>` : "");
}

async function submit(label: string, parts: PartEntry[]) {
  if (!api) throw new Error("Connect a wallet first.");
  status(`${label}: building and checking the transaction…`);
  const built = await builder.build(parts, { payer: api });
  status(`${label}: waiting for your wallet's signature…`);
  await built.sign();
  await built.submit();
  status(`${label}: submitted. It appears here once a block includes it.`, "info", built.txHash);
  setTimeout(refresh, 25_000);
}

async function act(label: string, f: () => Promise<PartEntry[]>) {
  try {
    await submit(label, await f());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    status(`${label} failed: ${msg.slice(0, 300)}`, "error");
  }
}

// ------------------------------------------------------------- wallet

type Injected = { name: string; icon: string; apiVersion?: string; enable(): Promise<Cip30WalletApi> };

function renderWallet() {
  const slot = $("wallet-slot");
  if (api) {
    slot.innerHTML = `<button class="ghost" disabled>${esc(me.slice(0, 12))}…${esc(me.slice(-6))}</button>`;
    return;
  }
  const injected = Object.entries((window as unknown as { cardano?: Record<string, Injected> }).cardano ?? {}).filter(
    ([, w]) => typeof w?.enable === "function" && w.apiVersion,
  );
  if (injected.length === 0) {
    slot.innerHTML = `<span class="hint">No Cardano wallet found. Install Lace or Eternl and set it to ${network}.</span>`;
    return;
  }
  slot.innerHTML = injected.map(([key, w]) => `<button data-wallet="${esc(key)}">Connect ${esc(w.name.charAt(0).toUpperCase() + w.name.slice(1))}</button>`).join("");
  slot.querySelectorAll<HTMLButtonElement>("button[data-wallet]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        const w = (window as unknown as { cardano: Record<string, Injected> }).cardano[b.dataset.wallet!];
        const enabled = await w.enable();
        if ((await enabled.getNetworkId()) !== 0) throw new Error(`Switch the wallet to ${network}.`);
        api = enabled;
        me = (await builder.readPayer(api)).changeAddress;
        myKey = deserializeAddress(me).pubKeyHash;
        status(`Connected ${w.name}.`);
        renderWallet();
        renderAuctions();
        await renderLocks();
      } catch (e) {
        status(e instanceof Error ? e.message : String(e), "error");
      }
    }),
  );
}

// ------------------------------------------------------------- auctions

function curve(a: Auction, now: number): string {
  const d = a.datum;
  const [w, h, pad] = [260, 120, 14];
  const x = (t: number) => pad + ((t - d.startTime) / (d.endTime - d.startTime)) * (w - 2 * pad);
  const y = (p: bigint) => pad + (1 - Number(p - d.floorPrice) / Math.max(1, Number(d.startPrice - d.floorPrice))) * (h - 2 * pad - 14);
  const t = Math.min(Math.max(now, d.startTime), d.endTime);
  return `<svg class="curve" viewBox="0 0 ${w} ${h}" role="img" aria-label="Price falls from ${ada(d.startPrice)} to ${ada(d.floorPrice)} per lot">
    <line class="axis" x1="${pad}" y1="${h - 14}" x2="${w - pad}" y2="${h - 14}" />
    <line class="path" x1="${x(d.startTime)}" y1="${y(d.startPrice)}" x2="${x(d.endTime)}" y2="${y(d.floorPrice)}" />
    <line class="past" x1="${x(d.startTime)}" y1="${y(d.startPrice)}" x2="${x(t)}" y2="${y(priceAt(d, t))}" />
    <circle cx="${x(t)}" cy="${y(priceAt(d, t))}" r="5" fill="var(--ink)" />
    <text x="${pad}" y="${h - 2}">start</text><text x="${w - pad}" y="${h - 2}" text-anchor="end">end</text>
  </svg>`;
}

function auctionCard(a: Auction, now: number): string {
  const d = a.datum;
  const over = now >= d.endTime || a.remaining === 0n;
  const left = a.remaining / d.lotSize;
  const state = now < d.startTime ? "starting soon" : over ? "over" : "live";
  return `<article class="auction" data-nft="${esc(a.nft)}">
    <div>
      <span class="tag ${over ? "over" : "live"}">${state}</span>
      <h3>${esc(ascii(d.tokenName))}</h3>
      <div class="hint">${esc(d.tokenPolicy.slice(0, 16))}…</div>
      <div class="price" data-price>${ada(priceAt(d, now))} <small>per lot of ${d.lotSize}</small></div>
      <dl>
        <dt>Lots left</dt><dd>${left} of ${d.totalLots}</dd>
        <dt>Price</dt><dd>${ada(d.startPrice)} falling to ${ada(d.floorPrice)}, ${when(d.startTime)} to ${when(d.endTime)}</dd>
        <dt>Buyers' tokens</dt><dd>vest linearly over ${span(d.buyerVesting.end - d.buyerVesting.start)} from ${when(d.buyerVesting.start)}</dd>
        <dt>Seller's raise</dt><dd>vests over ${span(d.raiseVesting.end - d.raiseVesting.start)}, raised so far ${ada(a.lovelace - d.deposit)}</dd>
        <dt>Protocol fee</dt><dd>${d.feeBps / 100}% of the raise, fixed at creation</dd>
      </dl>
      <div class="actions">
        ${
          over
            ? `<button data-settle>Settle</button><span class="hint">Anyone can settle. The raise can only go to the seller's vesting lock.</span>`
            : `<label class="hint" style="min-width:0">Lots<input type="number" min="1" max="${left}" value="1" data-lots /></label>
               <button data-buy ${api && now >= d.startTime ? "" : "disabled"}>Buy</button>
               <span class="hint">You pay the price as of the latest block, a little above the price shown at most.</span>`
        }
      </div>
    </div>
    <div>${curve(a, now)}</div>
  </article>`;
}

function renderAuctions() {
  const el = $("auctions");
  const now = Date.now();
  if (!dep) {
    el.innerHTML = `<p class="muted">No deployment record for ${network}. Run <code>just -f off-chain/Justfile deploy</code> first.</p>`;
    return;
  }
  if (auctions.length === 0) {
    el.innerHTML = `<p class="muted">No live auctions. Start one below.</p>`;
    return;
  }
  el.innerHTML = auctions.map((a) => auctionCard(a, now)).join("");
  el.querySelectorAll<HTMLElement>("article").forEach((card) => {
    const a = auctions.find((x) => x.nft === card.dataset.nft)!;
    card.querySelector("[data-buy]")?.addEventListener("click", () => {
      const lots = BigInt(card.querySelector<HTMLInputElement>("[data-lots]")!.value || "1");
      void act("Buy", async () => {
        const r = buyParts({ deployment: dep, auction: a, lots, buyer: keyCredential(me), now: await chainNow(provider, builder), clock: builder });
        status(`Buy: ${lots} lot(s) at ${ada(r.price)} each, ${ada(r.cost)} in total (the price at the latest block).`);
        return r.parts;
      });
    });
    card.querySelector("[data-settle]")?.addEventListener("click", () => {
      void act("Settle", async () => {
        if (!api) throw new Error("Connect a wallet first.");
        // A seller settling keeps their stake part; anyone else returns the tokens to the seller's bare address.
        const sellerAddress = a.datum.seller.hash === myKey ? me : credentialAddress(a.datum.seller, dep.networkId);
        const now = await chainNow(provider, builder);
        if (now < a.datum.endTime && a.remaining > 0n) throw new Error("the chain hasn't reached the end time yet. Try again after the next block.");
        return settleParts({ deployment: dep, auction: a, now, clock: builder, sellerAddress }).parts;
      });
    });
  });
}

// Prices fall continuously, so the displayed price and curve move every second.
function tick() {
  const now = Date.now();
  document.querySelectorAll<HTMLElement>("article.auction").forEach((card) => {
    const a = auctions.find((x) => x.nft === card.dataset.nft);
    if (!a) return;
    card.querySelector("[data-price]")!.innerHTML = `${ada(priceAt(a.datum, now))} <small>per lot of ${a.datum.lotSize}</small>`;
    card.querySelector(".curve")!.outerHTML = curve(a, now);
  });
}

// ------------------------------------------------------------- locks

async function renderLocks() {
  const el = $("locks");
  if (!api || !dep) return;
  const mine = (await provider.fetchAddressUTxOs(dep.vestingAddress)).flatMap((u: UTxO) => {
    try {
      const d = lockDatumFromCbor(u.output.plutusData ?? "");
      return d.beneficiary.hash === myKey ? [{ u, d }] : [];
    } catch {
      return [];
    }
  });
  if (mine.length === 0) {
    el.innerHTML = `<p class="muted">No vesting locks for this wallet.</p>`;
    return;
  }
  const now = Date.now();
  el.innerHTML = mine
    .map(({ u, d }, i) => {
      const what = d.vesting.map((v) => (v.policyId ? `${v.total} ${esc(ascii(v.assetName))}` : ada(v.total))).join(", ");
      const progress = Math.min(100, Math.max(0, Math.round(((now - d.startTime) / (d.endTime - d.startTime)) * 100)));
      return `<div class="lock"><div><strong>${what}</strong> <span class="hint">${d.vesting[0].policyId ? "bought tokens" : "auction raise"}, ${progress}% vested, fully by ${when(d.endTime)}</span><br /><code class="hint">${u.input.txHash.slice(0, 16)}…#${u.input.outputIndex}</code></div>
        <button data-claim="${i}" ${now > d.startTime ? "" : "disabled"}>Claim vested</button></div>`;
    })
    .join("");
  el.querySelectorAll<HTMLButtonElement>("[data-claim]").forEach((b) =>
    b.addEventListener("click", () => {
      const { u, d } = mine[Number(b.dataset.claim)];
      void act("Claim", async () => claimParts({ vestingUtxo: u, datum: d, validFrom: await chainNow(provider, builder) }));
    }),
  );
}

// ------------------------------------------------------------- create

$("create").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const n = (k: string) => Number(f.get(k));
  void act("Start auction", async () => {
    if (!api || !dep) throw new Error("Connect a wallet first.");
    if (n("floorAda") > n("startAda")) throw new Error("The floor price can't be above the start price.");
    const settings = await readFeeSettings(provider, dep);
    const datum = newAuctionDatum({
      seller: keyCredential(me),
      unit: String(f.get("unit")).trim().toLowerCase(),
      lotSize: BigInt(n("lotSize")),
      lots: BigInt(n("lots")),
      startAda: n("startAda"),
      floorAda: n("floorAda"),
      minutes: n("minutes"),
      buyerVestMinutes: n("buyerVest"),
      raiseVestMinutes: n("raiseVest"),
      fee: settings.fee,
      now: Date.now(),
    });
    const [seed] = (await builder.readPayer(api)).utxos;
    return createParts({ deployment: dep, seedUtxo: toMeshUtxo(seed), settingsUtxo: settings.utxo, datum }).parts;
  });
});

// ------------------------------------------------------------- start

async function refresh() {
  if (!dep) return renderAuctions();
  try {
    auctions = await listAuctions(provider, dep);
    renderAuctions();
    await renderLocks();
    const { fee } = await readFeeSettings(provider, dep);
    $("fee-note").textContent = `Protocol fee: ${fee.feeBps / 100}% of the raise, read from the on-chain Settings instance and fixed for the auction's life (capped at 5% by the validator). You deposit 3 ADA, returned at settlement.`;
  } catch (e) {
    status(`Couldn't read the chain: ${e instanceof Error ? e.message : e}`, "error");
  }
}

$("network").textContent = network;
renderWallet();
// Some wallets inject window.cardano after the page's script runs: look again for a few seconds.
let scans = 0;
const rescan = setInterval(() => (api || ++scans > 5 ? clearInterval(rescan) : renderWallet()), 2_000);
void refresh();
setInterval(tick, 1_000);
setInterval(refresh, 30_000);
