import { createBarrelImportGuardrail, createBaseConfig, globals } from "@turq/eslint-config";

export default createBaseConfig({
  ignores: [".output/**", ".wxt/**", "dist/**"],
  reactHooks: true,
  configs: [
    {
      files: ["**/*.{ts,tsx}"],
      languageOptions: {
        globals: {
          ...globals.browser,
          ...globals.webextensions,
        },
      },
    },
    createBarrelImportGuardrail({
      files: [
        "components/**/*.{ts,tsx}",
        "context/**/*.{ts,tsx}",
        "entrypoints/**/*.{ts,tsx}",
        "lib/**/*.{ts,tsx}",
      ],
    }),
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
  ],
});
