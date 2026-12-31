import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["dist/**", "node_modules/**"]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ["**/*.{ts,tsx}", "public/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/__tests__/**", "src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@turq/wallet-core",
              message:
                "Import from a granular @turq/wallet-core/* subpath (e.g. @turq/wallet-core/stroops-format, @turq/wallet-core/turq-connect) to avoid pulling heavy SDK dependencies into startup bundles.",
            },
            {
              name: "@turq/wallet-ui",
              message:
                "Import from a granular @turq/wallet-ui/* subpath to preserve code-splitting.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["*.config.{js,mjs}"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
]);
