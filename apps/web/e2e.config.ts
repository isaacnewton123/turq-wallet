import { defineConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { turqService } from "./tests/support/turq-service";
import { registerWebEngine } from "./tests/support/web-engine";

const ci = !["", "0", "false"].includes(process.env.CI?.trim().toLowerCase() ?? "");
const useProdBuild = ci || process.env.E2E_USE_PROD_BUILD === "1";
const webEngine = web();
registerWebEngine(webEngine);

export default defineConfig({
  projectId: "turq-wallet-web",
  tests: "tests/**/*.e2e.ts",
  workers: 2,
  timeout: 90_000,
  assertionTimeout: 20_000,
  services: { turq: turqService },
  credentials: {
    vault: {
      username: "turq-local-owner",
      password: process.env.TURQ_TEST_VAULT_PASSWORD ?? "QuantumVault#2026",
    },
    restoredVault: {
      username: "turq-restored-owner",
      password: process.env.TURQ_TEST_RESTORED_PASSWORD ?? "RestoredPass#2026",
    },
  },
  targets: [
    {
      name: "web",
      engine: webEngine,
      app: {
        url: "http://localhost:3100",
        command: {
          executable: "node",
          args: ["node_modules/next/dist/bin/next", useProdBuild ? "start" : "dev", "-p", "3100"],
          startupTimeout: 120_000,
          log: ".e2e/logs/next.log",
          reuseExisting: !useProdBuild,
        },
      },
    },
  ],
});
