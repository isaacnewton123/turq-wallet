import fs from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import {
  APP_ICON_ASSETS,
  BRAND_LOGO_ASSETS,
  FONT_ASSETS,
  resolveWalletUiAssetPath,
} from "@turq/wallet-ui/asset-manifest";
import { buildThemeInitScript } from "@turq/wallet-ui/theme-bootstrap";
import { defineConfig, type Plugin } from "vite";
import { PULSE_SECURITY_HEADERS } from "./src/lib/security-headers";

const PULSE_THEME_INIT_SCRIPT = buildThemeInitScript({ storageKey: "turq_pulse_theme" });
const PULSE_THEME_INIT_DEST = "theme-init.js";
const PULSE_THEME_INIT_CONTENT_TYPE = "application/javascript; charset=utf-8";

const CANONICAL_STATIC_ASSETS = [
  ...BRAND_LOGO_ASSETS.map(({ path: assetPath, contentType }) => ({
    src: resolveWalletUiAssetPath(assetPath),
    dest: assetPath,
    contentType,
  })),
  ...FONT_ASSETS.map(({ path: assetPath, contentType }) => ({
    src: resolveWalletUiAssetPath(assetPath),
    dest: assetPath,
    contentType,
  })),
  ...APP_ICON_ASSETS.map(({ path: assetPath, publicPath, contentType }) => ({
    src: resolveWalletUiAssetPath(assetPath),
    dest: publicPath,
    contentType,
  })),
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
        if (pathname === `/${PULSE_THEME_INIT_DEST}`) {
          res.setHeader("Content-Type", PULSE_THEME_INIT_CONTENT_TYPE);
          res.end(PULSE_THEME_INIT_SCRIPT);
          return;
        }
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
      this.emitFile({
        type: "asset",
        fileName: PULSE_THEME_INIT_DEST,
        source: PULSE_THEME_INIT_SCRIPT,
      });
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
