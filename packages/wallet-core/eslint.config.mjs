import { createBaseConfig, globals } from "@turq/eslint-config";

export default createBaseConfig({
  ignores: ["wasm/**"],
  configs: [
    {
      files: ["src/**/*.ts"],
      languageOptions: {
        globals: {
          ...globals.browser,
          ...globals.worker,
        },
      },
    },
    {
      files: ["src/**/__tests__/**/*.ts", "*.config.{js,mjs,ts}"],
      languageOptions: {
        globals: {
          ...globals.node,
        },
      },
    },
  ],
});
