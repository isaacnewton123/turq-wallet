import { createBarrelImportGuardrail } from "@turq/eslint-config";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  createBarrelImportGuardrail({
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/__tests__/**", "src/**/*.test.{ts,tsx}"],
  }),
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", ".e2e/**"]),
]);

export default eslintConfig;
