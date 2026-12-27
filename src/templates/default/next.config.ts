import type { NextConfig } from "next";
import securityHeaders from "../security-headers.cjs";

const nextConfig: NextConfig = {
  // Produces a self-contained `.next/standalone` build (minimal
  // node_modules, no full monorepo copy needed) — what the Dockerfile
  // (see the "Deploy: Dockerfile and compose" doc) is built around.
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders(),
      },
      {
        // SEP-1 (#1462): stellar.toml must be fetchable cross-origin
        // (wallets and anchors read it from any origin) and served as
        // plain text. This rule adds to the /:path* rule above — Next.js
        // merges matching rules in order, and neither of these keys
        // appears in securityHeaders(), so nothing is overridden.
        source: "/.well-known/stellar.toml",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Content-Type", value: "text/plain" },
        ],
      },
    ];
  },
  images: {
    // Serve modern, smaller formats to browsers that support them —
    // next/image negotiates via Accept headers and falls back to the
    // original format automatically, so this is a safe default.
    formats: ["image/avif", "image/webp"],
  },
};

export default nextConfig;
