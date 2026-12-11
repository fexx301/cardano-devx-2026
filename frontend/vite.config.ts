import { defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const network = env.VITE_NETWORK || "preprod";
  const koiosToken = env.KOIOS_TOKEN || "";
  return {
    // MeshJS's serialisation libraries expect Node's Buffer and friends.
    plugins: [nodePolyfills()],
    // The page imports ../off-chain/src directly; resolve its packages from here so there is one copy.
    resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
    server: {
      fs: { allow: [".."] },
      proxy: {
        // Koios answers the CORS preflight but not the request itself, so the page reaches it
        // through this server. A token, if set, is added here and never reaches the browser.
        "/koios": {
          target: `https://${network}.koios.rest`,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/koios/, "/api/v1"),
          configure: (proxy) =>
            proxy.on("proxyReq", (req) => {
              if (koiosToken) req.setHeader("authorization", `Bearer ${koiosToken}`);
              else req.removeHeader("authorization");
            }),
        },
      },
    },
    build: { target: "es2022" },
  };
});
