import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { defineService } from "e2e";
import { startMockStellarTestnet } from "../../scripts/mock-stellar-testnet.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const SERVER_BIN =
  process.env.TURQ_SERVER_BIN ||
  path.join(
    REPO_ROOT,
    "target",
    "debug",
    process.platform === "win32" ? "turq-server.exe" : "turq-server",
  );
const WASM_ARTIFACTS_DIR = path.join(REPO_ROOT, "target", "wasm32v1-none", "release");

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServerHealth(apiUrl: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new Error("Aborted while waiting for turq-server health check");
    }
    try {
      const res = await fetch(`${apiUrl}/api/v1/health`, { signal });
      if (res.ok) {
        return;
      }
    } catch {
      // Wait for socket bind.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`turq-server at ${apiUrl} did not become healthy in time`);
}

function stopProcess(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) {
        proc.kill("SIGKILL");
      }
      resolve();
    }, 3_000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill();
  });
}

export const turqService = defineService({
  startupTimeout: 180_000,
  shutdownTimeout: 15_000,
  async *start({ signal }) {
    if (!fs.existsSync(SERVER_BIN)) {
      const build = spawnSync("cargo", ["build", "-p", "turq-server", "-j", "2"], {
        cwd: REPO_ROOT,
        stdio: "inherit",
      });
      if (build.status !== 0) {
        throw new Error("Failed building turq-server binary for e2e tests");
      }
    }

    const mockStellar = await startMockStellarTestnet({ port: 0, host: "127.0.0.1" });
    let serverProc: ChildProcess | undefined;
    let tmpDir: string | undefined;

    try {
      const serverPort = await getFreePort();
      const apiUrl = `http://127.0.0.1:${serverPort}`;
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-e2e-"));

      serverProc = spawn(SERVER_BIN, [], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          TURQ_BIND_ADDR: `127.0.0.1:${serverPort}`,
          TURQ_DB_PATH: path.join(tmpDir, "turq-e2e.db"),
          TURQ_RELAYER_KEY_PATH: path.join(tmpDir, "relayer.key"),
          TURQ_WALLET_WEB_URL: "http://localhost:3100",
          STELLAR_RPC_URL: mockStellar.rpcUrl,
          STELLAR_HORIZON_URL: mockStellar.baseUrl,
          STELLAR_FRIENDBOT_URL: mockStellar.friendbotUrl,
          TURQ_WASM_ARTIFACTS_DIR: WASM_ARTIFACTS_DIR,
          TURQ_FUND_COOLDOWN_SECS: "0",
          TURQ_DEPLOY_IP_HOURLY_LIMIT: "200",
          TURQ_DEPLOY_GLOBAL_HOURLY_LIMIT: "400",
          TURQ_FUND_IP_HOURLY_LIMIT: "200",
          TURQ_FUND_GLOBAL_HOURLY_LIMIT: "400",
          TURQ_SPONSOR_IP_HOURLY_LIMIT: "400",
          TURQ_SPONSOR_WALLET_HOURLY_LIMIT: "400",
          TURQ_SPONSOR_GLOBAL_HOURLY_LIMIT: "1000",
          TURQ_PAIRING_IP_HOURLY_LIMIT: "200",
          TURQ_PAIRING_GLOBAL_HOURLY_LIMIT: "400",
        },
        stdio: "pipe",
      });

      await waitForServerHealth(apiUrl, signal);

      yield {
        apiUrl,
        rpcUrl: mockStellar.rpcUrl,
        exposedClassicG: mockStellar.exposedClassicG,
        corpIssuerG: mockStellar.corpIssuerG,
        resetLedger: () => {
          mockStellar.resetLedgerForTesting();
        },
      };
    } finally {
      await stopProcess(serverProc);
      await mockStellar.close();
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  },
});
