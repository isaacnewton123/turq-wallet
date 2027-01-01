import { Keypair } from "@stellar/stellar-sdk";
import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import {
  createWallet,
  describe,
  expect,
  extractMcpToolJson,
  issueScopedTokenViaUi,
  mcpJsonRpc,
  test,
} from "./support/fixtures";

describe("ai assistants and mcp approvals", { tags: ["mcp", "approvals"] }, () => {
  test("streams an MCP transfer proposal via SSE and settles it on ML-DSA-65 approval", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    const rawToken = await issueScopedTokenViaUi(screen, "e2e MCP Client");
    await screen.getByTestId("agents-tab-requests").tap();

    const mcpUrl = `${services.turq.apiUrl}/mcp`;
    const initRes = await mcpJsonRpc(mcpUrl, rawToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "turq-e2e-mcp", version: "1.0.0" },
      },
    });
    const sessionId = initRes.sessionId;
    await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    const recipientG = Keypair.random().publicKey();
    const propose = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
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
    const propData = extractMcpToolJson<{ status: string; approval_id: string }>(propose.data);
    if (propData.status !== "PENDING_APPROVAL") {
      throw new Error(`Expected PENDING_APPROVAL, got ${propData.status}`);
    }

    const card = screen.getByTestId(`pending-approval-${propData.approval_id}`);
    await card.waitFor();
    await card.getByRole("link", "Review & Approve").tap();
    await screen
      .getByTestId("approval-detail-status")
      .filter({ hasText: /^Waiting for approval$/ })
      .waitFor();
    await screen.getByTestId("approve-detail-sign-btn").tap();
    await screen
      .getByTestId("approval-detail-status")
      .filter({ hasText: /^Completed$/ })
      .waitFor();

    const pollRes = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "turq_get_approval_status",
        arguments: { approval_id: propData.approval_id },
      },
    });
    const pollData = extractMcpToolJson<{ status: string; tx_hash: string }>(pollRes.data);

    await expect(screen.getByRole("heading", /Approved & Signed/i)).toBeVisible();
    await expect(screen.getByTestId("approval-settled-banner")).toBeVisible();
    expect(pollData.status).toBe("APPROVED_SETTLED");
    expect(pollData.tx_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("cancels pending MCP proposals and blocks new ones with WALLET_FROZEN on emergency pause", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    const rawToken = await issueScopedTokenViaUi(screen, "e2e Freeze Client");
    await screen.getByTestId("agents-tab-requests").tap();

    const mcpUrl = `${services.turq.apiUrl}/mcp`;
    const initRes = await mcpJsonRpc(mcpUrl, rawToken, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "turq-e2e-freeze", version: "1.0.0" },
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
          amount_stroops: "20000000",
        },
      },
    });
    const propData1 = extractMcpToolJson<{ approval_id: string }>(propose1.data);
    await screen.getByTestId(`pending-approval-${propData1.approval_id}`).waitFor();

    await screen.getByRole("button", "Pause wallet").tap();
    await screen.getByTestId("full-pause-screen").waitFor();
    await screen.getByTestId("pause-confirm-btn").tap();
    await screen.getByTestId("full-pause-screen").waitFor({ state: "hidden" });

    const blockedRes = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 3,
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

    await expect(screen.getByTestId(`history-approval-${propData1.approval_id}`)).toContainText(
      "Cancelled (Wallet paused)",
    );
    expect(blockedRes.data?.result?.isError).toBe(true);
    expect(JSON.stringify(blockedRes.data)).toContain("WALLET_FROZEN");

    // Verify unpause confirmation screen renders unpause copy and restores MCP proposals
    const bannerUnpauseBtn = screen.getByRole("alert").getByRole("button", "Unpause wallet");
    await bannerUnpauseBtn.tap();
    const unpauseScreen = screen.getByTestId("full-pause-screen");
    await unpauseScreen.waitFor();
    await expect(unpauseScreen.getByRole("button", "Cancel wallet unpause")).toBeVisible();
    await expect(
      unpauseScreen.getByLabel("Also unpause directly on the Stellar network (recommended)."),
    ).toBeVisible();
    await screen.getByTestId("pause-confirm-btn").tap();
    await unpauseScreen.waitFor({ state: "hidden" });

    const resumedRes = await mcpJsonRpc(mcpUrl, rawToken, sessionId, {
      jsonrpc: "2.0",
      id: 4,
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
    const resumedData = extractMcpToolJson<{ status: string }>(resumedRes.data);
    expect(resumedData.status).toBe("PENDING_APPROVAL");
  });
});
