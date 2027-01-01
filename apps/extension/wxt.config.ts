import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import {
  BRAND_LOGO_ASSETS,
  FONT_ASSETS,
  resolveWalletUiAssetPath,
} from "@turq/wallet-ui/asset-manifest";
import { THEME_STORAGE_KEY, buildThemeInitScript } from "@turq/wallet-ui/theme-bootstrap";
import { defineConfig } from "wxt";

const WALLET_CORE_WASM_PATH = path.resolve(
  __dirname,
  "../../packages/wallet-core/wasm/turq_crypto_bg.wasm",
);

const WALLET_UI_PUBLIC_ASSET_ENTRIES = [...BRAND_LOGO_ASSETS, ...FONT_ASSETS] as const;

const WALLET_UI_PUBLIC_ASSET_PATHS = WALLET_UI_PUBLIC_ASSET_ENTRIES.map((asset) => asset.path);

const WALLET_UI_PUBLIC_ASSETS = WALLET_UI_PUBLIC_ASSET_ENTRIES.map((asset) => ({
  absoluteSrc: resolveWalletUiAssetPath(asset.path),
  relativeDest: asset.path,
}));

const EXTENSION_PAGES_CSP_BASE_DIRECTIVES = [
  "script-src 'self' 'wasm-unsafe-eval'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "worker-src 'self'",
] as const;

const EXTENSION_PAGES_CSP_MV3_DIRECTIVES = [
  ...EXTENSION_PAGES_CSP_BASE_DIRECTIVES,
  "require-trusted-types-for 'script'",
  "trusted-types turq-worker",
] as const;

const EXTENSION_PAGES_CSP_MV2 = `${EXTENSION_PAGES_CSP_BASE_DIRECTIVES.join("; ")};`;
const EXTENSION_PAGES_CSP_MV3 = `${EXTENSION_PAGES_CSP_MV3_DIRECTIVES.join("; ")};`;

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
        {
          relativeDest: "theme-init.js",
          contents: buildThemeInitScript({
            storageKey: THEME_STORAGE_KEY,
            includeExtensionStorage: true,
          }),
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
        ...WALLET_UI_PUBLIC_ASSET_PATHS,
      );
    },
  },
  manifest: ({ browser, manifestVersion }) => ({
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
      extension_pages: manifestVersion === 3 ? EXTENSION_PAGES_CSP_MV3 : EXTENSION_PAGES_CSP_MV2,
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
