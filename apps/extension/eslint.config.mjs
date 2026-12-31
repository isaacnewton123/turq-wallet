import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([".output/**", ".wxt/**", "dist/**", "node_modules/**"]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webextensions,
      },
    },
  },
  {
    files: [
      "components/**/*.{ts,tsx}",
      "context/**/*.{ts,tsx}",
      "entrypoints/**/*.{ts,tsx}",
      "lib/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@turq/wallet-core",
              message:
                "Import from a granular @turq/wallet-core/* subpath (e.g. @turq/wallet-core/stroops-format, @turq/wallet-core/api-client, @turq/wallet-core/types) to avoid pulling heavy SDK dependencies into startup bundles.",
            },
            {
              name: "@turq/wallet-ui",
              message:
                "Import from a granular @turq/wallet-ui/* subpath (e.g. @turq/wallet-ui/wallet-shell, @turq/wallet-ui/views/portfolio-view) to preserve route and modal code-splitting.",
            },
            {
              name: "@turq/wallet-ui/context/wallet-context",
              importNames: ["useWallet"],
              message:
                "Use split wallet hooks (useWalletAuth, useWalletData, useWalletUi, useWalletActions) instead of monolithic useWallet.",
            },
            {
              name: "@turq/wallet-ui/context/platform-adapter",
              importNames: ["usePlatformAdapter"],
              message:
                "Use split platform hooks (usePlatformServices, usePlatformNavigation) instead of monolithic usePlatformAdapter.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["scripts/**/*.{js,mjs}", "*.config.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.webextensions,
      },
    },
  },
]);
