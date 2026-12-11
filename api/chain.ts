// The hosted page's chain relay. vercel.json rewrites /chain/* here; the key is added on the server, so it never
// reaches the browser or the repo. BLOCKFROST (a Vercel environment variable) is a Blockfrost-compatible URL such as
// Demeter's, or a Blockfrost project id; without it, requests go to Koios's keyless API. Mirrors frontend/vite.config.ts,
// which reads the same variable at build time to pick the page's provider.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const NETWORK = env.VITE_NETWORK || "preprod";

function upstream(path: string): { url: string; headers: Record<string, string> } {
  const key = (env.BLOCKFROST || "").trim();
  if (/^https?:\/\//.test(key)) return { url: `${key.replace(/\/$/, "")}/${path}`, headers: {} };
  if (key) return { url: `https://cardano-${NETWORK}.blockfrost.io/api/v0/${path}`, headers: { project_id: key } };
  return { url: `https://${NETWORK}.koios.rest/api/v1/${path}`, headers: {} };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function relay(req: Request): Promise<Response> {
  const incoming = new URL(req.url);
  const path = (incoming.searchParams.get("p") || "").replace(/^\/+/, "");
  // Blockfrost and Koios paths are bech32, hex and words; no "%", so an encoded "%2e%2e" cannot climb the path.
  if (!/^[\w\-./]*$/.test(path) || path.includes("..")) return json(400, { error: "bad chain path" });
  incoming.searchParams.delete("p");
  const { url, headers } = upstream(path);
  const type = req.headers.get("content-type");
  if (type) headers["content-type"] = type;
  const query = incoming.searchParams.toString();
  const res = await fetch(query ? `${url}?${query}` : url, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
  }).catch(() => null);
  // Never echo the upstream URL: a Demeter URL carries the key in its host name.
  if (!res) return json(502, { error: "the chain provider is unreachable" });
  return new Response(res.body, {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") || "application/json", "cache-control": "no-store" },
  });
}

export const GET = relay;
export const POST = relay;
