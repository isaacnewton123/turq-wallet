import { test as base, describe } from "@e2e-dev/web";
import { credentials, expect, type App, type Screen } from "e2e";
import type config from "../../e2e.config";
import { NATIVE_XLM_SAC_TESTNET } from "../../scripts/mock-stellar-testnet.mjs";

export { credentials, describe, expect };

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- e2e extend() uses {} for empty worker fixtures.
export const test = base.extend<{ turqEndpoints: void }, {}, typeof config>({
  turqEndpoints: [
    async ({ browser, services }, use) => {
      await browser.addInitScript(
        (endpoints) => {
          window.__TURQ_ENDPOINTS__ = endpoints;
        },
        { apiUrl: services.turq.apiUrl, rpcUrl: services.turq.rpcUrl },
      );
      await use();
    },
    { auto: true },
  ],
});

export type PrimaryNavLabel = "Wallet" | "Send" | "Apps" | "Assistants";

export async function createWallet(
  app: App,
  screen: Screen,
  options: { startTour?: boolean; fund?: boolean } = {},
): Promise<{ cAddress: string; phrase: string }> {
  const { startTour = false, fund = true } = options;
  const vaultPassword = credentials.user("vault").password;

  await app.open("/");
  await screen.getByRole("heading", /Your quantum-safe Stellar wallet/i).waitFor();
  await screen.getByRole("button", "Create a new wallet").tap();

  await screen.getByRole("heading", "Create a password").waitFor();
  await screen.getByLabel("Password").fill(vaultPassword);
  await screen.getByLabel("Confirm password").fill(vaultPassword);
  await screen.getByRole("button", "Continue").tap();

  await screen.getByRole("heading", "Save your recovery phrase").waitFor();
  const wordTexts = await screen
    .getByTestId("mnemonic-grid")
    .getByText(/^[a-z]+$/)
    .allTextContents();
  if (wordTexts.length !== 24) {
    throw new Error(`Expected 24 recovery words, found ${wordTexts.length}`);
  }
  const phrase = wordTexts.join(" ");

  await screen.getByLabel("saved my 24-word recovery phrase", { exact: false }).check();
  await screen.getByRole("button", "Create wallet").tap();

  await screen.getByRole("heading", "Your wallet is ready").waitFor();
  const cAddressEl = screen.getByTestId("ready-c-address");
  await cAddressEl.filter({ hasText: /^C[A-Z0-9]{55}$/ }).waitFor();
  const cAddress = (await cAddressEl.textContent())?.trim() ?? "";
  if (!/^C[A-Z0-9]{55}$/.test(cAddress)) {
    throw new Error(`Unexpected Smart Account address: ${cAddress}`);
  }

  if (startTour) {
    await screen.getByTestId("open-wallet-btn").tap();
  } else {
    await screen.getByRole("button", "Skip welcome tour").tap();
  }

  await screen.getByTestId("portfolio-xlm-balance").waitFor();

  if (fund) {
    await screen.getByRole("button", "Get free test XLM").tap();
    await screen
      .getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)
      .filter({ hasText: /^100\.00$/ })
      .waitFor();
  }

  return { cAddress, phrase };
}

export async function navigatePrimary(screen: Screen, label: PrimaryNavLabel): Promise<void> {
  await screen.getByRole("navigation", "Primary wallet navigation").getByRole("link", label).tap();
}

export async function openAccountMenu(screen: Screen): Promise<void> {
  await screen.getByTestId("account-menu-trigger").tap();
  await screen.getByTestId("account-menu-dropdown").waitFor();
}

export async function navigateToUpgrade(screen: Screen): Promise<void> {
  await openAccountMenu(screen);
  await screen.getByTestId("menu-upgrade-link").tap();
}

export async function unlockIfPrompted(screen: Screen): Promise<void> {
  const unlockHeading = screen.getByRole("heading", /Welcome back|Unlock your wallet|Unlock to /i);
  const targetHeading = screen.getByRole("heading", {
    name: /Welcome back|Unlock your wallet|Unlock to |App Connection Request|wants to connect to your wallet/i,
  });
  await targetHeading.waitFor();
  if (await unlockHeading.isVisible()) {
    await screen.getByLabel("Password").fill(credentials.user("vault").password);
    await screen.getByRole("button", /Unlock/i).tap();
  }
}

export interface McpRpcReply {
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: unknown;
  };
}

export async function mcpJsonRpc(
  mcpUrl: string,
  bearerToken: string,
  sessionId: string | null,
  payload: Record<string, unknown>,
): Promise<{ sessionId: string | null; data: McpRpcReply | null }> {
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
    const parsed =
      dataLines.length > 0 ? (JSON.parse(dataLines[dataLines.length - 1]) as McpRpcReply) : null;
    return { sessionId: nextSessionId, data: parsed };
  }

  return { sessionId: nextSessionId, data: JSON.parse(text) as McpRpcReply };
}

export function extractMcpToolJson<T = Record<string, unknown>>(rpcReply: McpRpcReply | null): T {
  const textContent = rpcReply?.result?.content?.find((c) => c.type === "text")?.text;
  if (textContent) {
    return JSON.parse(textContent) as T;
  }
  if (rpcReply?.result?.structuredContent) {
    return rpcReply.result.structuredContent as T;
  }
  return rpcReply as T;
}

export async function issueScopedTokenViaUi(screen: Screen, label: string): Promise<string> {
  await navigatePrimary(screen, "Assistants");
  await screen.getByTestId("agents-tab-connect").tap();
  await screen
    .getByTestId("manual-agent-setup-details")
    .getByText("Manual setup", { exact: false })
    .tap();
  await screen.getByLabel("Assistant name").fill(label);
  await screen.getByRole("button", "Create connection key").tap();
  const tokenEl = screen.getByTestId("issued-raw-token");
  await tokenEl.filter({ hasText: /^turq_tok_/ }).waitFor();
  const rawToken = (await tokenEl.textContent())?.trim() ?? "";
  if (!rawToken.startsWith("turq_tok_")) {
    throw new Error(`Expected issued token to start with turq_tok_, got: ${rawToken}`);
  }
  return rawToken;
}
