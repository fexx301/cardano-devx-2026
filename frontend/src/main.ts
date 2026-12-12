import { BlockfrostProvider, KoiosProvider, TxBuilder, deserializeAddress, toMeshUtxo, type Cip30WalletApi, type PartEntry, type UTxO } from "@meshsdk/core";
import { claimParts, vestedQuantity } from "@contracts-library/meshjs";
import {
  buyParts,
  chainNow,
  createParts,
  credentialAddress,
  keyCredential,
  listAuctions,
  lockDatumFromCbor,
  MIN_LOCK_LOVELACE,
  newAuctionDatum,
  priceAt,
  readFeeSettings,
  settleParts,
  type Auction,
  type AuctionDatum,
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
// With a base URL Mesh always sends "Bearer <token>", even "Bearer undefined", which Koios refuses (403); the relay adds any real token.
// shortcut: reaches into Mesh 2.0.1's private axios instance; recheck on a Mesh upgrade.
if (provider instanceof KoiosProvider) delete (provider as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> } } })._axiosInstance.defaults.headers.Authorization;
const builder = new TxBuilder({ network, provider });

const explorer = (hash: string) => `https://${network}.cardanoscan.io/transaction/${hash}`;
const policyLink = (policy: string) => `https://${network}.cardanoscan.io/tokenPolicy/${policy}`;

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
const when = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
const lovelace = (a: number) => BigInt(Math.round(a * 1e6));
const countdown = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : s >= 120 ? `${m} min` : `${s} s`;
};
const span = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

function status(message: string, kind: "info" | "error" | "busy" | "ok" = "info", hash?: string) {
  const el = $("status");
  el.className = kind === "info" ? "" : kind;
  el.innerHTML =
    esc(message) +
    (kind === "busy" ? ` <span class="elapsed" aria-hidden="true"></span>` : "") +
    (hash ? ` <a href="${explorer(hash)}" target="_blank" rel="noreferrer">View transaction</a>` : "");
}

// One transaction at a time: a second one built now would spend the same wallet outputs.
let busy = false;
let sentHash: string | undefined;
let feeBps: number | undefined;

function syncButtons() {
  document.querySelectorAll<HTMLButtonElement>("button[data-tx]").forEach((b) => (b.disabled = busy || b.hasAttribute("data-blocked")));
}

// Wallet and MeshJS errors, in words a buyer can act on.
function explain(e: unknown): string {
  const err = (e ?? {}) as { code?: unknown; info?: unknown; message?: unknown };
  const text = String(err.message ?? err.info ?? e);
  const code = err.code;
  if (code === "SIGN_DECLINED") return "You declined in your wallet, so nothing was sent.";
  if (code === "INSUFFICIENT_FUNDS")
    return `Your wallet doesn't hold enough for this, counting fees and the ADA that goes into locks. If it shows no funds at all, check it is set to ${network} and fully synced.`;
  if (code === "NETWORK_MISMATCH") return `Your wallet is on another network. Switch it to ${network}.`;
  if (code === "INSUFFICIENT_COLLATERAL" || code === "INVALID_COLLATERAL")
    return "Your wallet needs collateral for script transactions. Turn it on (5 ADA) in the wallet's settings.";
  if (code === "UTXO_NOT_FOUND" || /BadInputs|already spent|UTxO not found/i.test(text)) return "Another transaction used this first. The list is refreshed; try again.";
  if (code === "EVALUATION_FAILED" || code === "SCRIPT_FAILED")
    return "The Taper validator refused it: the auction may have just sold out or ended, or another transaction got there first. The list is refreshed; try again.";
  // Raw CIP-30 refusals carry numeric codes (2: user declined to sign, -3: refused).
  if (typeof code !== "string" && (code === 2 || code === -3 || /declin|reject|cancel/i.test(text))) return "You declined in your wallet, so nothing was sent.";
  return text.slice(0, 300);
}

async function submit(label: string, parts: PartEntry[]) {
  if (!api) throw new Error("Connect a wallet first.");
  status(`${label}: building and checking the transaction…`, "busy");
  const built = await builder.build(parts, { payer: api });
  status(`${label}: waiting for your wallet's signature…`, "busy");
  await built.sign();
  await built.submit();
  sentHash = built.txHash;
  status(`${label}: sent. Waiting for a block, usually under a minute…`, "busy", built.txHash);
  const sent = Date.now();
  const timer = setInterval(() => {
    const el = document.querySelector("#status .elapsed");
    if (el) el.textContent = `${Math.round((Date.now() - sent) / 1000)} s`;
  }, 1_000);
  try {
    await built.awaitInclusion({ timeoutMs: 300_000 });
  } finally {
    clearInterval(timer);
  }
  status(`${label}: confirmed in a block.`, "ok", built.txHash);
  setTimeout(refresh, 15_000); // the provider's address index can trail its transaction index
}

async function act(label: string, f: () => Promise<PartEntry[]>) {
  if (busy) return;
  busy = true;
  sentHash = undefined;
  syncButtons();
  try {
    await submit(label, await f());
  } catch (e) {
    console.error(e);
    if ((e as { code?: unknown }).code === "CONFIRM_TIMEOUT")
      status(`${label}: sent, but not seen in a block after 5 minutes. It may still land; check the explorer.`, "error", sentHash);
    else status(`${label} failed. ${explain(e)}`, "error", sentHash);
  } finally {
    busy = false;
    syncButtons();
    await refresh();
    await renderTokens();
  }
}

// ------------------------------------------------------------- wallet

type Injected = { name: string; icon: string; apiVersion?: string; enable(): Promise<Cip30WalletApi> };

function renderWallet() {
  const slot = $("wallet-slot");
  if (api) {
    slot.innerHTML = `<span class="addr" title="${esc(me)}">${esc(me.slice(0, 12))}…${esc(me.slice(-6))}</span><button class="ghost" data-tx data-disconnect>Disconnect</button>`;
    slot.querySelector("[data-disconnect]")!.addEventListener("click", disconnect);
    syncButtons();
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
        const payer = await builder.readPayer(api);
        me = payer.changeAddress;
        myKey = deserializeAddress(me).pubKeyHash;
        status(`Connected ${w.name}.`);
        // Preview and preprod share network id 0, so a wallet on the other testnet connects but sees none of these funds.
        if (payer.utxos.length === 0 && (await provider.fetchAddressUTxOs(me).catch(() => [])).length > 0)
          status(
            `Connected ${w.name}, but it reports no funds while this address holds ADA on ${network}. Set the wallet's network to ${network} (not ${network === "preprod" ? "preview" : "preprod"}) or let it finish syncing, then reconnect.`,
            "error",
          );
        renderWallet();
        renderAuctions();
        await renderLocks();
        await renderTokens();
      } catch (e) {
        status(`Couldn't connect. ${explain(e)}`, "error");
      }
    }),
  );
}

// CIP-30 has no disconnect call: the page forgets the wallet, so another can connect.
function disconnect() {
  [api, me, myKey, holdings, mine, locksKey] = [null, "", "", {}, [], ""];
  status("Disconnected. Connect a wallet to buy, settle or claim.");
  renderWallet();
  renderAuctions(true);
  $("locks").innerHTML = `<p class="muted">Connect a wallet to see tokens you bought and raises you're owed.</p>`;
  $("n-locks").textContent = "";
  const select = $<HTMLSelectElement>("unit");
  select.innerHTML = `<option value="">Connect a wallet to choose a token</option>`;
  select.disabled = true;
  updatePreview();
}

// ------------------------------------------------------------- auctions

const [CW, CH, FLOOR_Y, BASE_Y] = [280, 150, 110, 128];
function geom(d: AuctionDatum) {
  const x = (t: number) => 10 + ((t - d.startTime) / (d.endTime - d.startTime)) * (CW - 20);
  const y = (p: bigint) => 26 + (1 - Number(p - d.floorPrice) / Math.max(1, Number(d.startPrice - d.floorPrice))) * (FLOOR_Y - 26);
  return { x, y, at: (now: number) => Math.min(Math.max(now, d.startTime), d.endTime) };
}

function curve(a: Auction, now: number): string {
  const d = a.datum;
  const { x, y, at } = geom(d);
  const [x0, x1, yS, yF, t] = [x(d.startTime), x(d.endTime), y(d.startPrice), y(d.floorPrice), at(now)];
  const live = now > d.startTime && now < d.endTime;
  return `<svg class="curve" viewBox="0 0 ${CW} ${CH}" role="img" aria-label="Price falls from ${ada(d.startPrice)} to ${ada(d.floorPrice)} per lot">
    <polygon class="area" points="${x0},${yS} ${x1},${yF} ${x1},${BASE_Y} ${x0},${BASE_Y}" />
    <line class="axis" x1="${x0}" y1="${BASE_Y}" x2="${x1}" y2="${BASE_Y}" />
    <line class="floor" x1="${x0}" y1="${yF}" x2="${x1}" y2="${yF}" />
    <line class="path" x1="${x0}" y1="${yS}" x2="${x1}" y2="${yF}" />
    <line class="past" x1="${x0}" y1="${yS}" x2="${x(t)}" y2="${y(priceAt(d, t))}" />
    ${live ? `<circle class="pulse" cx="${x(t)}" cy="${y(priceAt(d, t))}" r="5" />` : ""}
    <circle class="dot" cx="${x(t)}" cy="${y(priceAt(d, t))}" r="4.5" />
    <text x="${x0}" y="${yS - 9}">${ada(d.startPrice)}</text>
    <text x="${x1}" y="${yF + 13}" text-anchor="end">floor ${ada(d.floorPrice)}</text>
    <text x="${x0}" y="${CH - 6}">start</text><text x="${x1}" y="${CH - 6}" text-anchor="end">end</text>
  </svg>`;
}

function moveCurve(svg: Element, d: AuctionDatum, now: number) {
  const { x, y, at } = geom(d);
  const [cx, cy] = [String(x(at(now))), String(y(priceAt(d, at(now))))];
  svg.querySelector(".past")?.setAttribute("x2", cx);
  svg.querySelector(".past")?.setAttribute("y2", cy);
  svg.querySelectorAll(".dot, .pulse").forEach((c) => (c.setAttribute("cx", cx), c.setAttribute("cy", cy)));
}

const stateOf = (a: Auction, now: number) =>
  now < a.datum.startTime ? "soon" : now >= a.datum.endTime || a.remaining === 0n ? "over" : "live";

function timeLeft(a: Auction, now: number): string {
  const state = stateOf(a, now);
  if (state === "soon") return `Starts in ${countdown(a.datum.startTime - now)}`;
  if (state === "live") return `Ends in ${countdown(a.datum.endTime - now)}`;
  return a.remaining === 0n ? "Sold out" : `Ended ${when(a.datum.endTime)}`;
}

function auctionCard(a: Auction, now: number): string {
  const d = a.datum;
  const state = stateOf(a, now);
  const over = state === "over";
  const left = a.remaining / d.lotSize;
  const sold = d.totalLots - left;
  const soldPct = Number((sold * 100n) / (d.totalLots > 0n ? d.totalLots : 1n));
  return `<article class="auction" data-nft="${esc(a.nft)}" data-state="${state}">
    <div>
      <span class="tag ${over ? "over" : "live"}">${state === "soon" ? "starting soon" : state}</span>
      <h3>${esc(ascii(d.tokenName))}</h3>
      <div class="price" data-price>${ada(priceAt(d, now))} <small>per lot of ${d.lotSize.toLocaleString("en")}</small></div>
      <div class="hint" data-left>${timeLeft(a, now)}</div>
      <dl>
        <dt>Lots</dt><dd>${sold} of ${d.totalLots} sold, ${left} left<span class="bar" aria-hidden="true"><span style="width:${soldPct}%"></span></span></dd>
        <dt>Price</dt><dd>${ada(d.startPrice)} falling to ${ada(d.floorPrice)}, ${when(d.startTime)} to ${when(d.endTime)}</dd>
        <dt>Buyers' tokens</dt><dd>vest linearly over ${span(d.buyerVesting.end - d.buyerVesting.start)} from ${when(d.buyerVesting.start)}</dd>
        <dt>Seller's raise</dt><dd>vests over ${span(d.raiseVesting.end - d.raiseVesting.start)}, raised so far ${ada(a.lovelace - d.deposit)}</dd>
        <dt>Protocol fee</dt><dd>${d.feeBps / 100}% of the raise, fixed at creation</dd>
        <dt>On chain</dt><dd><a href="${policyLink(d.tokenPolicy)}" target="_blank" rel="noreferrer">token policy</a> · <a href="${explorer(a.utxo.input.txHash)}" target="_blank" rel="noreferrer">auction's latest transaction</a></dd>
      </dl>
      <div class="actions">
        ${
          over
            ? `<button data-tx data-settle ${api ? "" : "data-blocked"}>Settle</button>
               <span class="hint">${api ? "" : "Connect a wallet to settle. "}Anyone can settle. The raise can only go to the seller's vesting lock.</span>`
            : `<label class="hint" style="min-width:0">Lots<input type="number" min="1" max="${left}" step="1" value="1" data-lots /></label>
               <button data-tx data-buy>Buy</button>
               <p class="hint total" data-total></p>`
        }
      </div>
    </div>
    <div>${curve(a, now)}</div>
  </article>`;
}

const buyReason = (a: Auction, now: number) =>
  !api ? "Connect a wallet to buy." : now < a.datum.startTime ? `Opens ${when(a.datum.startTime)}.` : "";

function updateBuy(card: HTMLElement, a: Auction, now: number) {
  const button = card.querySelector<HTMLButtonElement>("[data-buy]");
  if (!button) return;
  const raw = card.querySelector<HTMLInputElement>("[data-lots]")!.value.trim();
  const left = a.remaining / a.datum.lotSize;
  const lots = /^\d+$/.test(raw) ? BigInt(raw) : 0n;
  const reason = buyReason(a, now) || (lots < 1n || lots > left ? `Choose between 1 and ${left} lots.` : "");
  card.querySelector("[data-total]")!.innerHTML = reason
    ? esc(reason)
    : `<strong>Total ${ada(priceAt(a.datum, now) * lots)}</strong> for ${lots} lot${lots === 1n ? "" : "s"}, charged at the latest block's price (a little higher at most). ` +
      `You also put 2 ADA in your vesting lock, returned when you claim, and pay about 0.5 ADA network fee.`;
  button.toggleAttribute("data-blocked", reason !== "");
  button.disabled = busy || reason !== "";
}

let auctionsKey = "";

function renderAuctions(force = false) {
  const el = $("auctions");
  const now = Date.now();
  $("n-auctions").textContent = dep ? String(auctions.length) : "";
  const key = [me, ...auctions.map((a) => `${a.utxo.input.txHash}#${a.utxo.input.outputIndex}:${stateOf(a, now)}`)].join("|");
  if (!force && key === auctionsKey && el.querySelector("article")) return;
  auctionsKey = key;
  const typed = new Map([...el.querySelectorAll<HTMLInputElement>("[data-lots]")].map((i) => [i.closest("article")!.dataset.nft!, i.value]));
  const active = document.activeElement as HTMLElement | null;
  const focusNft = active?.closest("article")?.getAttribute("data-nft");
  const focusSel = active?.matches("[data-lots]") ? "[data-lots]" : active?.matches("[data-buy]") ? "[data-buy]" : null;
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
    const lotsInput = card.querySelector<HTMLInputElement>("[data-lots]");
    if (lotsInput && typed.has(a.nft)) lotsInput.value = typed.get(a.nft)!;
    if (focusSel && focusNft === a.nft) card.querySelector<HTMLElement>(focusSel)?.focus();
    updateBuy(card, a, now);
    card.querySelector("[data-lots]")?.addEventListener("input", () => updateBuy(card, a, Date.now()));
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
  syncButtons();
}

// Prices fall continuously, so the price, curve, countdown and claimable amounts move every second.
function tick() {
  const now = Date.now();
  for (const card of document.querySelectorAll<HTMLElement>("article.auction")) {
    const a = auctions.find((x) => x.nft === card.dataset.nft);
    if (!a) continue;
    if (card.dataset.state !== stateOf(a, now)) {
      renderAuctions();
      break;
    }
    card.querySelector("[data-price]")!.innerHTML = `${ada(priceAt(a.datum, now))} <small>per lot of ${a.datum.lotSize.toLocaleString("en")}</small>`;
    card.querySelector("[data-left]")!.textContent = timeLeft(a, now);
    moveCurve(card.querySelector(".curve")!, a.datum, now);
    updateBuy(card, a, now);
  }
  tickLocks(now);
}

// ------------------------------------------------------------- locks

type Lock = { u: UTxO; d: ReturnType<typeof lockDatumFromCbor> };
let mine: Lock[] = [];
let locksKey = "";

// What a claim would release now: vested so far (library formula) less what was already claimed.
function claimable({ u, d }: Lock, now: number): { text: string; pct: number; any: boolean } {
  if (now <= d.startTime) return { text: `Vesting starts ${when(d.startTime)}.`, pct: 0, any: false };
  const pct = Math.min(100, ((now - d.startTime) / (d.endTime - d.startTime)) * 100);
  let any = false;
  const amounts = d.vesting.map((v) => {
    const unit = v.policyId ? v.policyId + v.assetName : "lovelace";
    const held = BigInt(u.output.amount.find((x) => x.unit === unit)?.quantity ?? "0");
    const free = vestedQuantity(v.total, d.startTime, d.endTime, now) - (v.total - (held < v.total ? held : v.total));
    const amount = free > 0n ? free : 0n;
    any ||= amount > 0n;
    return v.policyId ? `${amount.toLocaleString("en")} ${esc(ascii(v.assetName))}` : ada(amount);
  });
  return { text: `<strong>${amounts.join(", ")}</strong> claimable now · ${Math.floor(pct)}% vested, fully by ${when(d.endTime)}`, pct, any };
}

function tickLocks(now: number) {
  document.querySelectorAll<HTMLElement>("[data-lock]").forEach((row) => {
    const lock = mine[Number(row.dataset.lock)];
    if (!lock) return;
    const c = claimable(lock, now);
    row.querySelector("[data-claimable]")!.innerHTML = c.text;
    row.querySelector<HTMLElement>("[data-vested]")!.style.width = `${c.pct}%`;
    const b = row.querySelector<HTMLButtonElement>("[data-claim]")!;
    b.toggleAttribute("data-blocked", !c.any);
    b.disabled = busy || !c.any;
  });
}

async function renderLocks() {
  const el = $("locks");
  if (!api || !dep) return;
  mine = (await provider.fetchAddressUTxOs(dep.vestingAddress)).flatMap((u: UTxO) => {
    try {
      const d = lockDatumFromCbor(u.output.plutusData ?? "");
      return d.beneficiary.hash === myKey ? [{ u, d }] : [];
    } catch {
      return [];
    }
  });
  $("n-locks").textContent = String(mine.length);
  const key = [me, ...mine.map(({ u }) => `${u.input.txHash}#${u.input.outputIndex}`)].join("|");
  if (key === locksKey && (mine.length === 0 || el.querySelector("[data-lock]"))) return tickLocks(Date.now());
  locksKey = key;
  if (mine.length === 0) {
    el.innerHTML = `<p class="muted">No vesting locks for this wallet.</p>`;
    return;
  }
  el.innerHTML = mine
    .map(({ u, d }, i) => {
      const what = d.vesting.map((v) => (v.policyId ? `${v.total.toLocaleString("en")} ${esc(ascii(v.assetName))}` : ada(v.total))).join(", ");
      return `<div class="lock" data-lock="${i}"><div class="lock-main">
          <div><strong>${what}</strong> <span class="hint">${d.vesting[0].policyId ? "bought tokens" : "auction raise"}</span></div>
          <span class="bar" aria-hidden="true"><span data-vested></span></span>
          <div class="hint" data-claimable></div>
          <a class="hint mono" href="${explorer(u.input.txHash)}" target="_blank" rel="noreferrer">${u.input.txHash.slice(0, 16)}…#${u.input.outputIndex}</a>
        </div>
        <button data-tx data-claim="${i}">Claim vested</button></div>`;
    })
    .join("");
  el.querySelectorAll<HTMLButtonElement>("[data-claim]").forEach((b) =>
    b.addEventListener("click", () => {
      const { u, d } = mine[Number(b.dataset.claim)];
      void act("Claim", async () => claimParts({ vestingUtxo: u, datum: d, validFrom: await chainNow(provider, builder), minUtxoLovelace: MIN_LOCK_LOVELACE }));
    }),
  );
  tickLocks(Date.now());
  syncButtons();
}

// ------------------------------------------------------------- create

let holdings: Record<string, bigint> = {};

async function renderTokens() {
  if (!api) return;
  const select = $<HTMLSelectElement>("unit");
  try {
    const { utxos } = await builder.readPayer(api);
    holdings = {};
    for (const u of utxos) for (const [unit, q] of Object.entries(u.value)) if (unit !== "lovelace") holdings[unit] = (holdings[unit] ?? 0n) + q;
  } catch (e) {
    status(`Couldn't read the wallet's tokens. ${explain(e)}`, "error");
    return;
  }
  const units = Object.keys(holdings).sort((x, y) => ascii(x.slice(56)).localeCompare(ascii(y.slice(56))));
  const keep = select.value;
  select.innerHTML =
    units.length === 0
      ? `<option value="">No tokens in this wallet</option>`
      : `<option value="">Choose a token</option>` +
        units.map((u) => `<option value="${u}">${esc(ascii(u.slice(56)) || "(no name)")} · ${holdings[u].toLocaleString("en")} held · ${u.slice(0, 8)}…</option>`).join("");
  select.disabled = units.length === 0;
  if (keep && holdings[keep] !== undefined) select.value = keep;
  updatePreview();
}

function updatePreview() {
  const form = $<HTMLFormElement>("create");
  const f = new FormData(form);
  const n = (k: string) => Number(f.get(k));
  const unit = String(f.get("unit") ?? "");
  const name = (unit && ascii(unit.slice(56))) || "tokens";
  const [lotSize, lots, start, floor, minutes] = [n("lotSize"), n("lots"), n("startAda"), n("floorAda"), n("minutes")];
  const whole = Number.isInteger(lotSize) && Number.isInteger(lots) && lotSize >= 1 && lots >= 1;
  const need = whole ? BigInt(lotSize) * BigInt(lots) : 0n;
  const held = holdings[unit] ?? 0n;
  const problem = !api
    ? "Connect a wallet to start an auction."
    : !unit
      ? "Choose the token to sell."
      : !whole
        ? "Tokens per lot and lots must be whole numbers, 1 or more."
        : !(floor > 0 && start >= floor)
          ? "The start price must be at or above the floor price, and both above 0."
          : !(minutes >= 1)
            ? "The duration must be at least 1 minute."
            : !(n("buyerVest") >= 1 && n("raiseVest") >= 1)
              ? "Both vesting periods must be at least 1 minute."
            : held < need
              ? `This sells ${need.toLocaleString("en")} ${name}, but the wallet holds ${held.toLocaleString("en")}.`
              : "";
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  button.toggleAttribute("data-blocked", problem !== "");
  button.disabled = busy || problem !== "";
  if (problem) {
    $("preview").innerHTML = `<p class="hint">${esc(problem)}</p>`;
    return;
  }
  const now = Date.now();
  const sketch = { datum: { startTime: now, endTime: now + minutes * 60_000, startPrice: lovelace(start), floorPrice: lovelace(floor) } } as unknown as Auction;
  const fmt = (x: number) => x.toLocaleString("en", { maximumFractionDigits: 6 });
  $("preview").innerHTML = `<div>${curve(sketch, now)}</div>
    <p>Sells <strong>${need.toLocaleString("en")} ${esc(name)}</strong> in ${fmt(lots)} lots of ${fmt(lotSize)}. The price falls from ${fmt(start)} to ${fmt(floor)} ADA per lot over ${span(minutes * 60_000)}.
    If every lot sells, the raise is between ${fmt(floor * lots)} and ${fmt(start * lots)} ADA${feeBps === undefined ? "" : `, less the ${feeBps / 100}% fee`}.
    Buyers' tokens vest over ${span(n("buyerVest") * 60_000)} and your raise over ${span(n("raiseVest") * 60_000)}, both from the end.
    You lock the tokens and a 3 ADA deposit, returned at settlement.</p>`;
}

$("create").addEventListener("input", updatePreview);
$("create").addEventListener("change", updatePreview);

$("create").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const n = (k: string) => Number(f.get(k));
  void act("Start auction", async () => {
    if (!api || !dep) throw new Error("Connect a wallet first.");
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
    // The Settings record always exists, and Mesh's Koios fetch returns [] on any error, so reading it first keeps a
    // refused read from showing up as "No live auctions".
    const { fee } = await readFeeSettings(provider, dep);
    auctions = await listAuctions(provider, dep);
    renderAuctions();
    await renderLocks();
    if ($("status").textContent?.startsWith("Couldn't read the chain")) status("");
    feeBps = fee.feeBps;
    updatePreview();
    $("fee-note").textContent = `Protocol fee: ${fee.feeBps / 100}% of the raise, read from the on-chain Settings instance and fixed for the auction's life (capped at 5% by the validator). You deposit 3 ADA, returned at settlement.`;
  } catch (e) {
    status(`Couldn't read the chain: ${e instanceof Error ? e.message : e}. The chain service may be busy; the page tries again every 30 seconds.`, "error");
  }
}

// ------------------------------------------------------------- try to break it

// A test buyer's public address. The panel builds transactions from it and has a node run the validators; it
// never signs or sends, so no key is involved. It holds a lock from an earlier one-lot buy of the open auction,
// which the claim-inside attack needs.
// Built with the chain provider as evaluator, so a preprod node, not this page, runs the validators.
const nodeBuilder = new TxBuilder({ network, provider, evaluator: provider });
const DEMO_BUYER = "addr_test1qqm7uywx6mu7yxgd4w4pzvqfx90u25scyaam44dvx2ykte3ckfedv4mfza4sy5u7f62327ejqkj4eune5hqj25zaarxqm9am8k";

type Attempt = { title: string; gain: string; parts: () => Promise<PartEntry[] | string> };

function attempts(a: Auction, now: number): Attempt[] {
  const buyer = keyCredential(DEMO_BUYER);
  const base = { deployment: dep!, auction: a, lots: 1n, buyer, now, clock: builder };
  const honest = buyParts(base);
  const d = a.datum;
  return [
    { title: "Honest buy of 1 lot", gain: "Nothing: this is the control", parts: async () => honest.parts },
    { title: "Pay 1 lovelace less than the curve price", gain: "Tokens below the market price", parts: async () => buyParts({ ...base, overridePayment: honest.cost - 1n }).parts },
    { title: "Lock the tokens for someone else", gain: "A launchpad keeps buyers' tokens", parts: async () => buyParts({ ...base, overrideLockBeneficiary: d.seller }).parts },
    { title: "Take the tokens unlocked", gain: "Sell on day one", parts: async () => buyParts({ ...base, liquidTo: DEMO_BUYER }).parts },
    {
      title: "Claim an earlier, identical lock inside the buy",
      gain: "The new lock doubles as the old one's remainder, freeing the old tokens",
      parts: async () => {
        const earlier = (await provider.fetchAddressUTxOs(dep!.vestingAddress)).find((u) => {
          try {
            const l = lockDatumFromCbor(u.output.plutusData!);
            const v = l.vesting[0];
            return l.beneficiary.hash === buyer.hash && l.locker.hash === buyer.hash && l.vesting.length === 1 &&
              v.policyId === d.tokenPolicy && v.assetName === d.tokenName && v.total === d.lotSize &&
              l.startTime === d.buyerVesting.start && l.endTime === d.buyerVesting.end && l.recoveryTime === d.buyerVesting.recovery;
          } catch {
            return false;
          }
        });
        if (!earlier) return "the test buyer holds no earlier lock with the same terms";
        const claim = claimParts({ vestingUtxo: earlier, datum: lockDatumFromCbor(earlier.output.plutusData!), validFrom: now, minUtxoLovelace: MIN_LOCK_LOVELACE });
        return [...honest.parts, claim[0], claim[2]];
      },
    },
    {
      title: "Settle now, before the end, with lots unsold",
      gain: "The seller dumps the unsold supply",
      parts: async () => settleParts({ deployment: dep!, auction: a, now, clock: builder, sellerAddress: credentialAddress(d.seller) }).parts,
    },
  ];
}

// The node's evaluator says only that a script failed. Re-running the refused transaction with Mesh's local
// evaluator names the script, which is how the page can say it was the Taper validator.
async function failingScript(x: Attempt): Promise<string> {
  try {
    await builder.build((await x.parts()) as PartEntry[], { payer: DEMO_BUYER });
    return "the local re-run passed, so the failing script is unknown";
  } catch (e) {
    const failures = ((e as { details?: { failures?: { message?: string }[] } }).details?.failures ?? []).map((f) => f.message?.match(/script: ([0-9a-f]{56})/)?.[1]);
    const hash = failures.find(Boolean);
    if (!hash) return "script unknown";
    return hash === dep!.taperHash ? `the Taper validator (${hash.slice(0, 8)}…) failed` : `script ${hash.slice(0, 8)}… failed`;
  }
}

// The same test as the devnet suite's refused(): the validator, not the builder, must be what says no.
const scriptRefusal = (m: string) => /script|evaluat|validator|plutus|redeemer/i.test(m) && !/insufficient|not enough|balance|collateral/i.test(m);

function verdictCell(kind: "ok" | "no" | "wait", text: string, why = "") {
  return `<span class="verdict ${kind === "wait" ? "" : kind}">${esc(text)}</span>${why ? `<span class="why">${esc(why)}</span>` : ""}`;
}

function renderAttackRows(rows: { title: string; gain: string; cell: string }[]) {
  $("attacks").innerHTML =
    `<tr><th>Attempt</th><th class="gain">What it would win</th><th>Result</th></tr>` +
    rows.map((r) => `<tr><td>${esc(r.title)}</td><td class="gain muted">${esc(r.gain)}</td><td>${r.cell}</td></tr>`).join("");
}

let attacking = false;
async function runAttacks() {
  if (attacking || !dep) return;
  const now0 = Date.now();
  const a = auctions.find((x) => stateOf(x, now0) === "live");
  if (!a) return renderAttackRows([{ title: "No live auction to attack right now", gain: "", cell: "" }]);
  attacking = true;
  $<HTMLButtonElement>("attack-run").disabled = true;
  try {
    const now = await chainNow(provider, builder);
    const list = attempts(a, now);
    const cells = list.map(() => verdictCell("wait", "waiting"));
    const show = () => renderAttackRows(list.map((x, i) => ({ title: x.title, gain: x.gain, cell: cells[i] })));
    show();
    const build = async (x: Attempt): Promise<{ ok: boolean; message: string }> => {
      const parts = await x.parts();
      if (typeof parts === "string") return { ok: false, message: `skip:${parts}` };
      try {
        const built = await nodeBuilder.build(parts, { payer: DEMO_BUYER });
        return { ok: true, message: `fee ${ada(BigInt(built.fee ?? 0))}` };
      } catch (e) {
        return { ok: false, message: `${e instanceof Error ? e.message : String(e)} ${JSON.stringify((e as { details?: unknown }).details ?? "")}` };
      }
    };
    cells[0] = verdictCell("wait", "building…");
    show();
    const control = await build(list[0]);
    if (!control.ok) {
      cells[0] = verdictCell("no", "couldn't build", control.message.replace(/^skip:/, "").slice(0, 160));
      for (let i = 1; i < list.length; i++) cells[i] = verdictCell("wait", "not run", "the honest buy must pass first");
      return show();
    }
    cells[0] = verdictCell("ok", "accepted", `built, not sent (${control.message})`);
    for (let i = 1; i < list.length; i++) {
      cells[i] = verdictCell("wait", "building…");
      show();
      const r = await build(list[i]);
      if (r.message.startsWith("skip:")) cells[i] = verdictCell("wait", "not run", r.message.slice(5));
      else if (r.ok) cells[i] = verdictCell("ok", "accepted", "this should not happen; please report it");
      else if (scriptRefusal(r.message)) cells[i] = verdictCell("no", "refused", `by a preprod node; ${await failingScript(list[i])}`);
      else cells[i] = verdictCell("wait", "couldn't build", r.message.slice(0, 160));
    }
    show();
  } catch (e) {
    status(`The attack run stopped: ${e instanceof Error ? e.message : e}`, "error");
  } finally {
    attacking = false;
    $<HTMLButtonElement>("attack-run").disabled = false;
  }
}

$("attack-run").addEventListener("click", () => void runAttacks());
renderAttackRows([
  { title: "Honest buy of 1 lot, then five attacks on the same auction", gain: "", cell: verdictCell("wait", "press Run") },
]);

$("network").textContent = network;
renderWallet();
updatePreview();
// Some wallets inject window.cardano after the page's script runs: look again for a few seconds.
let scans = 0;
const rescan = setInterval(() => (api || ++scans > 5 ? clearInterval(rescan) : renderWallet()), 2_000);
void refresh();
setInterval(tick, 1_000);
setInterval(refresh, 30_000);
