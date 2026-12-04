import { defineConfig } from "vitest/config";
import path from "node:path";
import { readTestnetEnv } from "./scripts/testnetEnv";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.testnet.test.ts"],
    testTimeout: 900_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    // .env / .env.local from the main checkout and this dir (shell env wins), e.g. PREPROD_TEST_WALLET_MNEMONIC
    env: readTestnetEnv(__dirname),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@odigos/ui-kit": path.resolve(__dirname, "./src/odigos-ui-kit"),
      // As in vitest.config.ts: tests run server code directly.
      "server-only": path.resolve(__dirname, "./src/db/testing/server-only-stub.ts"),
    },
  },
});
