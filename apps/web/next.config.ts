import path from "node:path";
import type { NextConfig } from "next";
import {
  UNIVERSAL_BASELINE_SECURITY_HEADERS,
  toSecurityHeaderEntries,
} from "@turq/wallet-core/security-headers";

const nextConfig: NextConfig = {
  transpilePackages: ["@turq/wallet-core", "@turq/wallet-ui"],
  images: {
    formats: ["image/avif", "image/webp"],
  },
  turbopack: {
    root: path.resolve(__dirname, "../.."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: toSecurityHeaderEntries(UNIVERSAL_BASELINE_SECURITY_HEADERS),
      },
    ];
  },
};

export default nextConfig;
