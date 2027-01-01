import { createBarrelImportGuardrail, createBaseConfig, globals } from "@turq/eslint-config";

export default createBaseConfig({
  reactHooks: true,
  configs: [
    {
      files: ["src/**/*.{ts,tsx}"],
      languageOptions: {
        globals: {
          ...globals.browser,
        },
      },
    },
    createBarrelImportGuardrail({
      files: ["src/**/*.{ts,tsx}"],
      ignores: [
        "src/**/__tests__/**",
        "src/**/*.test.{ts,tsx}",
        "src/testing/**",
        "src/test-utils/**",
      ],
    }),
    {
      files: [
        "src/**/*.mjs",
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
  ],
});
