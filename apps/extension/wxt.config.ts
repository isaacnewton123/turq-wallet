import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

const WALLET_CORE_WASM_PATH = path.resolve(
  __dirname,
  "../../packages/wallet-core/wasm/turq_crypto_bg.wasm",
);

const WALLET_UI_ASSETS_DIR = path.resolve(__dirname, "../../packages/wallet-ui/assets");

const BRAND_LOGO_FILES = [
  "brand/dark-mode-logo.png",
  "brand/dark-mode-logo-64.png",
  "brand/dark-mode-logo-64.avif",
  "brand/dark-mode-logo-128.avif",
  "brand/dark-mode-logo-64.webp",
  "brand/dark-mode-logo-128.webp",
  "brand/light-mode-logo.png",
  "brand/light-mode-logo-64.png",
  "brand/light-mode-logo-64.avif",
  "brand/light-mode-logo-128.avif",
  "brand/light-mode-logo-64.webp",
  "brand/light-mode-logo-128.webp",
] as const;

const WALLET_UI_PUBLIC_ASSETS = [
  ...BRAND_LOGO_FILES.map((relativeDest) => ({
    absoluteSrc: path.join(WALLET_UI_ASSETS_DIR, relativeDest),
    relativeDest,
  })),
  {
    absoluteSrc: path.join(WALLET_UI_ASSETS_DIR, "fonts/plus-jakarta-sans-400-normal.woff2"),
    relativeDest: "fonts/plus-jakarta-sans-400-normal.woff2",
  },
  {
    absoluteSrc: path.join(WALLET_UI_ASSETS_DIR, "fonts/jetbrains-mono-400-normal.woff2"),
    relativeDest: "fonts/jetbrains-mono-400-normal.woff2",
  },
] as const;

const turqWasmViteIgnorePlugin = {
  name: "turq-wasm-vite-ignore",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (id.endsWith("turq_crypto.js")) {
      return code.replace(
        "new URL('turq_crypto_bg.wasm', import.meta.url)",
        "new URL(/* @vite-ignore */ 'turq_crypto_bg.wasm', import.meta.url)",
      );
    }
    return null;
  },
};

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  targetBrowsers: ["chrome", "brave", "edge", "opera", "firefox"],
  vite: () => ({
    plugins: [tailwindcss(), turqWasmViteIgnorePlugin],
    worker: {
      format: "es",
      plugins: () => [turqWasmViteIgnorePlugin],
    },
  }),
  hooks: {
    "build:publicAssets": (_wxt, assets) => {
      assets.push(
        {
          absoluteSrc: WALLET_CORE_WASM_PATH,
          relativeDest: "wasm/turq_crypto_bg.wasm",
        },
        ...WALLET_UI_PUBLIC_ASSETS,
      );
    },
    "prepare:publicPaths": (_wxt, paths) => {
      paths.push(
        "wallet.html",
        "confirm.html",
        "inpage.js",
        "theme-init.js",
        "wasm/turq_crypto_bg.wasm",
        ...BRAND_LOGO_FILES,
        "fonts/plus-jakarta-sans-400-normal.woff2",
        "fonts/jetbrains-mono-400-normal.woff2",
      );
    },
  },
  manifest: ({ browser }) => ({
    name: "Turq Wallet",
    short_name: "Turq",
    description:
      "Post-quantum Stellar wallet with local ML-DSA-65 signing, classic account safety checks, and scoped AI assistant approvals.",
    homepage_url: "https://turqwallet.xyz",
    permissions: ["storage", "alarms", "tabs"],
    host_permissions: [
      "http://127.0.0.1/*",
      "http://localhost/*",
      "https://api.turqwallet.xyz/*",
      "https://turq-api.duckdns.org/*",
      "https://soroban-testnet.stellar.org/*",
      "https://horizon-testnet.stellar.org/*",
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none';",
    },
    web_accessible_resources: [
      {
        resources: ["inpage.js"],
        matches: ["http://*/*", "https://*/*"],
      },
    ],
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "extension@turqwallet.xyz",
              strict_min_version: "128.0",
              data_collection_permissions: {
                required: ["none"],
              },
            },
          },
        }
      : {}),
    ...(browser === "opera"
      ? {
          sidebar_action: {
            default_panel: "wallet.html",
            default_title: "Turq Wallet",
            default_icon: {
              "16": "icon/16.png",
              "32": "icon/32.png",
              "48": "icon/48.png",
              "128": "icon/128.png",
            },
          },
        }
      : {}),
  }),
});
