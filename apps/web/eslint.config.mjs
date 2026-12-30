import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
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
                "Import from a granular @turq/wallet-core/* subpath (e.g. @turq/wallet-core/stroops-format, @turq/wallet-core/api-client, @turq/wallet-core/types) to avoid pulling heavy SDK dependencies into startup bundles.",
            },
            {
              name: "@turq/wallet-ui",
              message:
                "Import from a granular @turq/wallet-ui/* subpath (e.g. @turq/wallet-ui/wallet-shell, @turq/wallet-ui/views/portfolio-view) to preserve route and modal code-splitting.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".e2e/**",
  ]),
]);

export default eslintConfig;
