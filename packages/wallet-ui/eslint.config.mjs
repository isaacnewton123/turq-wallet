import { createBaseConfig, globals } from "@turq/eslint-config";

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
