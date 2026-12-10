import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";
// Vercel sets VERCEL_ENV at build time; Previews load the Vercel toolbar (vercel.live) for comments and feedback.
const isPreview = process.env.VERCEL_ENV === "preview";

/**
 * Content-Security-Policy for every route.
 * - Scripts: our own chunks, plus inline scripts. The app router streams its payload in inline <script> tags, and the
 *   pages are prerendered (a per-request nonce would make them dynamic). Wallet extensions (CIP-30) inject
 *   `window.cardano` from content scripts, which page CSP doesn't govern; `chrome-extension:` / `moz-extension:` cover
 *   wallets that inject a <script src> from their own bundle. No inline event handlers (`script-src-attr 'none'`).
 * - Framing: only Eternl, whose web and mobile dApp browsers embed dApps in an iframe and connect through Weld's
 *   Eternl DApp Connector Bridge (a postMessage from the parent frame). Anyone else framing the signing UI is refused.
 * - Wallets: Weld 0.7.0 loads no remote scripts, frames, workers or APIs; every wallet, `nufiSnap` (MetaMask) included,
 *   is a CIP-30 object an extension puts on `window.cardano`. Adding NuFi's dApp SDK (a nu.fi widget iframe) would need
 *   its origins in frame-src and connect-src.
 * - Connections: our API, plus the third-party APIs the browser calls directly (ADA Handle lookups, cswap farmers).
 * - Images: token images in the pay flow come from token metadata (any https host); the history view limits itself
 *   to the IPFS gateway (src/containers/home/format.ts).
 */
const csp = (() => {
  const vercelLive = isPreview ? ["https://vercel.live"] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", "chrome-extension:", "moz-extension:", ...vercelLive, ...(isDev ? ["'unsafe-eval'"] : [])],
    "script-src-attr": ["'none'"],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", ...vercelLive],
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com", ...vercelLive, ...(isPreview ? ["https://assets.vercel.com"] : [])],
    "img-src": ["'self'", "data:", "blob:", "https:"],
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
    "frame-ancestors": ["'self'", "https://eternl.io", "https://*.eternl.io"],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!isDev) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
})();

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // No X-Frame-Options: it can't name Eternl's origins, and frame-ancestors above supersedes it in every current browser.
  // A cross-origin page that opens this one (window.open) gets no handle to it, so it can't post a fake wallet to the
  // Eternl bridge; popups this page opens (wallet sign-in or web-wallet flows) keep theirs.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `next dev` (16.5+) otherwise writes its own agent rules and upgrade reminders into AGENTS.md, which holds this repo's rules.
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
