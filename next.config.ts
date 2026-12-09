import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // `next dev` (16.5+) otherwise writes AGENTS.md (agent rules, upgrade reminders); the repo keeps none.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Bundled (not left to Node at runtime) so the server-only alias below applies.
  transpilePackages: ["server-only"],
  images: {
    unoptimized: true,
  },
  turbopack: {
    resolveAlias: {
      // `server-only` (src/db) resolves to its empty build only under the App Router's react-server
      // condition; Pages API routes would load the throwing build. Server bundles get the empty module.
      // Browser bundles keep the real one, so importing it from client code still fails.
      "server-only": { node: "./node_modules/server-only/empty.js" },
    },
  },
};

export default nextConfig;
