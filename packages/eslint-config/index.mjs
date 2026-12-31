import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export { globals };

const BARREL_IMPORT_PATHS = [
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
];

export function createBarrelImportGuardrail({ files = ["src/**/*.{ts,tsx}"], ignores } = {}) {
  return {
    files,
    ...(ignores ? { ignores } : {}),
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: BARREL_IMPORT_PATHS,
        },
      ],
    },
  };
}

export function createBaseConfig({
  ignores = [],
  reactHooks: enableReactHooks = false,
  configs = [],
} = {}) {
  return defineConfig([
    globalIgnores([...new Set(["node_modules/**", ...ignores])]),
    js.configs.recommended,
    ...tseslint.configs.recommended,
    ...(enableReactHooks ? [reactHooks.configs.flat.recommended] : []),
    ...configs,
  ]);
}
