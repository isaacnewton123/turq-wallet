#!/usr/bin/env node
/**
 * Stages canonical brand logos and shared app icons from `@turq/wallet-ui`
 * into `apps/web/public/brand/` and `apps/web/src/app/` before `next dev` / `next build`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(scriptsDir, "..");
const walletUiAssetsDir = path.resolve(webDir, "../../packages/wallet-ui/assets");

const ASSET_MAPPINGS = [
  {
    src: path.join(walletUiAssetsDir, "brand/dark-mode-logo.png"),
    dest: path.join(webDir, "public/brand/dark-mode-logo.png"),
  },
  {
    src: path.join(walletUiAssetsDir, "brand/light-mode-logo.png"),
    dest: path.join(webDir, "public/brand/light-mode-logo.png"),
  },
  {
    src: path.join(walletUiAssetsDir, "icons/icon0.svg"),
    dest: path.join(webDir, "src/app/icon0.svg"),
  },
  {
    src: path.join(walletUiAssetsDir, "icons/apple-icon.png"),
    dest: path.join(webDir, "src/app/apple-icon.png"),
  },
];

for (const { src, dest } of ASSET_MAPPINGS) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}
