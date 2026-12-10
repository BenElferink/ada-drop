import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.unit.test.ts"],
    exclude: ["src/**/*.testnet.test.ts", "node_modules"],
    // PGlite suites boot a database in beforeAll and the planner tests are CPU-heavy: under load (a parallel build,
    // other worktrees) the 10 s / 5 s defaults flaked. Wider limits plus half the cores keep the suite reliable.
    hookTimeout: 120_000,
    testTimeout: 60_000,
    maxWorkers: "50%",
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // The real module throws outside React Server bundles; tests run server code directly.
      "server-only": path.resolve(import.meta.dirname, "./src/db/testing/server-only-stub.ts"),
    },
  },
});
