import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// MeshJS's serialisation libraries expect Node's Buffer and friends.
export default defineConfig({
  plugins: [nodePolyfills()],
  // The page imports ../off-chain/src directly; resolve its packages from here so there is one copy.
  resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
  server: { fs: { allow: [".."] } },
  build: { target: "es2022" },
});
