import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The page talks to the chain through this dev server, which forwards to Blockfrost (or a
// Blockfrost-compatible URL such as Demeter's) when BLOCKFROST is set, else to Koios. Keys are
// added here and never reach the browser; Koios also needs the proxy because its public API
// answers the CORS preflight but leaves the CORS header off the response itself.
function upstream(env: Record<string, string>, network: string): { name: "blockfrost" | "koios"; proxy: ProxyOptions } {
  const blockfrost = (env.BLOCKFROST || "").trim();
  if (blockfrost) {
    const isUrl = /^https?:\/\//.test(blockfrost);
    const url = new URL(isUrl ? blockfrost : `https://cardano-${network}.blockfrost.io/api/v0`);
    return {
      name: "blockfrost",
      proxy: {
        target: url.origin,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/chain/, url.pathname.replace(/\/$/, "")),
        configure: (proxy) => proxy.on("proxyReq", (req) => (isUrl ? undefined : req.setHeader("project_id", blockfrost))),
      },
    };
  }
  const token = (env.KOIOS_TOKEN || "").trim();
  return {
    name: "koios",
    proxy: {
      target: `https://${network}.koios.rest`,
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/chain/, "/api/v1"),
      configure: (proxy) =>
        proxy.on("proxyReq", (req) => (token ? req.setHeader("authorization", `Bearer ${token}`) : req.removeHeader("authorization"))),
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const chain = upstream(env, env.VITE_NETWORK || "preprod");
  return {
    // MeshJS's serialisation libraries expect Node's Buffer and friends.
    plugins: [nodePolyfills()],
    // The page imports ../off-chain/src directly; resolve its packages from here so there is one copy.
    resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
    define: { __CHAIN_PROVIDER__: JSON.stringify(chain.name) },
    server: { fs: { allow: [".."] }, proxy: { "/chain": chain.proxy } },
    build: { target: "es2022" },
  };
});
