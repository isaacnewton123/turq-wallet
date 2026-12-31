#!/usr/bin/env node
/**
 * Stages canonical brand logos and shared app icons from `@turq/wallet-ui`
 * into `apps/web/public/brand/` and `apps/web/src/app/` before `next dev` / `next build`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRAND_LOGO_PRIMARY_ASSETS,
  SHARED_APP_ICONS,
  resolveWalletUiAssetPath,
} from "@turq/wallet-ui/asset-manifest";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(scriptsDir, "..");

const ASSET_MAPPINGS = [
  ...BRAND_LOGO_PRIMARY_ASSETS.map((asset) => ({
    src: resolveWalletUiAssetPath(asset.path),
    dest: path.join(webDir, "public", asset.path),
  })),
  {
    src: resolveWalletUiAssetPath(SHARED_APP_ICONS.appleIcon.path),
    dest: path.join(webDir, "src/app", SHARED_APP_ICONS.appleIcon.publicPath),
  },
];

for (const { src, dest } of ASSET_MAPPINGS) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}
