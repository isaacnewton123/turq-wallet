import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_ICON_ASSETS,
  BRAND_LOGO_ASSETS,
  BRAND_LOGO_PRIMARY_ASSETS,
  FONT_ASSETS,
  SHARED_APP_ICONS,
  WALLET_UI_ASSETS_DIR,
  resolveWalletUiAssetPath,
} from "../../asset-manifest.mjs";

describe("wallet-ui asset manifest", () => {
  it("lists all 12 canonical brand logo variants with expected MIME types", () => {
    expect(BRAND_LOGO_ASSETS).toHaveLength(12);
    expect(BRAND_LOGO_ASSETS).toEqual([
      { path: "brand/dark-mode-logo.png", contentType: "image/png" },
      { path: "brand/dark-mode-logo-64.png", contentType: "image/png" },
      { path: "brand/dark-mode-logo-64.avif", contentType: "image/avif" },
      { path: "brand/dark-mode-logo-128.avif", contentType: "image/avif" },
      { path: "brand/dark-mode-logo-64.webp", contentType: "image/webp" },
      { path: "brand/dark-mode-logo-128.webp", contentType: "image/webp" },
      { path: "brand/light-mode-logo.png", contentType: "image/png" },
      { path: "brand/light-mode-logo-64.png", contentType: "image/png" },
      { path: "brand/light-mode-logo-64.avif", contentType: "image/avif" },
      { path: "brand/light-mode-logo-128.avif", contentType: "image/avif" },
      { path: "brand/light-mode-logo-64.webp", contentType: "image/webp" },
      { path: "brand/light-mode-logo-128.webp", contentType: "image/webp" },
    ]);
  });

  it("lists the primary dark and light brand PNG assets", () => {
    expect(BRAND_LOGO_PRIMARY_ASSETS).toEqual([
      { theme: "dark", path: "brand/dark-mode-logo.png", contentType: "image/png" },
      { theme: "light", path: "brand/light-mode-logo.png", contentType: "image/png" },
    ]);
  });

  it("lists the 2 variable font files and 2 shared app icons", () => {
    expect(FONT_ASSETS).toEqual([
      { path: "fonts/plus-jakarta-sans-400-normal.woff2", contentType: "font/woff2" },
      { path: "fonts/jetbrains-mono-400-normal.woff2", contentType: "font/woff2" },
    ]);

    expect(SHARED_APP_ICONS).toEqual({
      icon: { path: "icons/icon.png", publicPath: "icon.png", contentType: "image/png" },
      appleIcon: {
        path: "icons/apple-icon.png",
        publicPath: "apple-icon.png",
        contentType: "image/png",
      },
    });
    expect(APP_ICON_ASSETS).toEqual([SHARED_APP_ICONS.icon, SHARED_APP_ICONS.appleIcon]);
  });

  it("resolves every manifest entry to an existing file under packages/wallet-ui/assets", () => {
    expect(path.isAbsolute(WALLET_UI_ASSETS_DIR)).toBe(true);
    expect(WALLET_UI_ASSETS_DIR.endsWith(path.join("packages", "wallet-ui", "assets"))).toBe(true);

    for (const asset of [...BRAND_LOGO_ASSETS, ...FONT_ASSETS, ...APP_ICON_ASSETS]) {
      const resolved = resolveWalletUiAssetPath(asset.path);
      expect(resolved.startsWith(WALLET_UI_ASSETS_DIR)).toBe(true);
      expect(existsSync(resolved), `Expected ${resolved} to exist`).toBe(true);
    }
  });
});
