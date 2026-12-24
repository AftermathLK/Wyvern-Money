import type { NextConfig } from "next";
import { STATIC_PAGE_POLICY } from "./src/lib/http/csp";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // The icon is the only picture shown through next/image, already at its size: no resizing service to keep safe.
  images: { unoptimized: true },
  // `next dev` would print every Server Action's arguments, typed passwords included.
  logging: { serverFunctions: false },
  // Provider SDKs and native-ish deps stay as runtime requires (traced into standalone output).
  serverExternalPackages: ["postgres", "plaid", "snaptrade-typescript-sdk", "web-push", "node-cron", "yahoo-finance2", "imapflow"],
  experimental: {
    serverActions: {
      // CSV imports send up to 20k normalized rows (the raw file stays in the browser).
      bodySizeLimit: "8mb",
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The pages' own policy comes from src/proxy.ts, which files don't pass.
      { source: "/offline.html", headers: [{ key: "Content-Security-Policy", value: STATIC_PAGE_POLICY }] },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
