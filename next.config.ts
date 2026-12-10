import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";
// Vercel sets VERCEL_ENV at build time; Previews load the Vercel toolbar (vercel.live) for comments and feedback.
const isPreview = process.env.VERCEL_ENV === "preview";

const ipfsGatewayOrigin = new URL(process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL || "https://ipfs.filebase.io/ipfs/").origin;

/**
 * Content-Security-Policy for every route.
 * - Scripts: our own chunks, plus inline scripts. The app router streams its payload in inline <script> tags, and the
 *   pages are prerendered (a per-request nonce would make them dynamic). Wallet extensions (CIP-30) inject
 *   `window.cardano` from content scripts, which page CSP doesn't govern; `chrome-extension:` / `moz-extension:` cover
 *   wallets that inject a <script src> from their own bundle.
 * - Connections: our API, plus the third-party APIs the browser calls directly (ADA Handle lookups, cswap farmers).
 * - Images: token images in the pay flow come from token metadata (any https host); the history view limits itself
 *   to the IPFS gateway (src/containers/home/format.ts).
 */
const csp = (() => {
  const vercelLive = isPreview ? ["https://vercel.live"] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", "chrome-extension:", "moz-extension:", ...vercelLive, ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", ...vercelLive],
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com", ...vercelLive, ...(isPreview ? ["https://assets.vercel.com"] : [])],
    "img-src": ["'self'", "data:", "blob:", "https:", ipfsGatewayOrigin],
    "connect-src": [
      "'self'",
      "https://api.handle.me",
      "https://api.cswap.trade",
      ...(isPreview ? ["https://vercel.live", "wss://ws-us3.pusher.com"] : []),
      ...(isDev ? ["ws:"] : []),
    ],
    "frame-src": isPreview ? ["https://vercel.live"] : ["'none'"],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!isDev) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
})();

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // older browsers that ignore frame-ancestors: no framing (clickjacking a signing UI)
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `next dev` (16.5+) otherwise writes AGENTS.md (agent rules, upgrade reminders); the repo keeps none.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // `server-only` (src/db) is bundled rather than loaded from node_modules at runtime: bundled, server
  // code (Pages API routes included) gets its empty build, and client imports still fail the build.
  transpilePackages: ["server-only"],
  images: {
    unoptimized: true,
  },
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
};

export default nextConfig;
