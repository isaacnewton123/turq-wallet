import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["node_modules/**"]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/index.ts",
      "src/context/wallet-context.tsx",
      "src/context/platform-adapter.tsx",
      "src/**/__tests__/**",
      "src/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "context/wallet-context$",
              importNames: ["useWallet"],
              message:
                "Use split wallet hooks (useWalletAuth, useWalletData, useWalletUi, useWalletActions) instead of monolithic useWallet.",
            },
            {
              regex: "context/platform-adapter$",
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
    files: [
      "src/**/__tests__/**/*.{ts,tsx}",
      "src/test-utils/**/*.{ts,tsx}",
      "*.config.{js,mjs,ts}",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
]);
