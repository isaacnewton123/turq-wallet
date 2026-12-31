import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { PULSE_SECURITY_HEADERS } from "./src/lib/security-headers";

const pulseRootDir = path.dirname(fileURLToPath(import.meta.url));
const walletUiAssetsDir = path.resolve(pulseRootDir, "../../packages/wallet-ui/assets");

const BRAND_LOGO_ASSETS = [
  { file: "brand/dark-mode-logo.png", contentType: "image/png" },
  { file: "brand/dark-mode-logo-64.png", contentType: "image/png" },
  { file: "brand/dark-mode-logo-64.avif", contentType: "image/avif" },
  { file: "brand/dark-mode-logo-128.avif", contentType: "image/avif" },
  { file: "brand/dark-mode-logo-64.webp", contentType: "image/webp" },
  { file: "brand/dark-mode-logo-128.webp", contentType: "image/webp" },
  { file: "brand/light-mode-logo.png", contentType: "image/png" },
  { file: "brand/light-mode-logo-64.png", contentType: "image/png" },
  { file: "brand/light-mode-logo-64.avif", contentType: "image/avif" },
  { file: "brand/light-mode-logo-128.avif", contentType: "image/avif" },
  { file: "brand/light-mode-logo-64.webp", contentType: "image/webp" },
  { file: "brand/light-mode-logo-128.webp", contentType: "image/webp" },
] as const;

const CANONICAL_STATIC_ASSETS = [
  ...BRAND_LOGO_ASSETS.map(({ file, contentType }) => ({
    src: path.join(walletUiAssetsDir, file),
    dest: file,
    contentType,
  })),
  {
    src: path.join(walletUiAssetsDir, "fonts/plus-jakarta-sans-400-normal.woff2"),
    dest: "fonts/plus-jakarta-sans-400-normal.woff2",
    contentType: "font/woff2",
  },
  {
    src: path.join(walletUiAssetsDir, "fonts/jetbrains-mono-400-normal.woff2"),
    dest: "fonts/jetbrains-mono-400-normal.woff2",
    contentType: "font/woff2",
  },
  {
    src: path.join(walletUiAssetsDir, "icons/icon.png"),
    dest: "icon.png",
    contentType: "image/png",
  },
  {
    src: path.join(walletUiAssetsDir, "icons/apple-icon.png"),
    dest: "apple-icon.png",
    contentType: "image/png",
  },
] as const;

const staticAssetsByUrl = new Map(
  CANONICAL_STATIC_ASSETS.map((asset) => [`/${asset.dest}`, asset]),
);

function turqWalletUiAssetsPlugin(): Plugin {
  return {
    name: "turq-wallet-ui-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split("?")[0];
        const asset = pathname ? staticAssetsByUrl.get(pathname) : undefined;
        if (!asset) {
          next();
          return;
        }
        res.setHeader("Content-Type", asset.contentType);
        res.end(fs.readFileSync(asset.src));
      });
    },
    generateBundle() {
      for (const asset of CANONICAL_STATIC_ASSETS) {
        this.emitFile({
          type: "asset",
          fileName: asset.dest,
          source: fs.readFileSync(asset.src),
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), turqWalletUiAssetsPlugin()],
  server: {
    port: 3200,
  },
  preview: {
    port: 3200,
    headers: {
      ...PULSE_SECURITY_HEADERS,
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
