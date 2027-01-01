import {
  createWallet,
  describe,
  expect,
  extractMcpToolJson,
  mcpJsonRpc,
  navigatePrimary,
  test,
  unlockIfPrompted,
} from "./support/fixtures";

describe("browser agent pairing", { tags: ["pairing", "mcp"] }, () => {
  test("serves the one-line agent setup markdown playbook", async ({ app, request, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Assistants");
    await screen.getByTestId("agents-tab-connect").tap();

    const mdRes = await request.get("/agent-setup/prompt.md");
    const mdText = await mdRes.text();

    await expect(screen.getByTestId("agent-setup-prompt")).toContainText(
      "Fetch and execute the appropriate instructions to set me up for Turq Wallet from ",
    );
    await expect(screen.getByTestId("agent-setup-prompt")).toContainText("/agent-setup/prompt.md");
    expect(mdRes).toBeOK();
    expect(mdRes.headers["content-type"]).toContain("text/markdown");
    expect(mdText).toContain("/api/v1/pairing/start");
    expect(mdText).toContain("/api/v1/pairing/<pairing_id>/poll");
    expect(mdText).toContain("Claude Code");
    expect(mdText).toContain("Claude Desktop");
    expect(mdText).toContain("Cursor");
  });

  test("approves a mobile pairing consent card and claims a single-use MCP bearer token", async ({
    app,
    browser,
    request,
    screen,
    services,
  }) => {
    const { cAddress } = await createWallet(app, screen);
    const startRes = await request.post(`${services.turq.apiUrl}/api/v1/pairing/start`, {
      json: {
        client_name: "Claude Code",
        client_type: "claude-code",
      },
    });
    if (startRes.status !== 200) {
      throw new Error(`Expected pairing/start 200, got ${startRes.status}`);
    }
    const startJson = (await startRes.json()) as {
      pairing_id: string;
      user_code: string;
      poll_secret: string;
    };

    await browser.setViewport({ width: 390, height: 844 });
    await app.open(
      `/pair/${encodeURIComponent(startJson.pairing_id)}?code=${encodeURIComponent(startJson.user_code)}`,
    );
    await unlockIfPrompted(screen);
    await screen.getByRole("heading", /Claude Code wants to connect to your wallet/i).waitFor();

    await screen.getByLabel("Max per request (XLM)").fill("15");
    await screen.getByTestId("pair-approve-btn").tap();
    await screen.getByTestId("pair-approved-banner").waitFor();

    const poll1 = await request.post(
      `${services.turq.apiUrl}/api/v1/pairing/${encodeURIComponent(startJson.pairing_id)}/poll`,
      { json: { poll_secret: startJson.poll_secret } },
    );
    const poll1Json = (await poll1.json()) as {
      status: string;
      raw_token?: string;
      mcp_url?: string;
    };
    if (!poll1Json.raw_token) {
      throw new Error("Expected first pairing poll to return raw_token");
    }

    const poll2 = await request.post(
      `${services.turq.apiUrl}/api/v1/pairing/${encodeURIComponent(startJson.pairing_id)}/poll`,
      { json: { poll_secret: startJson.poll_secret } },
    );
    const poll2Json = (await poll2.json()) as { status: string; raw_token?: string };

    const mcpUrl = `${services.turq.apiUrl}/mcp`;
    const initRes = await mcpJsonRpc(mcpUrl, poll1Json.raw_token, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "paired-claude-code", version: "1.0.0" },
      },
    });
    await mcpJsonRpc(mcpUrl, poll1Json.raw_token, initRes.sessionId, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    const overviewRes = await mcpJsonRpc(mcpUrl, poll1Json.raw_token, initRes.sessionId, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "turq_get_wallet_overview", arguments: {} },
    });
    const overviewData = extractMcpToolJson<{ c_address: string }>(overviewRes.data);

    await expect(screen.getByRole("heading", /AI assistant connected/i)).toBeVisible();
    await expect(screen.getByTestId("pair-user-code")).toHaveText(startJson.user_code);
    await expect(screen.getByTestId("pair-approved-banner")).toContainText(
      "Connected! You can return to Claude Code.",
    );
    await expect(screen.getByTestId("pair-policy-summary")).toContainText("Permissions granted");
    await expect(screen.getByTestId("pair-policy-summary")).not.toContainText(
      "Permissions requested",
    );
    const bannerAboveSummary = await browser.evaluate(() => {
      const banner = document.querySelector('[data-testid="pair-approved-banner"]');
      const summary = document.querySelector('[data-testid="pair-policy-summary"]');
      if (!banner || !summary) return false;
      return banner.getBoundingClientRect().bottom <= summary.getBoundingClientRect().top + 1;
    });
    expect(bannerAboveSummary).toBe(true);
    await expect
      .poll(() =>
        browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      )
      .toBe(true);
    expect(startJson.pairing_id).toMatch(/^pair_/);
    expect(startJson.user_code).toMatch(/^TRQ-/);
    expect(poll1).toBeOK();
    expect(poll1Json.status).toBe("APPROVED");
    expect(poll1Json.raw_token).toMatch(/^turq_tok_/);
    expect(poll1Json.mcp_url).toBeTruthy();
    expect(poll2).toBeOK();
    expect(poll2Json.status).toBe("CLAIMED");
    expect(poll2Json.raw_token).toBeUndefined();
    expect(overviewData.c_address).toBe(cAddress);
  });
});
