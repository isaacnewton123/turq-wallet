import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

export const WALLET_UI_ASSETS_DIR = path.resolve(moduleDir, "../assets");

export function resolveWalletUiAssetPath(relativePath) {
  return path.join(WALLET_UI_ASSETS_DIR, relativePath);
}

export const BRAND_LOGO_PRIMARY_ASSETS = Object.freeze([
  Object.freeze({
    theme: "dark",
    path: "brand/dark-mode-logo.png",
    contentType: "image/png",
  }),
  Object.freeze({
    theme: "light",
    path: "brand/light-mode-logo.png",
    contentType: "image/png",
  }),
]);

export const BRAND_LOGO_ASSETS = Object.freeze([
  Object.freeze({ path: "brand/dark-mode-logo.png", contentType: "image/png" }),
  Object.freeze({ path: "brand/dark-mode-logo-64.png", contentType: "image/png" }),
  Object.freeze({ path: "brand/dark-mode-logo-64.avif", contentType: "image/avif" }),
  Object.freeze({ path: "brand/dark-mode-logo-128.avif", contentType: "image/avif" }),
  Object.freeze({ path: "brand/dark-mode-logo-64.webp", contentType: "image/webp" }),
  Object.freeze({ path: "brand/dark-mode-logo-128.webp", contentType: "image/webp" }),
  Object.freeze({ path: "brand/light-mode-logo.png", contentType: "image/png" }),
  Object.freeze({ path: "brand/light-mode-logo-64.png", contentType: "image/png" }),
  Object.freeze({ path: "brand/light-mode-logo-64.avif", contentType: "image/avif" }),
  Object.freeze({ path: "brand/light-mode-logo-128.avif", contentType: "image/avif" }),
  Object.freeze({ path: "brand/light-mode-logo-64.webp", contentType: "image/webp" }),
  Object.freeze({ path: "brand/light-mode-logo-128.webp", contentType: "image/webp" }),
]);

export const FONT_ASSETS = Object.freeze([
  Object.freeze({
    path: "fonts/plus-jakarta-sans-400-normal.woff2",
    contentType: "font/woff2",
  }),
  Object.freeze({
    path: "fonts/jetbrains-mono-400-normal.woff2",
    contentType: "font/woff2",
  }),
]);

export const SHARED_APP_ICONS = Object.freeze({
  icon: Object.freeze({
    path: "icons/icon.png",
    publicPath: "icon.png",
    contentType: "image/png",
  }),
  appleIcon: Object.freeze({
    path: "icons/apple-icon.png",
    publicPath: "apple-icon.png",
    contentType: "image/png",
  }),
});

export const APP_ICON_ASSETS = Object.freeze([SHARED_APP_ICONS.icon, SHARED_APP_ICONS.appleIcon]);
