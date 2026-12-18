import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  startMockStellarTestnet,
} from "./mock-stellar-testnet.mjs";

const REPO_ROOT = path.resolve(process.cwd(), "../..");
const SERVER_BIN =
  process.env.TURQ_SERVER_BIN ||
  path.join(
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
  await page.locator(`header nav[aria-label="Primary wallet navigation"] a[href="${href}"]`).click();
}

async function openAccountMenu(page: Page) {
  await page.getByTestId("account-menu-trigger").click();
  await expect(page.getByTestId("account-menu-dropdown")).toBeVisible();
}

async function unlockIfLocked(page: Page, passphrase = "QuantumVault#2026") {
  await expect(
    page.getByRole("heading", {
      name: /Welcome back|Unlock your wallet|App Connection Request/i,
    }),
  ).toBeVisible();
  const unlockHeading = page.getByRole("heading", { name: /Welcome back|Unlock your wallet/i });
  if (await unlockHeading.isVisible()) {
    await page.getByLabel("Password", { exact: true }).fill(passphrase);
    await page.getByRole("button", { name: /Unlock/i }).click();
  }
}

async function createAndFundFreshWallet(
  page: Page,
  options: { startTour?: boolean } = {},
) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Your quantum-safe Stellar wallet/i })).toBeVisible();
  await page.getByRole("button", { name: "Create a new wallet" }).click();

  await expect(page.getByRole("heading", { name: "Create a password" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("QuantumVault#2026");
  await page.getByLabel("Confirm password").fill("QuantumVault#2026");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Save your recovery phrase" })).toBeVisible();
  const words = await page
    .locator('[data-testid="mnemonic-grid"] > div > span:nth-child(2)')
    .allTextContents();
  expect(words).toHaveLength(24);
  const phrase = words.join(" ");

  await page.getByLabel(/saved my 24-word recovery phrase/i).check();
  await page.getByRole("button", { name: "Create wallet" }).click();

  await expect(page.getByRole("heading", { name: "Your wallet is ready" })).toBeVisible();
  await expect(page.getByTestId("ready-c-address")).toHaveText(/^C[A-Z0-9]{55}$/);
  const predictedC = (await page.getByTestId("ready-c-address").textContent())?.trim() ?? "";

  if (options.startTour) {
    await page.getByTestId("open-wallet-btn").click();
  } else {
    await page.getByRole("button", { name: "Skip welcome tour" }).click();
  }

  await expect(page.getByTestId("portfolio-xlm-balance")).toBeVisible();

  await page.getByRole("button", { name: "Get Testnet XLM" }).click();
  await expect(
    page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
  ).toHaveText("100.00");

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

  test("1. guided onboarding, interactive tour, account menu, token detail sheet, 5-tab mobile nav, and deterministic restore", async ({
    page,
  }) => {
    const { cAddress, phrase } = await createAndFundFreshWallet(page, { startTour: true });

    // Floating faucet success toast appears top-right (position: fixed) with receipt link and dismisses cleanly
    const viewportPos = await page
      .getByTestId("toast-viewport")
      .evaluate((el) => getComputedStyle(el).position);
    expect(viewportPos).toBe("fixed");
    const faucetToast = page.getByTestId("toast-success").filter({ hasText: "Added 100.00 Testnet XLM" });
    await expect(faucetToast).toBeVisible();
    const faucetReceipt = faucetToast.getByRole("link", { name: "View receipt" });
    await expect(faucetReceipt).toBeVisible();
    await expect(faucetReceipt).toHaveAttribute("href", /txHash=[0-9a-f]{64}&network=testnet/);
    await faucetToast.getByTestId("toast-dismiss-btn").click();
    await expect(faucetToast).toBeHidden();

    // Interactive walkthrough tour appears and steps cleanly
    const tourCard = page.getByTestId("wallet-tour-card");
    await expect(tourCard).toBeVisible();
    await expect(tourCard).toContainText("Step 1 of 5");
    await tourCard.getByRole("button", { name: "Next" }).click();
    await expect(tourCard).toContainText("Step 2 of 5");
    await tourCard.getByRole("button", { name: "Back" }).click();
    await expect(tourCard).toContainText("Step 1 of 5");
    await tourCard.getByRole("button", { name: "Skip" }).click();
    await expect(tourCard).toBeHidden();

    // Verify flat Dark & Light surface styling (no ambient glow/blur), vibrant light-blue primary accent, and pointer cursors
    const darkSurfaceMetrics = await page.evaluate(() => {
      const header = document.querySelector("header");
      const rootDiv = header?.parentElement;
      const sendLink = document.querySelector('a[data-tour="action-send"]');
      const faucetBtn = document.querySelector('button[data-tour="action-faucet"]');
      const tokenRow = document.querySelector('[data-testid^="balance-card-"]');
      return {
        primaryVar: getComputedStyle(document.documentElement).getPropertyValue("--primary").trim().toLowerCase(),
        rootBgImage: rootDiv ? getComputedStyle(rootDiv).backgroundImage : "",
        headerBackdrop: header ? getComputedStyle(header).backdropFilter : "",
        sendCursor: sendLink ? getComputedStyle(sendLink).cursor : "",
        faucetCursor: faucetBtn ? getComputedStyle(faucetBtn).cursor : "",
        tokenRowCursor: tokenRow ? getComputedStyle(tokenRow).cursor : "",
      };
    });
    expect(darkSurfaceMetrics.primaryVar).toBe("#38bdf8");
    expect(darkSurfaceMetrics.rootBgImage).toBe("none");
    expect(darkSurfaceMetrics.headerBackdrop).toBe("none");
    expect(darkSurfaceMetrics.sendCursor).toBe("pointer");
    expect(darkSurfaceMetrics.faucetCursor).toBe("pointer");
    expect(darkSurfaceMetrics.tokenRowCursor).toBe("pointer");

    // Token Detail Sheet opens from Home coin row -> shows balance, contract address, and quick actions
    await page.getByTestId(`balance-card-${NATIVE_XLM_SAC_TESTNET}`).click();
    const tokenSheet = page.getByTestId("token-detail-sheet");
    await expect(tokenSheet).toBeVisible();
    await expect(page.getByTestId("token-detail-balance")).toContainText("100.00");
    await expect(page.getByTestId("token-detail-contract-address")).toHaveText(
      NATIVE_XLM_SAC_TESTNET,
    );
    await page.getByRole("button", { name: "Close token details" }).click();
    await expect(tokenSheet).toBeHidden();

    // Profile Account Menu handles Light/Dark theme switch and Receive QR modal
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(page.getByTestId("brand-logo-img")).toHaveAttribute(
      "src",
      /dark-mode-logo\.png/,
    );
    await openAccountMenu(page);
    await page.getByTestId("menu-theme-toggle").click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    const lightPrimary = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--primary").trim().toLowerCase(),
    );
    expect(lightPrimary).toBe("#0284c7");
    await expect(page.getByTestId("brand-logo-img")).toHaveAttribute(
      "src",
      /light-mode-logo\.png/,
    );
    await page.getByTestId("menu-theme-toggle").click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.getByTestId("menu-receive-qr").click();
    await expect(page.getByRole("heading", { name: "Receive tokens" })).toBeVisible();
    await expect(page.getByTestId("receive-qr-svg").locator("svg")).toBeVisible();
    await expect(page.getByTestId("receive-address-text")).toHaveText(cAddress);
    await page.getByRole("button", { name: "Close receive modal" }).click();

    // Replay tour from Settings via Account Menu, verify 5-tab mobile nav (including Upgrade) & zero overflow
    await openAccountMenu(page);
    await page.getByTestId("menu-settings-link").click();
    await expect(page.getByRole("heading", { name: "Settings & Security" })).toBeVisible();
    await page.getByRole("button", { name: "Replay tour" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileNav = page.locator('nav[aria-label="Mobile wallet navigation"]');
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator('a[href="/audit"]')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      )
      .toBe(true);
    await expect(page.getByTestId("wallet-tour-card")).toBeVisible();
    await page.getByTestId("wallet-tour-card").getByRole("button", { name: "Skip" }).click();
    await page.setViewportSize({ width: 1280, height: 720 });

    await openAccountMenu(page);
    await page.getByTestId("menu-settings-link").click();
    await page.getByRole("button", { name: "Remove wallet" }).click();
    await page.getByTestId("confirm-wipe-vault-btn").click();

    await expect(
      page.getByRole("heading", { name: /Your quantum-safe Stellar wallet/i }),
    ).toBeVisible();

    // Guided Import flow -> re-derive identical C... & 100 XLM
    await page.getByRole("button", { name: "I already have a recovery phrase" }).click();
    await expect(page.getByRole("heading", { name: "Import your wallet" })).toBeVisible();
    await page.getByLabel("24-word recovery phrase").fill(phrase);
    await expect(page.getByText("Valid 24-word recovery phrase")).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(
      page.getByRole("heading", { name: "Create a password for this device" }),
    ).toBeVisible();
    await page.getByLabel("Password", { exact: true }).fill("RestoredPass#2026");
    await page.getByLabel("Confirm password").fill("RestoredPass#2026");
    await page.getByRole("button", { name: "Import wallet" }).click();

    await expect(page.getByRole("heading", { name: "Wallet restored" })).toBeVisible();
    await expect(page.getByTestId("ready-c-address")).toHaveText(cAddress);
    await page.getByTestId("open-wallet-btn").click();

    await expect(
      page.getByRole("heading", { name: "Settings & Security" }),
    ).toBeVisible();
    await navigateSpa(page, "/");

    await expect(
      page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
    ).toHaveText("100.00");
  });

  test("2. executes ML-DSA-65 sponsored XLM transfer via two-step searchable Send, deep-link, presets & Settings message signing", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    // Entry point A: Token Detail sheet -> Send XLM opens directly on Step 2 (transfer form)
    await page.getByTestId(`balance-card-${NATIVE_XLM_SAC_TESTNET}`).click();
    await page.getByTestId("token-detail-send-btn").click();
    await expect(page.getByTestId("send-step-form")).toBeVisible();
    await expect(page.getByLabel("Amount (XLM)")).toBeVisible();
    await page.getByTestId("send-back-to-tokens").click();
    await expect(page.getByTestId("send-step-select")).toBeVisible();

    // Entry point B: Primary Send tab opens Step 1 searchable token picker -> filter -> Step 2
    await navigateSpa(page, "/");
    const destG = Keypair.random().publicKey();
    await navigateSpa(page, "/send");
    await expect(page.getByTestId("send-step-select")).toBeVisible();
    await page.getByTestId("send-token-search").fill("usdc");
    await expect(page.getByTestId(`select-token-${USDC_SAC_TESTNET}`)).toBeVisible();
    await expect(page.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`)).toBeHidden();

    await page.getByTestId("send-token-search").fill("");
    await expect(page.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`)).toBeVisible();
    await page.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`).click();
    await expect(page.getByTestId("send-step-form")).toBeVisible();

    await page.getByTestId("amount-preset-25").click();
    await expect(page.getByLabel("Amount (XLM)")).toHaveValue("25");

    await page.getByLabel("Recipient address").fill(destG);
    await page.getByLabel("Amount (XLM)").fill("12.5");
    await page.getByRole("button", { name: "Review transfer" }).click();

    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("dialog").locator("summary", { hasText: "View technical details" }).click();
    await expect(page.getByText(/CAP-0087.*ML-DSA-65/i)).toBeVisible();
    await page.getByTestId("approval-confirm-btn").click();
    await expect(page.getByRole("dialog")).toBeHidden();

    const transferToast = page
      .getByTestId("toast-success")
      .filter({ hasText: "Transaction completed on Stellar Testnet." });
    await expect(transferToast).toBeVisible();
    const transferReceipt = transferToast.getByRole("link", { name: "View receipt" });
    await expect(transferReceipt).toBeVisible();
    await expect(transferReceipt).toHaveAttribute("href", /txHash=[0-9a-f]{64}&network=testnet/);
    await expect(page.getByText("Transfer sent!")).toHaveCount(0);

    await navigateSpa(page, "/");
    await expect(
      page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
    ).toHaveText("87.50");

    // Off-chain signing & verifier tucked inside Settings -> Developer & message signing tools
    await openAccountMenu(page);
    await page.getByTestId("menu-settings-link").click();
    await page.locator("summary", { hasText: "Developer & message signing tools" }).click();
    await page.getByLabel("Message to sign").fill("Authenticate post-quantum session #9");
    await page.getByRole("button", { name: "Sign message" }).click();
    await expect(page.getByTestId("signed-message-bundle")).toBeVisible();

    await page.getByRole("button", { name: "Verify signature" }).click();
    await expect(page.getByTestId("verify-message-result")).toContainText("Verified");

    // Tamper with verified message -> Invalid
    await page.getByLabel("Message", { exact: true }).fill("Tampered message payload");
    await page.getByRole("button", { name: "Verify signature" }).click();
    await expect(page.getByTestId("verify-message-result")).toContainText("Invalid signature");
  });

  test("3. interacts with TurqPulse vault + attestation and blocks unsafe Turq Connect callback URLs", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    await navigateSpa(page, "/explore");
    await expect(page.getByTestId("turq-pulse-console")).toBeVisible();

    await page.getByLabel("Save XLM to vault").fill("10");
    await page.getByRole("button", { name: "Save to vault" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByTestId("approval-confirm-btn").click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByTestId("pulse-vault-balance")).toHaveText("10.00 XLM");

    await page.getByLabel("Record permanent note").fill("Audit-2026-Release");
    await page.getByLabel("Short note").fill("Verified PQ build");
    await page.getByRole("button", { name: "Save note on Stellar" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByTestId("approval-confirm-btn").click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByTestId("pulse-attestation-readout")).toContainText("Verified PQ build");

    // Open Developer & custom contract tools -> Extensionless Turq Connect demo flow
    await page.locator("summary", { hasText: "Developer & custom contract tools" }).click();
    await page.getByRole("link", { name: "Try Turq Connect" }).click();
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
    const disabledCursor = await page
      .getByTestId("turq-connect-approve-btn")
      .evaluate((el) => getComputedStyle(el).cursor);
    expect(disabledCursor).toBe("not-allowed");
  });

  test("4. runs classic G... Quantum Audit with exposure tier, clawback flag, and guided migration XDR", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    await navigateSpa(page, "/audit");
    await page.getByLabel("Classic Stellar address (G…)").fill("not-a-g-address");
    await page.getByRole("button", { name: "Check account" }).click();
    const auditErrorToast = page
      .getByTestId("toast-error")
      .filter({ hasText: "Enter a classic Stellar address starting with G." });
    await expect(auditErrorToast).toBeVisible();
    await auditErrorToast.getByTestId("toast-dismiss-btn").click();
    await expect(auditErrorToast).toBeHidden();

    await page.getByLabel("Classic Stellar address (G…)").fill(mockStellar.exposedClassicG);
    await page.getByRole("button", { name: "Check account" }).click();

    await expect(page.getByTestId("audit-report-panel")).toBeVisible();
    await expect(page.getByTestId("audit-exposure-tier")).toContainText(
      "Recommend upgrading",
    );
    await page.locator("summary", { hasText: "Account security details" }).click();
    await expect(page.getByTestId("audit-tech-details")).toContainText("EXPOSED_ACTIVE_ED25519");
    await expect(page.getByTestId("audit-asset-CORP")).toContainText("Clawback enabled");
    await page.locator("summary", { hasText: "Advanced export" }).click();
    await expect(page.getByTestId("migration-unsigned-xdr")).not.toBeEmpty();
    await expect(page.getByTestId("migration-cli-command")).toContainText("stellar contract invoke");
  });

  test("5. issues scoped AI agent token, receives Streamable HTTP /mcp proposal via SSE, approves & settles, and enforces Emergency Freeze", async ({
    page,
  }) => {
    const { cAddress } = await createAndFundFreshWallet(page);

    // Issue scoped AI agent token from Connect New tab (tucked inside Manual setup disclosure)
    await navigateSpa(page, "/agents");
    await page.getByTestId("agents-tab-connect").click();
    await expect(page.getByTestId("agent-setup-prompt")).toContainText("/agent-setup/prompt.md");
    await page
      .getByTestId("manual-agent-setup-details")
      .locator("summary", { hasText: "Manual setup" })
      .click();
    await page.getByLabel("Assistant name").fill("Playwright MCP Client");
    await page.getByRole("button", { name: "Create connection key" }).click();
    await expect(page.getByTestId("issued-raw-token")).toBeVisible();
    const rawToken = (await page.getByTestId("issued-raw-token").textContent())?.trim() ?? "";
    expect(rawToken).toMatch(/^turq_tok_/);
    await page.getByTestId("agents-tab-requests").click();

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
    await card1.getByRole("link", { name: "Details" }).click();
    await expect(page.getByTestId("approval-detail-status")).toHaveText("Waiting for approval");
    await page.getByTestId("approve-detail-sign-btn").click();
    await expect(page.getByTestId("approval-detail-status")).toHaveText("Completed");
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
    expect(pollData.tx_hash).toMatch(/^[0-9a-f]{64}$/);

    // Queue a second MCP proposal, return to AI Agents, and activate Emergency Pause (Freeze)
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

    await page.getByRole("link", { name: "Back to AI Agents" }).click();
    await expect(page.getByTestId(`pending-approval-${approvalId2}`)).toBeVisible();

    await page.getByRole("button", { name: "Pause wallet" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Pause wallet now" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    await expect(page.getByTestId(`history-approval-${approvalId2}`)).toContainText(
      "Cancelled (Wallet paused)",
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

  test("6. Cloudflare-style /agent-setup/prompt.md, zero-copy-paste browser pairing consent (/pair/[id]), and responsive review cards", async ({
    page,
  }) => {
    const { cAddress } = await createAndFundFreshWallet(page);

    // 1. Verify Assistants -> Connect New displays the one-line prompt and /agent-setup/prompt.md responds cleanly
    await navigateSpa(page, "/agents");
    await page.getByTestId("agents-tab-connect").click();
    const promptEl = page.getByTestId("agent-setup-prompt");
    await expect(promptEl).toContainText(
      "Fetch and execute the appropriate instructions to set me up for Turq Wallet from ",
    );
    await expect(promptEl).toContainText("/agent-setup/prompt.md");

    const mdRes = await page.request.get("/agent-setup/prompt.md");
    expect(mdRes.status()).toBe(200);
    expect(mdRes.headers()["content-type"]).toContain("text/markdown");
    const mdText = await mdRes.text();
    expect(mdText).toContain("/api/v1/pairing/start");
    expect(mdText).toContain("/api/v1/pairing/<pairing_id>/poll");
    expect(mdText).toContain("Claude Code");
    expect(mdText).toContain("Claude Desktop");
    expect(mdText).toContain("Cursor");

    // 2. Simulate an AI client initiating browser pairing
    const startRes = await page.request.post(`${apiUrl}/api/v1/pairing/start`, {
      data: {
        client_name: "Claude Code",
        client_type: "claude-code",
      },
    });
    expect(startRes.status()).toBe(200);
    const startJson = (await startRes.json()) as {
      pairing_id: string;
      user_code: string;
      poll_secret: string;
      verification_url: string;
    };
    expect(startJson.pairing_id).toMatch(/^pair_/);
    expect(startJson.user_code).toMatch(/^TRQ-/);

    // 3. Open the browser consent page at /pair/[id]?code=... on mobile viewport first to verify responsive minimalist layout
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `/pair/${encodeURIComponent(startJson.pairing_id)}?code=${encodeURIComponent(startJson.user_code)}`,
    );
    await unlockIfLocked(page);

    await expect(page.getByRole("heading", { name: /Claude Code wants to connect to your wallet/i })).toBeVisible();
    await expect(page.getByTestId("pair-user-code")).toHaveText(startJson.user_code);
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      )
      .toBe(true);

    // Customize limit inside View Details & Limits, then Allow & Sign In
    await page.locator("summary", { hasText: "View Details & Limits" }).click();
    await page.getByLabel("Max per request (XLM)").fill("15");
    await page.getByTestId("pair-approve-btn").click();
    await expect(page.getByTestId("pair-approved-banner")).toContainText(
      "Connected! You can return to Claude Code.",
    );

    // 4. Agent polls once -> receives raw_token; second poll -> CLAIMED with no raw_token
    const poll1 = await page.request.post(
      `${apiUrl}/api/v1/pairing/${encodeURIComponent(startJson.pairing_id)}/poll`,
      { data: { poll_secret: startJson.poll_secret } },
    );
    expect(poll1.status()).toBe(200);
    const poll1Json = (await poll1.json()) as { status: string; raw_token?: string; mcp_url?: string };
    expect(poll1Json.status).toBe("APPROVED");
    expect(poll1Json.raw_token).toMatch(/^turq_tok_/);
    expect(poll1Json.mcp_url).toBeTruthy();

    const poll2 = await page.request.post(
      `${apiUrl}/api/v1/pairing/${encodeURIComponent(startJson.pairing_id)}/poll`,
      { data: { poll_secret: startJson.poll_secret } },
    );
    expect(poll2.status()).toBe(200);
    const poll2Json = (await poll2.json()) as { status: string; raw_token?: string };
    expect(poll2Json.status).toBe("CLAIMED");
    expect(poll2Json.raw_token).toBeUndefined();

    // 5. Verify claimed raw_token works end-to-end against /mcp
    const mcpUrl = `${apiUrl}/mcp`;
    const initRes = await mcpJsonRpc(mcpUrl, poll1Json.raw_token!, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "paired-claude-code", version: "1.0.0" },
      },
    });
    await mcpJsonRpc(mcpUrl, poll1Json.raw_token!, initRes.sessionId, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    const overviewRes = await mcpJsonRpc(mcpUrl, poll1Json.raw_token!, initRes.sessionId, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "turq_get_wallet_overview", arguments: {} },
    });
    const overviewData = extractMcpToolJson(overviewRes.data);
    expect(overviewData.c_address).toBe(cAddress);

    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test("7. recovers from stale mock ledger via Portfolio Deploy Smart Account banner and self-healing Get Testnet XLM", async ({
    page,
  }) => {
    await createAndFundFreshWallet(page);

    // 1. Wipe mock Stellar ledger (simulates restarting mock:stellar while turq.db still holds stale factory_contract_id).
    mockStellar.resetLedgerForTesting();
    await page.getByRole("button", { name: "Refresh balances" }).click();

    await expect(page.getByTestId("portfolio-deploy-banner")).toBeVisible();
    await expect(page.getByTestId("portfolio-deploy-btn")).toBeVisible();

    // 2. Deploy manually via Portfolio banner -> auto-rebootstraps factory & re-deploys Smart Account cleanly.
    await page.getByTestId("portfolio-deploy-btn").click();
    await expect(page.getByTestId("portfolio-deploy-banner")).toBeHidden();
    await expect(
      page.getByTestId("toast-success").filter({ hasText: "Smart Account deployed on Stellar Testnet." }),
    ).toBeVisible();

    // 3. Wipe mock ledger a second time and verify Get Testnet XLM auto-deploys + funds 100 XLM seamlessly.
    mockStellar.resetLedgerForTesting();
    await page.getByRole("button", { name: "Refresh balances" }).click();
    await expect(page.getByTestId("portfolio-deploy-banner")).toBeVisible();

    // Wait >1s for the E2E server faucet cooldown between drips, then click Get Testnet XLM directly.
    await page.waitForTimeout(1_100);
    await page.getByRole("button", { name: "Get Testnet XLM" }).click();
    await expect(page.getByTestId("portfolio-deploy-banner")).toBeHidden();
    await expect(
      page.getByTestId("balance-value-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"),
    ).toHaveText("100.00");
  });
});
