import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";

export default defineConfig([
  globalIgnores([
    "apps/**",
    "packages/**",
    "contracts/**",
    "crates/**",
    "mintlify/**",
    "node_modules/**",
  ]),
  {
    files: ["scripts/**/*.{js,mjs}", "eslint.config.mjs"],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
]);
