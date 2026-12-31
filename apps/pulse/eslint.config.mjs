import { createBarrelImportGuardrail, createBaseConfig, globals } from "@turq/eslint-config";

export default createBaseConfig({
  ignores: ["dist/**"],
  reactHooks: true,
  configs: [
    {
      files: ["**/*.{ts,tsx}", "public/**/*.js"],
      languageOptions: {
        globals: {
          ...globals.browser,
        },
      },
    },
    createBarrelImportGuardrail({
      files: ["src/**/*.{ts,tsx}"],
      ignores: ["src/**/__tests__/**", "src/**/*.test.{ts,tsx}"],
    }),
    {
      files: ["*.config.{js,mjs}"],
      languageOptions: {
        globals: {
          ...globals.node,
        },
      },
    },
  ],
});
