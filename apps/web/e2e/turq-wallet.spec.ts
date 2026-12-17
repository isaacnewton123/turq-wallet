import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { NATIVE_XLM_SAC_TESTNET, startMockStellarTestnet } from "./mock-stellar-testnet.mjs";

const REPO_ROOT = path.resolve(process.cwd(), "../..");
const SERVER_BIN = path.join(
  REPO_ROOT,
  "target",
  "debug",
  process.platform === "win32" ? "turq-server.exe" : "turq-server",
);
const WASM_ARTIFACTS_DIR = path.join(REPO_ROOT, "target", "wasm32v1-none", "release");

async function getFreePort() {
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

async function waitForServerHealth(apiUrl: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiUrl}/api/v1/health`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Wait for server socket bind
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`turq-server at ${apiUrl} did not become healthy in time`);
}

async function mcpJsonRpc(
  mcpUrl: string,
  bearerToken: string,
  sessionId: string | null,
  payload: Record<string, unknown>,
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${bearerToken}`,
  };
  if (sessionId) {
    headers["mcp-session-id"] = sessionId;
  }

  const resp = await fetch(mcpUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const nextSessionId = resp.headers.get("mcp-session-id") || sessionId;
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`MCP HTTP ${resp.status}: ${text}`);
  }
  if (!text.trim()) {
    return { sessionId: nextSessionId, data: null };
  }

  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const parsed = dataLines.length > 0 ? JSON.parse(dataLines[dataLines.length - 1]) : null;
    return { sessionId: nextSessionId, data: parsed };
  }

  return { sessionId: nextSessionId, data: JSON.parse(text) };
}

function extractMcpToolJson(rpcReply: {
  result?: { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown };
}) {
  const textContent = rpcReply?.result?.content?.find((c) => c.type === "text")?.text;
  if (textContent) {
    return JSON.parse(textContent);
  }
  if (rpcReply?.result?.structuredContent) {
    return rpcReply.result.structuredContent;
  }
  return rpcReply;
}

async function navigateSpa(page: Page, href: string) {
  await page.locator(`aside[aria-label="Primary wallet navigation"] a[href="${href}"]`).click();
}

async function unlockIfLocked(page: Page, passphrase = "QuantumVault#2026") {
  await expect(
    page.getByRole("heading", { name: /Unlock Vault for Turq Connect|Unlock Quantum Vault|Extensionless Turq Connect Request/i }),
  ).toBeVisible();
  const unlockHeading = page.getByRole("heading", { name: /Unlock/i });
  if (await unlockHeading.isVisible()) {
    await page.getByLabel("Vault Passphrase").fill(passphrase);
    await page.getByRole("button", { name: /Unlock/i }).click();
  }
}

async function createAndFundFreshWallet(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Turq Post-Quantum Wallet/i })).toBeVisible();

  const words = await page.locator('[data-testid="mnemonic-grid"] > div > span:nth-child(2)').allTextContents();
  expect(words).toHaveLength(24);
  const phrase = words.join(" ");

  await expect(page.getByTestId("preview-c-address")).toHaveText(/^C[A-Z0-9]{55}$/);
  const predictedC = (await page.getByTestId("preview-c-address").textContent())?.trim() ?? "";

  await page.getByLabel(/backed up my 24-word recovery phrase/i).check();
  await page.getByLabel("Local Vault Passphrase (Argon2id)").fill("QuantumVault#2026");
  await page.getByLabel("Confirm Passphrase").fill("QuantumVault#2026");
  await page.getByRole("button", { name: /Deploy Smart Account on Testnet/i }).click();

  await expect(page.getByTestId("portfolio-c-address")).toHaveText(predictedC);

  await page.getByRole("button", { name: /Fund Testnet XLM/i }).click();
  await expect(
    page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
  ).toHaveText("100.0000000");

  return { cAddress: predictedC, phrase };
}

test.describe("Turq Post-Quantum Web Wallet E2E", () => {
  let mockStellar: Awaited<ReturnType<typeof startMockStellarTestnet>>;
  let serverProc: ChildProcess;
  let tmpDir: string;
  let apiUrl = "";
  let rpcUrl = "";

  test.beforeAll(async () => {
    if (!fs.existsSync(SERVER_BIN)) {
      const build = spawnSync("cargo", ["build", "-p", "turq-server", "-j", "2"], {
        cwd: REPO_ROOT,
        stdio: "inherit",
      });
      if (build.status !== 0) {
        throw new Error("Failed building turq-server binary for Playwright E2E");
      }
    }

    mockStellar = await startMockStellarTestnet();
    rpcUrl = mockStellar.rpcUrl;
    const serverPort = await getFreePort();
    apiUrl = `http://127.0.0.1:${serverPort}`;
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
        TURQ_FUND_COOLDOWN_SECS: "1",
        TURQ_DEPLOY_IP_HOURLY_LIMIT: "100",
        TURQ_DEPLOY_GLOBAL_HOURLY_LIMIT: "200",
        TURQ_FUND_IP_HOURLY_LIMIT: "100",
        TURQ_FUND_GLOBAL_HOURLY_LIMIT: "200",
        TURQ_SPONSOR_IP_HOURLY_LIMIT: "200",
        TURQ_SPONSOR_WALLET_HOURLY_LIMIT: "200",
        TURQ_SPONSOR_GLOBAL_HOURLY_LIMIT: "500",
      },
      stdio: "pipe",
    });

    await waitForServerHealth(apiUrl);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill();
      await new Promise((r) => setTimeout(r, 300));
    }
    if (mockStellar) {
      await mockStellar.close();
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(
      (endpoints) => {
        window.__TURQ_ENDPOINTS__ = endpoints;
      },
      { apiUrl, rpcUrl },
    );
  });

  test("1. onboarding creates 24-word wallet, deploys & funds 100 XLM, wipes, and deterministically restores", async ({
    page,
  }) => {
    const { cAddress, phrase } = await createAndFundFreshWallet(page);

    // Navigate via SPA to Settings -> wipe local IndexedDB vault
    await navigateSpa(page, "/settings");
    await page.getByRole("button", { name: /Wipe Local Vault/i }).click();
    await page.getByTestId("confirm-wipe-vault-btn").click();

    await expect(page.getByRole("heading", { name: /Turq Post-Quantum Wallet/i })).toBeVisible();

    // Switch to Restore tab -> re-derive identical C... & 100 XLM
    await page.getByRole("tab", { name: /Restore with 24 Words/i }).click();
    await page.getByLabel("Enter 24-Word BIP-39 Recovery Phrase").fill(phrase);
    await expect(page.getByTestId("preview-c-address")).toHaveText(cAddress);

    await page.getByLabel("Local Vault Passphrase (Argon2id)").fill("RestoredPass#2026");
    await page.getByLabel("Confirm Passphrase").fill("RestoredPass#2026");
    await page.getByRole("button", { name: /Restore Smart Account on Testnet/i }).click();

    await expect(
      page.getByRole("heading", { name: /Settings & Cryptographic Transparency/i }),
    ).toBeVisible();
    await navigateSpa(page, "/");

    await expect(page.getByTestId("portfolio-c-address")).toHaveText(cAddress);
    await expect(
      page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
    ).toHaveText("100.0000000");
  });

  test("2. executes ML-DSA-65 sponsored XLM transfer & off-chain message signing with tamper detection", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    const destG = Keypair.random().publicKey();
    await navigateSpa(page, "/send");
    await page.getByLabel("Recipient Stellar Address (G… or C…)").fill(destG);
    await page.getByLabel("Amount (up to 7 decimal places)").fill("12.5");
    await page.getByRole("button", { name: /Review & Sign Transfer/i }).click();

    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText("verify_sig_ml_dsa_65")).toBeVisible();
    await page.getByRole("button", { name: /Sign & Submit \(ML-DSA-65\)/i }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    await navigateSpa(page, "/");
    await expect(
      page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
    ).toHaveText("87.5000000");

    // Off-chain signing & verifier
    await navigateSpa(page, "/send");
    await page.getByRole("tab", { name: /Off-Chain Message/i }).click();
    await page.getByLabel("Message Payload (UTF-8)").fill("Authenticate post-quantum session #9");
    await page.getByRole("button", { name: /Sign Message \(ML-DSA-65\)/i }).click();
    await expect(page.getByTestId("signed-message-bundle")).toBeVisible();

    await page.getByRole("button", { name: /Verify Signature Offline/i }).click();
    await expect(page.getByTestId("verify-message-result")).toContainText("VALID");

    // Tamper with verified message -> INVALID
    await page.getByLabel("Message to Verify").fill("Tampered message payload");
    await page.getByRole("button", { name: /Verify Signature Offline/i }).click();
    await expect(page.getByTestId("verify-message-result")).toContainText("INVALID");
  });

  test("3. interacts with TurqPulse vault + attestation and blocks unsafe Turq Connect callback URLs", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    await navigateSpa(page, "/explore");
    await expect(page.getByTestId("turq-pulse-console")).toBeVisible();

    await page.getByLabel("Deposit XLM to Vault").fill("10");
    await page.getByRole("button", { name: /Deposit to TurqPulse/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: /Sign & Submit \(ML-DSA-65\)/i }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByTestId("pulse-vault-balance")).toHaveText("10.0000000 XLM");

    await page.getByLabel(/Attest Digest or UTF-8 Claim/i).fill("Audit-2026-Release");
    await page.getByLabel("Attestation note").fill("Verified PQ build");
    await page.getByRole("button", { name: /Publish PQ Attestation/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: /Sign & Submit \(ML-DSA-65\)/i }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByTestId("pulse-attestation-readout")).toContainText("Verified PQ build");

    // Extensionless Turq Connect demo flow
    await page.getByRole("link", { name: /Launch Turq Connect Demo/i }).click();
    await expect(page.getByTestId("turq-connect-approve-btn")).toBeEnabled();
    await page.getByTestId("turq-connect-approve-btn").click();
    await expect(page.getByTestId("turq-connect-result")).toContainText("Approved & Signed");

    // Cold reload with javascript: callback URL -> unlock inline, verify unsafe callback URL is blocked
    const reqParam = Buffer.from(
      JSON.stringify({ method: "turq:sign_message", message: "test" }),
      "utf8",
    ).toString("base64url");
    await page.goto(
      `/sign?request=${encodeURIComponent(reqParam)}&callback=${encodeURIComponent("javascript:alert(1)")}`,
    );
    await unlockIfLocked(page);
    await expect(page.getByTestId("blocked-callback-alert")).toBeVisible();
    await expect(page.getByTestId("turq-connect-approve-btn")).toBeDisabled();
  });

  test("4. runs classic G... Quantum Audit with exposure tier, clawback flag, and guided migration XDR", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    await navigateSpa(page, "/audit");
    await page.getByLabel("Classic Stellar Address (G…)").fill(mockStellar.exposedClassicG);
    await page.getByRole("button", { name: /Run Quantum Audit/i }).click();

    await expect(page.getByTestId("audit-report-panel")).toBeVisible();
    await expect(page.getByTestId("audit-exposure-tier")).toHaveText("EXPOSED_ACTIVE_ED25519");
    await expect(page.getByTestId("audit-asset-CORP")).toContainText("AUTH_CLAWBACK_ENABLED");
    await expect(page.getByTestId("migration-unsigned-xdr")).not.toBeEmpty();
    await expect(page.getByTestId("migration-cli-command")).toContainText("stellar contract invoke");
  });

  test("5. issues scoped AI agent token, receives Streamable HTTP /mcp proposal via SSE, approves & settles, and enforces Emergency Freeze", async ({
    page,
  }) => {
    const { cAddress } = await createAndFundFreshWallet(page);

    // Issue scoped AI agent token
    await navigateSpa(page, "/agents");
    await page.getByLabel("Agent Label").fill("Playwright MCP Client");
    await page.getByRole("button", { name: /Issue Scoped Agent Token|Issue Scoped Token/i }).click();
    await expect(page.getByTestId("issued-raw-token")).toBeVisible();
    const rawToken = (await page.getByTestId("issued-raw-token").textContent())?.trim() ?? "";
    expect(rawToken).toMatch(/^turq_tok_/);

    // Connect as a real Streamable HTTP /mcp client and propose 5 XLM transfer
    const mcpUrl = `${apiUrl}/mcp`;
    const initRes = await mcpJsonRpc(mcpUrl, rawToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "playwright-mcp", version: "1.0.0" },
      },
    });
    const sessionId = initRes.sessionId;

    await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    const recipientG = Keypair.random().publicKey();
    const propose1 = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "turq_propose_transfer",
        arguments: {
          recipient: recipientG,
          asset_sac: NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "50000000",
          memo: "Agent research fee",
        },
      },
    });
    const propData1 = extractMcpToolJson(propose1.data);
    expect(propData1.status).toBe("PENDING_APPROVAL");
    const approvalId1 = propData1.approval_id;

    // Verify real-time SSE update appears automatically in UI
    const card1 = page.getByTestId(`pending-approval-${approvalId1}`);
    await expect(card1).toBeVisible();

    // Open deep-link approval route via SPA and approve with ML-DSA-65
    await card1.getByRole("link", { name: /Inspect Full XDR/i }).click();
    await expect(page.getByTestId("approval-detail-status")).toHaveText("PENDING_APPROVAL");
    await page.getByTestId("approve-detail-sign-btn").click();
    await expect(page.getByTestId("approval-detail-status")).toHaveText("APPROVED_SETTLED");
    await expect(page.getByTestId("approval-settled-banner")).toBeVisible();

    // Poll via MCP to confirm terminal settled state & tx_hash
    const pollRes = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "turq_get_approval_status",
        arguments: { approval_id: approvalId1 },
      },
    });
    const pollData = extractMcpToolJson(pollRes.data);
    expect(pollData.status).toBe("APPROVED_SETTLED");
    expect(pollData.tx_hash).toBeTruthy();

    // Queue a second MCP proposal, return to AI Agents, and activate Emergency Freeze
    const propose2 = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "turq_propose_transfer",
        arguments: {
          recipient: recipientG,
          asset_sac: NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "20000000",
        },
      },
    });
    const propData2 = extractMcpToolJson(propose2.data);
    const approvalId2 = propData2.approval_id;

    await page.getByRole("link", { name: /Back to AI Agents/i }).click();
    await expect(page.getByTestId(`pending-approval-${approvalId2}`)).toBeVisible();

    await page.getByRole("button", { name: /Emergency Freeze/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: /Freeze Wallet Now/i }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    await expect(page.getByTestId(`history-approval-${approvalId2}`)).toContainText(
      "CANCELLED_BY_FREEZE",
    );

    // Confirm MCP proposals are now blocked by WALLET_FROZEN
    const blockedRes = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "turq_propose_transfer",
        arguments: {
          recipient: recipientG,
          asset_sac: NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "10000000",
        },
      },
    });
    expect(blockedRes.data?.result?.isError).toBe(true);
    expect(JSON.stringify(blockedRes.data)).toContain("WALLET_FROZEN");
    expect(cAddress).toMatch(/^C[A-Z0-9]{55}$/);
  });
});
