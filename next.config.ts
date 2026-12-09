import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // `next dev` (16.5+) otherwise writes AGENTS.md (agent rules, upgrade reminders); the repo keeps none.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // `server-only` (src/db) is bundled rather than loaded from node_modules at runtime: bundled, server
  // code (Pages API routes included) gets its empty build, and client imports still fail the build.
  transpilePackages: ["server-only"],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
