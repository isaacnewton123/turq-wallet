import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import {
  AgentPairView,
  AgentSetupCard,
  AgentsView,
  AssistantPolicySummary,
  PlatformAdapterProvider,
  resolveTokenLifecycleStatus,
  type ApprovalRecord,
  type PairingSessionPublic,
  type ScopedTokenSummary,
} from "../../index";
import {
  FakeEvent,
  findElement,
  findElements,
  setInputValue,
  toggleCheckbox,
} from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import {
  createMockPlatformAdapter,
  makeAccountInfo,
  makeIdentity,
} from "../../testing/platform-adapter";
import {
  WalletTestProvider,
  createWalletTestSlices,
  type WalletTestSlices,
} from "../../testing/wallet-test-provider";

const WALLET_C = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const RECIPIENT_G = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const CONTRACT_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

const BASE_WALLET_OVERRIDES: WalletTestSlices = {
  identity: makeIdentity(WALLET_C),
  accountInfo: makeAccountInfo({ c_address: WALLET_C, balances: [] }),
};

function makeToken(overrides: Partial<ScopedTokenSummary> = {}): ScopedTokenSummary {
  return {
    token_id: "tok_active_1",
    c_address: WALLET_C,
    label: "Claude Desktop",
    scopes: ["read:balances", "read:activity", "propose:transfer"],
    per_tx_limit_stroops: "250000000",
    daily_limit_stroops: "1000000000",
    daily_spent_or_pending_stroops: "200000000",
    allowed_recipients: [RECIPIENT_G],
    allowed_contracts: [CONTRACT_C],
    expires_at: "2027-03-15T12:00:00Z",
    revoked_at: null,
    created_at: "2026-12-30T00:00:00Z",
    ...overrides,
  };
}

describe("Shared AssistantPolicySummary, AgentsView inspector, and AgentSetupCard pairing", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    dom = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await dom.cleanup();
    vi.restoreAllMocks();
  });

  const mount = (node: React.ReactNode) => {
    act(() => {
      dom.root.render(node);
    });
  };

  it("AgentPairView renders live AssistantPolicySummary and removes read-access claim when all read:* scopes are unchecked", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_live_1",
      user_code: "TRQ-7788",
      client_name: "Cursor",
      client_type: "cursor",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "read:activity", "propose:transfer"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };

    const adapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_live_1" } },
      services: {
        api: {
          getPairingSession: vi.fn(async () => pairingSession),
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentPairView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const summary = () =>
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "pair-policy-summary");
    expect(summary()?.textContent).toContain("See your balances and activity");
    expect(summary()?.textContent).toContain("Propose actions for your approval");
    expect(summary()?.textContent).toContain("View balances");
    expect(summary()?.textContent).toContain("View activity");

    // Uncheck both read:* checkboxes
    const readBalances = findElement(dom.container, (el) => el.id === "pair-scope-read:balances");
    const readActivity = findElement(dom.container, (el) => el.id === "pair-scope-read:activity");
    expect(readBalances).not.toBeNull();
    expect(readActivity).not.toBeNull();

    act(() => {
      toggleCheckbox(readBalances!);
      toggleCheckbox(readActivity!);
    });

    expect(summary()?.textContent).not.toContain("See your balances and activity");
    expect(summary()?.textContent).not.toContain("Read selected wallet info");
    expect(summary()?.textContent).toContain("Propose actions for your approval");
    expect(summary()?.textContent).toContain("Propose transfers");
  });

  it("AgentsView filters Active vs Disconnected assistants and restores empty-state CTAs when zero active assistants remain", async () => {
    const revokedOnly = makeToken({
      token_id: "tok_revoked_1",
      label: "Old Assistant",
      revoked_at: "2026-12-20T00:00:00Z",
    });

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=connected") },
      services: {
        api: {
          listTokens: vi.fn(async () => [revokedOnly]),
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Connected tab defaults to Active filter -> 0 active tokens -> shows Connect CTA and hides revoked row
    const activeFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-active",
    );
    const disconnectedFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-disconnected",
    );
    expect(activeFilter?.getAttribute("aria-pressed")).toBe("true");
    expect(disconnectedFilter?.getAttribute("aria-pressed")).toBe("false");
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "token-row-tok_revoked_1",
      ),
    ).toBeNull();

    // Both Requests and Connected panels show the "Connect an AI Assistant" CTA when activeTokensCount === 0
    const connectCtas = findElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Connect an AI Assistant"),
    );
    expect(connectCtas.length).toBe(2);

    // Switching to Disconnected filter reveals the revoked assistant row
    act(() => {
      disconnectedFilter?.dispatchEvent(new FakeEvent("click"));
    });

    expect(disconnectedFilter?.getAttribute("aria-pressed")).toBe("true");
    const revokedRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-row-tok_revoked_1",
    );
    expect(revokedRow).not.toBeNull();
    expect(revokedRow?.textContent).toContain("Old Assistant");
    expect(revokedRow?.textContent).toContain("Disconnected");
  });

  it("AgentsView Manage button opens native AccessibleDialog inspector with full policy details and two-step Disconnect confirmation", async () => {
    const activeToken = makeToken();
    const pendingApproval: ApprovalRecord = {
      approval_id: "apr_pending_1",
      c_address: WALLET_C,
      token_id: activeToken.token_id,
      kind: "transfer",
      status: "PENDING_APPROVAL",
      asset_or_contract: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      method: "transfer",
      recipient: RECIPIENT_G,
      amount_stroops: "50000000",
      args_json: {},
      unsigned_xdr: "",
      risk_flags: [],
      summary: "Send 5 XLM",
      tx_hash: null,
      error_message: null,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };

    const revokeToken = vi.fn(async (tokenId: string) => ({
      token_id: tokenId,
      revoked: true,
      cancelled_approvals: 1,
    }));

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=connected") },
      services: {
        api: {
          listTokens: vi.fn(async () => [activeToken]),
          revokeToken,
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider
          value={createWalletTestSlices({
            ...BASE_WALLET_OVERRIDES,
            approvals: [pendingApproval],
          })}
        >
          <AgentsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const manageBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === `manage-token-${activeToken.token_id}`,
    );
    expect(manageBtn).not.toBeNull();

    await act(async () => {
      manageBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const dialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.tagName).toBe("DIALOG");
    // Modern Web Guidance: native modal dialog must not add role="dialog" or aria-modal
    expect(dialog?.getAttribute("role")).toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBeNull();
    expect(dialog?.textContent).toContain("Claude Desktop");
    expect(dialog?.textContent).toContain("View balances");
    expect(dialog?.textContent).toContain("Propose transfers");
    expect(dialog?.textContent).toContain(truncateStrKey(RECIPIENT_G, 6, 5));
    expect(dialog?.textContent).toContain(truncateStrKey(CONTRACT_C, 6, 5));
    expect(dialog?.textContent).not.toContain(RECIPIENT_G);
    expect(dialog?.textContent).not.toContain(CONTRACT_C);
    expect(dialog?.textContent).toContain("100.00 XLM");
    expect(dialog?.textContent).toContain("25.00 XLM");

    // Expanding InspectableAddress buttons reveals full 56-character addresses
    const inspectButtons = findElements(
      dialog!,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-expanded") === "false",
    );
    expect(inspectButtons).toHaveLength(2);
    await act(async () => {
      for (const btn of inspectButtons) {
        btn.dispatchEvent(new FakeEvent("click"));
      }
    });
    expect(dialog?.textContent).toContain(RECIPIENT_G);
    expect(dialog?.textContent).toContain(CONTRACT_C);

    // Reserved-space warning exists in layout before clicking Disconnect, hidden via visibility
    const warning = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-disconnect-warning",
    );
    expect(warning).not.toBeNull();
    expect(warning?.className).toContain("invisible");
    expect(revokeToken).not.toHaveBeenCalled();

    // First click on Disconnect reveals confirmation without revoking yet, and focuses safe Cancel
    const disconnectBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn",
    );
    await act(async () => {
      disconnectBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(revokeToken).not.toHaveBeenCalled();
    expect(warning?.className).toContain("visible");
    expect(warning?.textContent).toContain("Claude Desktop");
    expect(warning?.textContent).toContain("1 waiting request");

    const cancelBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-cancel-disconnect-btn",
    );
    expect(cancelBtn).not.toBeNull();
    expect(cancelBtn?.getAttribute("aria-describedby")).toBe("assistant-disconnect-warning");
    expect(dom.doc.activeElement).toBe(cancelBtn);

    // Second confirmation step invokes revokeToken
    const confirmBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-confirm-disconnect-btn",
    );
    expect(confirmBtn).not.toBeNull();
    await act(async () => {
      confirmBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(revokeToken).toHaveBeenCalledTimes(1);
    expect(revokeToken).toHaveBeenCalledWith(activeToken.token_id, expect.any(Function));
  });

  it("AgentsView disconnect confirmation restores focus to Disconnect on Cancel and preserves AccessibleDialog focus restoration on close", async () => {
    const activeToken = makeToken();
    const listTokens = vi.fn(async () => [activeToken]);

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/agents",
        searchParams: new URLSearchParams("tab=connected"),
      },
      services: {
        api: {
          listTokens,
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const manageBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === `manage-token-${activeToken.token_id}`,
    );
    expect(manageBtn).not.toBeNull();
    manageBtn!.focus();

    await act(async () => {
      manageBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const dialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
    );
    expect(dialog).not.toBeNull();

    // Focus and click Disconnect -> moves focus to Cancel
    const disconnectBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn",
    );
    expect(disconnectBtn).not.toBeNull();
    disconnectBtn!.focus();

    await act(async () => {
      disconnectBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const cancelBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-cancel-disconnect-btn",
    );
    expect(cancelBtn).not.toBeNull();
    expect(dom.doc.activeElement).toBe(cancelBtn);
    expect(dom.doc.activeElement?.isConnected).toBe(true);

    // Focus and click Cancel -> restores focus to remounted Disconnect button
    cancelBtn!.focus();
    await act(async () => {
      cancelBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const disconnectBtnAfterCancel = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn",
    );
    expect(disconnectBtnAfterCancel).not.toBeNull();
    expect(dom.doc.activeElement).toBe(disconnectBtnAfterCancel);
    expect(dom.doc.activeElement?.isConnected).toBe(true);

    // Re-enter disconnect confirmation, then close dialog -> AccessibleDialog restores focus to Manage trigger
    disconnectBtnAfterCancel!.focus();
    await act(async () => {
      disconnectBtnAfterCancel?.dispatchEvent(new FakeEvent("click"));
    });

    const cancelBtnAgain = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-cancel-disconnect-btn",
    );
    expect(dom.doc.activeElement).toBe(cancelBtnAgain);

    const closeBtn = findElement(
      dialog!,
      (el) => el.getAttribute("aria-label") === "Close assistant inspector",
    );
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      closeBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
      ),
    ).toBeNull();
    expect(dom.doc.activeElement).toBe(manageBtn);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
  });

  it("AgentSetupCard renders built-in pairing input on web and navigates for both links and session IDs", async () => {
    const push = vi.fn();
    const adapter = createMockPlatformAdapter({
      navigation: {
        push,
        pairingHref: (id, code) =>
          code ? `/pair/${id}?code=${encodeURIComponent(code)}` : `/pair/${id}`,
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentSetupCard promptText="Set up Turq Wallet" />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const form = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "agent-setup-pairing-form",
    );
    const input = findElement(dom.container, (el) => el.id === "pairing-link-input");
    expect(form).not.toBeNull();
    expect(input).not.toBeNull();

    // Invalid input shows inline error and focuses input
    act(() => {
      setInputValue(input!, "not-a-pairing-link");
    });
    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(push).not.toHaveBeenCalled();
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.focused).toBe(true);

    // Full pairing URL navigates with id and code
    act(() => {
      setInputValue(input!, "https://app.turqwallet.xyz/pair/pair_abc123?code=TRQ-4242");
    });
    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(push).toHaveBeenCalledWith("/pair/pair_abc123?code=TRQ-4242");

    // Raw session ID navigates directly
    act(() => {
      setInputValue(input!, "pair_xyz999");
    });
    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(push).toHaveBeenCalledWith("/pair/pair_xyz999");
  });

  it("AssistantPolicySummary renders empty allowlist labels when arrays are empty", () => {
    mount(
      <AssistantPolicySummary
        scopes={["read:balances"]}
        dailyLimit="50 XLM"
        perTxLimit="10 XLM"
        expiresAt="2027-01-01T00:00:00Z"
        allowedRecipients={[]}
        allowedContracts={[]}
      />,
    );

    const text = dom.container.textContent;
    expect(text).toContain("See your balances and activity");
    expect(text).toContain("Read-only assistant session");
    expect(text).toContain("Any recipient");
    expect(text).toContain("Any app");
    const timeEl = findElement(dom.container, (el) => el.tagName === "TIME");
    expect(timeEl?.getAttribute("datetime")).toBe("2027-01-01T00:00:00Z");
  });

  it("AssistantPolicySummary renders friendly names for known contracts alongside InspectableAddress controls", () => {
    mount(
      <AssistantPolicySummary
        scopes={["read:balances", "propose:transfer"]}
        allowedRecipients={[RECIPIENT_G]}
        allowedContracts={[NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET, CONTRACT_C]}
      />,
    );

    const text = dom.container.textContent;
    expect(text).toContain("Stellar Lumens (XLM)");
    expect(text).toContain("USD Coin (USDC)");
    expect(text).toContain(truncateStrKey(NATIVE_XLM_SAC_TESTNET, 6, 5));
    expect(text).toContain(truncateStrKey(USDC_SAC_TESTNET, 6, 5));
    expect(text).toContain(truncateStrKey(CONTRACT_C, 6, 5));
    expect(text).toContain(truncateStrKey(RECIPIENT_G, 6, 5));
    expect(text).not.toContain(NATIVE_XLM_SAC_TESTNET);
    expect(text).not.toContain(USDC_SAC_TESTNET);
    expect(text).not.toContain(CONTRACT_C);
    expect(text).not.toContain(RECIPIENT_G);

    const buttons = findElements(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-expanded") === "false",
    );
    expect(buttons).toHaveLength(4);
    for (const btn of buttons) {
      expect(btn.getAttribute("translate")).toBe("no");
    }

    act(() => {
      buttons[1]?.dispatchEvent(new FakeEvent("click"));
    });
    expect(buttons[1]?.getAttribute("aria-expanded")).toBe("true");
    expect(dom.container.textContent).toContain(NATIVE_XLM_SAC_TESTNET);
  });

  it("resolveTokenLifecycleStatus prefers server status over local clock and falls back cleanly when omitted", () => {
    const nowMs = Date.parse("2027-01-01T12:00:00Z");

    // Server status wins even when local expires_at disagrees (clock skew).
    expect(
      resolveTokenLifecycleStatus(
        {
          status: "expired",
          revoked_at: null,
          expires_at: "2099-01-01T00:00:00Z",
        },
        nowMs,
      ),
    ).toBe("expired");
    expect(
      resolveTokenLifecycleStatus(
        {
          status: "active",
          revoked_at: null,
          expires_at: "2020-01-01T00:00:00Z",
        },
        nowMs,
      ),
    ).toBe("active");
    expect(
      resolveTokenLifecycleStatus(
        {
          status: "revoked",
          revoked_at: null,
          expires_at: "2099-01-01T00:00:00Z",
        },
        nowMs,
      ),
    ).toBe("revoked");

    // Fallback when status is omitted (rolling deployment / older server).
    expect(
      resolveTokenLifecycleStatus(
        {
          revoked_at: "2026-12-01T00:00:00Z",
          expires_at: "2099-01-01T00:00:00Z",
        },
        nowMs,
      ),
    ).toBe("revoked");
    expect(
      resolveTokenLifecycleStatus(
        {
          revoked_at: null,
          expires_at: "2027-01-01T12:00:00Z",
        },
        nowMs,
      ),
    ).toBe("expired");
    expect(
      resolveTokenLifecycleStatus(
        {
          revoked_at: null,
          expires_at: "2026-12-31T23:59:59Z",
        },
        nowMs,
      ),
    ).toBe("expired");
    expect(
      resolveTokenLifecycleStatus(
        {
          revoked_at: null,
          expires_at: "not-a-date",
        },
        nowMs,
      ),
    ).toBe("expired");
    expect(
      resolveTokenLifecycleStatus(
        {
          revoked_at: null,
          expires_at: "2027-01-01T12:00:01Z",
        },
        nowMs,
      ),
    ).toBe("active");
  });

  it("AgentsView moves expired tokens to Inactive, shows Expired badges and past-tense copy, and hides disconnect in the inspector", async () => {
    const activeToken = makeToken({
      token_id: "tok_active_live",
      label: "Active Assistant",
      expires_at: "2099-03-15T12:00:00Z",
      status: "active",
    });
    const expiredToken = makeToken({
      token_id: "tok_expired_1",
      label: "Expired Assistant",
      expires_at: "2025-05-10T12:00:00Z",
      revoked_at: null,
      status: "expired",
    });
    const revokedToken = makeToken({
      token_id: "tok_revoked_2",
      label: "Revoked Assistant",
      expires_at: "2099-03-15T12:00:00Z",
      revoked_at: "2026-12-20T00:00:00Z",
      status: "revoked",
    });

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=connected") },
      services: {
        api: {
          listTokens: vi.fn(async () => [activeToken, expiredToken, revokedToken]),
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-active",
    );
    const inactiveFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-disconnected",
    );

    // Only the 1 active token counts toward Active; expired + revoked are in Inactive (2).
    expect(activeFilter?.textContent).toContain("1");
    expect(inactiveFilter?.textContent).toContain("2");
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "token-row-tok_active_live",
      ),
    ).not.toBeNull();
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "token-row-tok_expired_1",
      ),
    ).toBeNull();

    // Switch to Inactive filter -> expired and revoked rows appear.
    act(() => {
      inactiveFilter?.dispatchEvent(new FakeEvent("click"));
    });

    const expiredRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-row-tok_expired_1",
    );
    expect(expiredRow).not.toBeNull();
    expect(expiredRow?.textContent).toContain("Expired Assistant");
    expect(expiredRow?.textContent).toContain("Expired");
    expect(expiredRow?.textContent).not.toContain("Connected");
    expect(expiredRow?.textContent).not.toContain("Expires");
    // No green active dot on expired rows.
    expect(findElement(expiredRow!, (el) => el.className.includes("bg-accent"))).toBeNull();

    // Open inspector modal for the expired assistant.
    const manageExpiredBtn = findElement(
      expiredRow!,
      (el) => el.getAttribute("data-testid") === "manage-token-tok_expired_1",
    );
    expect(manageExpiredBtn).not.toBeNull();
    await act(async () => {
      manageExpiredBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const dialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Expired Assistant");
    expect(dialog?.textContent).toContain("Expired");
    expect(dialog?.textContent).not.toContain("Connected");

    // AssistantPolicySummary shows past-tense "Expired" label rather than "Expires".
    const policySummary = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "inspector-policy-summary",
    );
    expect(policySummary).not.toBeNull();
    expect(policySummary?.textContent).toContain("Expired");
    expect(policySummary?.textContent).not.toContain("Expires");

    // Disconnect controls and warning are hidden for expired tokens.
    expect(
      findElement(dialog!, (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn"),
    ).toBeNull();
    expect(
      findElement(
        dialog!,
        (el) => el.getAttribute("data-testid") === "inspector-disconnect-warning",
      ),
    ).toBeNull();
  });

  it("AgentsView trusts server status under client clock skew and falls back to expires_at when status is omitted", async () => {
    // Server says expired despite far-future expires_at (client clock lagging behind server).
    const skewExpiredToken = makeToken({
      token_id: "tok_skew_expired",
      label: "Skewed Expired",
      expires_at: "2099-01-01T00:00:00Z",
      revoked_at: null,
      status: "expired",
    });
    // Server says active despite past expires_at (client clock ahead of server).
    const skewActiveToken = makeToken({
      token_id: "tok_skew_active",
      label: "Skewed Active",
      expires_at: "2020-01-01T00:00:00Z",
      revoked_at: null,
      status: "active",
    });
    // Legacy server omits status; local expires_at in the past falls back to expired.
    const legacyExpiredToken = makeToken({
      token_id: "tok_legacy_expired",
      label: "Legacy Expired",
      expires_at: "2020-01-01T00:00:00Z",
      revoked_at: null,
    });

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=connected") },
      services: {
        api: {
          listTokens: vi.fn(async () => [skewExpiredToken, skewActiveToken, legacyExpiredToken]),
        },
      },
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={createWalletTestSlices(BASE_WALLET_OVERRIDES)}>
          <AgentsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-active",
    );
    const inactiveFilter = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "connected-filter-disconnected",
    );

    // Only skewActiveToken is active (count = 1); skewExpiredToken and legacyExpiredToken are inactive (count = 2).
    expect(activeFilter?.textContent).toContain("1");
    expect(inactiveFilter?.textContent).toContain("2");

    const skewActiveRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-row-tok_skew_active",
    );
    expect(skewActiveRow).not.toBeNull();
    expect(skewActiveRow?.textContent).toContain("Connected");
    expect(skewActiveRow?.textContent).toContain("Expires");

    // Inspect skewActiveToken -> shows Connected, future-tense Expires, and Disconnect button.
    const manageActiveBtn = findElement(
      skewActiveRow!,
      (el) => el.getAttribute("data-testid") === "manage-token-tok_skew_active",
    );
    await act(async () => {
      manageActiveBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const activeDialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
    );
    expect(activeDialog?.textContent).toContain("Connected");
    expect(
      findElement(
        activeDialog!,
        (el) => el.getAttribute("data-testid") === "inspector-policy-summary",
      )?.textContent,
    ).toContain("Expires");
    expect(
      findElement(
        activeDialog!,
        (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn",
      ),
    ).not.toBeNull();

    // Close modal and switch to Inactive filter to verify both skewExpiredToken and legacyExpiredToken.
    const closeBtn = findElement(
      activeDialog!,
      (el) => el.getAttribute("aria-label") === "Close assistant inspector",
    );
    await act(async () => {
      closeBtn?.dispatchEvent(new FakeEvent("click"));
    });
    act(() => {
      inactiveFilter?.dispatchEvent(new FakeEvent("click"));
    });

    const skewExpiredRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-row-tok_skew_expired",
    );
    const legacyExpiredRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-row-tok_legacy_expired",
    );
    expect(skewExpiredRow?.textContent).toContain("Expired");
    expect(skewExpiredRow?.textContent).not.toContain("Connected");
    expect(legacyExpiredRow?.textContent).toContain("Expired");
    expect(legacyExpiredRow?.textContent).not.toContain("Connected");
  });

  it("AssistantPolicySummary renders past-tense Expired label for past timestamps", () => {
    mount(<AssistantPolicySummary scopes={["read:balances"]} expiresAt="2020-01-01T00:00:00Z" />);

    const text = dom.container.textContent;
    expect(text).toContain("Expired");
    expect(text).not.toContain("Expires");
  });
});
