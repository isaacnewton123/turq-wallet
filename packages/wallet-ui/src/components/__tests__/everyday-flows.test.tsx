import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentPairView,
  AgentSetupCard,
  AgentsView,
  AuditView,
  PlatformAdapterProvider,
  SettingsView,
  type ClassicAuditReport,
  type PairingSessionPublic,
  type PlatformStellarXdr,
} from "../../index";
import {
  FakeElement,
  findElement,
  findElements,
  setupFakeDom,
  type FakeNode,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const CLASSIC_G = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function isInsideDetails(node: FakeNode | null): boolean {
  let cur = node?.parentNode ?? null;
  while (cur) {
    if (cur instanceof FakeElement && cur.tagName === "DETAILS") {
      return true;
    }
    cur = cur.parentNode;
  }
  return false;
}

function collectPrimaryText(node: FakeNode): string {
  if (node instanceof FakeElement) {
    if (node.tagName === "DETAILS") {
      return "";
    }
    return node.childNodes.map(collectPrimaryText).join(" ");
  }
  return "nodeValue" in node ? String(node.nodeValue ?? "") : "";
}

describe("Refactored upgrade, settings, and assistant flows", () => {
  let dom: ReturnType<typeof setupFakeDom>;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.restoreAllMocks();
  });

  const mount = (node: React.ReactNode) => {
    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(node);
    });
  };

  const makeWallet = (overrides: WalletTestSlices = {}): WalletTestSlices => ({
    surface: "web",
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(1952),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    accountInfo: {
      c_address: WALLET_C,
      network: "testnet",
      deployed: true,
      is_frozen: false,
      ml_dsa_public_key_hex: "aa".repeat(1952),
      max_per_tx_stroops: null,
      balances: [],
    },
    approvals: [],
    relayerGAddress: CLASSIC_G,
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
    announceNotice: vi.fn(),
    refreshWalletState: vi.fn(async () => {}),
    openFreezeModal: vi.fn(),
    startTour: vi.fn(),
    lock: vi.fn(async () => {}),
    wipeVault: vi.fn(async () => {}),
    requestTxApproval: vi.fn(async () => null),
    setAutoLockMinutes: vi.fn(async () => {}),
    ...overrides,
  });

  it("SettingsView hides Remove limit and leaves input empty with placeholder when no limit is set, and pre-fills with Remove limit when active", async () => {
    const adapter = createMockPlatformAdapter({
      extension: {
        connectedSites: {
          list: vi.fn(async () => []),
          disconnect: vi.fn(async () => []),
          disconnectAll: vi.fn(async () => {}),
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(SettingsView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
    });

    const inputUnset = findElement(dom.container, (el) => el.id === "max-pertx-input");
    expect(inputUnset?.value).toBe("");
    expect(inputUnset?.getAttribute("placeholder")).toBeTruthy();
    expect(
      findElement(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove limit"),
      ),
    ).toBeNull();

    // Direct navigation link to /audit exists
    const auditLink = findElement(
      dom.container,
      (el) => el.tagName === "A" && el.getAttribute("href") === "/audit",
    );
    expect(auditLink).not.toBeNull();

    // Primary text has no window.turq jargon
    const primaryText = collectPrimaryText(dom.container);
    expect(primaryText).not.toContain("window.turq");

    // Re-render with active on-chain spending limit (250 XLM)
    act(() => {
      root?.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            {
              value: makeWallet({
                accountInfo: {
                  c_address: WALLET_C,
                  network: "testnet",
                  deployed: true,
                  is_frozen: false,
                  ml_dsa_public_key_hex: "aa".repeat(1952),
                  max_per_tx_stroops: "2500000000",
                  balances: [],
                },
              }),
            },
            React.createElement(SettingsView),
          ),
        ),
      );
    });

    const inputSet = findElement(dom.container, (el) => el.id === "max-pertx-input");
    expect(inputSet?.value).toBe("250");
    const removeBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove limit"),
    );
    expect(removeBtn).not.toBeNull();
    expect(removeBtn?.getAttribute("type")).toBe("button");
  });

  it("AgentPairView surfaces editable label, Daily limit, Max per request, expiration, and Permissions outside details with plain-language copy", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_123",
      user_code: "TRQ-1234",
      client_name: "Claude Desktop",
      client_type: "claude-desktop",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };

    const adapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_123" } },
      services: {
        api: {
          getPairingSession: vi.fn(async () => pairingSession),
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const labelInput = findElement(dom.container, (el) => el.id === "pair-label-input");
    const perTxInput = findElement(dom.container, (el) => el.id === "pair-pertx-input");
    const dailyInput = findElement(dom.container, (el) => el.id === "pair-daily-input");
    const firstScope = findElement(dom.container, (el) => el.id === "pair-scope-read:balances");

    expect(labelInput).not.toBeNull();
    expect(perTxInput).not.toBeNull();
    expect(dailyInput).not.toBeNull();
    expect(firstScope).not.toBeNull();

    // None of the editable controls are hidden inside <details>
    expect(isInsideDetails(labelInput)).toBe(false);
    expect(isInsideDetails(perTxInput)).toBe(false);
    expect(isInsideDetails(dailyInput)).toBe(false);
    expect(isInsideDetails(firstScope)).toBe(false);

    const primaryText = collectPrimaryText(dom.container);
    expect(primaryText).not.toContain("ML-DSA-65");
    expect(primaryText).not.toContain("seed phrase");
    expect(primaryText).toContain("Recovery phrase");
    expect(primaryText).toContain("Daily limit");
    expect(primaryText).toContain("Permissions");
  });

  it("AgentSetupCard and AgentsView keep prompt.md, MCP, and pair_… out of primary copy and inside TechDetails", async () => {
    const adapter = createMockPlatformAdapter({
      services: {
        agentPrompt: {
          buildOneLineAgentPrompt: () => "Set up my AI Assistant with Turq",
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AgentSetupCard, {
            promptText: "Set up my AI Assistant with Turq",
            promptTestId: "agent-setup-overview-prompt",
            instructionsHref: "/agent-setup/prompt.md",
          }),
        ),
      ),
    );

    const promptNode = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "agent-setup-overview-prompt",
    );
    expect(promptNode).not.toBeNull();

    const primaryText = collectPrimaryText(dom.container);
    expect(primaryText).not.toContain("MCP");
    expect(primaryText).not.toContain("prompt.md");
    expect(primaryText).not.toContain("pair_");
    expect(primaryText).toContain("AI Assistant");
    expect(primaryText).toContain("Daily limit");
    expect(primaryText).toContain("Permissions");
    expect(primaryText).toContain("Recovery phrase");

    const techDetails = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "agent-setup-tech-details",
    );
    expect(techDetails).not.toBeNull();
    expect(techDetails?.textContent).toContain("prompt.md");
    expect(techDetails?.textContent).toContain("MCP");

    // Verify AgentsView also renders shared AgentSetupCard with agent-setup-prompt testid
    await act(async () => {
      root?.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: makeWallet() },
            React.createElement(AgentsView),
          ),
        ),
      );
      await Promise.resolve();
    });
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "agent-setup-prompt"),
    ).not.toBeNull();
  });

  it("AuditView moves quick-check presets into TechDetails and removes primary G…/Non-custodial/XDR jargon", async () => {
    const auditReport: ClassicAuditReport = {
      g_address: CLASSIC_G,
      network: "testnet",
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      quantum_vulnerable: true,
      master_key_weight: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      ed25519_signers_count: 1,
      outbound_tx_count_sampled: 3,
      xlm_balance_stroops: "100000000",
      xlm_reserve_stroops: "10000000",
      xlm_migratable_stroops: "90000000",
      assets: [
        {
          code: "USDC",
          issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
          sac_address: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
          sac_deployed: true,
          balance_stroops: "250000000",
          migratable_stroops: "250000000",
          flags: {
            auth_required: false,
            auth_revocable: false,
            auth_clawback_enabled: false,
            auth_immutable: false,
          },
          trustline_authorized: true,
          blocking_reasons: [],
        },
      ],
      recommended_action: "Move funds into your Turq wallet.",
    };

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${CLASSIC_G}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => auditReport),
        },
        loadStellarXdr: vi.fn(
          async () =>
            ({
              encodeTypedScVal: vi.fn(),
              buildClassicMigrationXdrAndCli: () => ({
                unsignedXdrB64: "AAAA_UNSIGNED",
                cliCommand: "stellar contract invoke --id C...",
              }),
            }) as unknown as PlatformStellarXdr,
        ),
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AuditView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const presetButtons = findElements(
      dom.container,
      (el) =>
        el.tagName === "BUTTON" &&
        (el.textContent.includes("USDC Issuer") ||
          el.textContent.includes("Active Testnet sponsor")),
    );
    expect(presetButtons.length).toBe(2);
    for (const btn of presetButtons) {
      expect(isInsideDetails(btn)).toBe(true);
    }

    const primaryText = collectPrimaryText(dom.container);
    expect(primaryText).not.toContain("Non-custodial");
    expect(primaryText).not.toContain("XDR");
    expect(primaryText).not.toContain("G…");
    expect(primaryText).toContain("Copy unsigned transfer");
    expect(primaryText).toContain("Open Stellar Lab");
    expect(primaryText).toContain("never asks for your secret key");

    const tokenPills = findElements(
      dom.container,
      (el) =>
        el.tagName === "LABEL" &&
        (el.textContent.includes("XLM (9.00)") || el.textContent.includes("USDC (25.00)")),
    );
    expect(tokenPills.length).toBe(2);
    for (const pill of tokenPills) {
      expect(pill.getAttribute("class")).toContain("tabular-nums");
    }
  });

  it("AuditView renders server plain copy and blocker details, keeps raw codes in TechDetails, and falls back for older servers", async () => {
    const serverReport: ClassicAuditReport = {
      g_address: CLASSIC_G,
      network: "stellar:testnet",
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      quantum_vulnerable: true,
      master_key_weight: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      ed25519_signers_count: 1,
      outbound_tx_count_sampled: 3,
      xlm_balance_stroops: "100000000",
      xlm_reserve_stroops: "10000000",
      xlm_migratable_stroops: "90000000",
      assets: [
        {
          code: "CORP",
          issuer: CLASSIC_G,
          sac_address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
          sac_deployed: true,
          balance_stroops: "50000000",
          migratable_stroops: "0",
          flags: {
            auth_required: true,
            auth_revocable: false,
            auth_clawback_enabled: false,
            auth_immutable: false,
          },
          trustline_authorized: false,
          blocking_reasons: ["TRUSTLINE_FROZEN", "AUTH_REQUIRED"],
          blocking_reason_details: [
            {
              code: "TRUSTLINE_FROZEN",
              message: "Server plain frozen message.",
            },
            {
              code: "AUTH_REQUIRED",
              message: "Server plain auth message.",
            },
          ],
        },
      ],
      recommended_action: "CRITICAL: Ed25519 public key is already exposed on-chain.",
      recommended_action_plain: "Server plain summary for wallet clients.",
    };

    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${CLASSIC_G}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => serverReport),
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AuditView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const primaryText = collectPrimaryText(dom.container);
    expect(primaryText).toContain("Server plain summary for wallet clients.");
    expect(primaryText).toContain("Server plain frozen message.");
    expect(primaryText).toContain("Server plain auth message.");
    expect(primaryText).not.toContain("Ed25519");
    expect(primaryText).not.toContain("TRUSTLINE_FROZEN");
    expect(primaryText).not.toContain("AUTH_REQUIRED");

    const techDetails = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "audit-tech-details",
    );
    expect(techDetails).not.toBeNull();
    expect(techDetails!.textContent).toContain("EXPOSED_ACTIVE_ED25519");
    expect(techDetails!.textContent).toContain("TRUSTLINE_FROZEN");
    expect(techDetails!.textContent).toContain("AUTH_REQUIRED");

    // Older server response without recommended_action_plain or blocking_reason_details
    const legacyReport: ClassicAuditReport = {
      ...serverReport,
      recommended_action_plain: undefined,
      assets: [
        {
          ...serverReport.assets[0]!,
          blocking_reason_details: undefined,
        },
      ],
    };

    const legacyAdapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${CLASSIC_G}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => legacyReport),
        },
      },
    });

    act(() => {
      root?.unmount();
      root = null;
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: legacyAdapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AuditView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const legacyPrimaryText = collectPrimaryText(dom.container);
    expect(legacyPrimaryText).not.toContain("CRITICAL:");
    expect(legacyPrimaryText).not.toContain("Ed25519");
    expect(legacyPrimaryText).not.toContain("TRUSTLINE_FROZEN");
    expect(legacyPrimaryText).toContain("frozen by its issuer");
    expect(legacyPrimaryText).toContain("approve your Turq wallet");
  });

  it("AuditView hides editable transfer controls for unfunded and zero-balance accounts and suppresses false empty-funds copy on invalid amounts", async () => {
    const unfundedReport: ClassicAuditReport = {
      g_address: CLASSIC_G,
      network: "stellar:testnet",
      exposure_tier: "UNFUNDED",
      quantum_vulnerable: false,
      master_key_weight: 0,
      thresholds: { low: 0, med: 0, high: 0 },
      ed25519_signers_count: 0,
      outbound_tx_count_sampled: 0,
      xlm_balance_stroops: "0",
      xlm_reserve_stroops: "0",
      xlm_migratable_stroops: "0",
      assets: [],
      recommended_action: "INFO: Account is unfunded on ledger.",
      recommended_action_plain:
        "This classic account has not been activated on Stellar yet. Fund your Turq wallet directly instead of activating an older account.",
    };

    const unfundedAdapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${CLASSIC_G}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => unfundedReport),
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: unfundedAdapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AuditView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(findElement(dom.container, (el) => el.id === "migrate-amount-units")).toBeNull();
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "migration-status-card",
      ),
    ).not.toBeNull();

    // Funded account with migratable balance: clearing or exceeding amount shows only inline error
    const fundedReport: ClassicAuditReport = {
      ...unfundedReport,
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      quantum_vulnerable: true,
      master_key_weight: 1,
      ed25519_signers_count: 1,
      xlm_balance_stroops: "100000000",
      xlm_reserve_stroops: "10000000",
      xlm_migratable_stroops: "90000000",
      recommended_action_plain: "Move 9 XLM to your Turq wallet.",
    };

    const fundedAdapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${CLASSIC_G}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => fundedReport),
        },
        loadStellarXdr: vi.fn(
          async () =>
            ({
              encodeTypedScVal: vi.fn(),
              buildClassicMigrationXdrAndCli: () => ({
                unsignedXdrB64: "AAAA_UNSIGNED",
                cliCommand: "stellar contract invoke --id C...",
              }),
            }) as unknown as PlatformStellarXdr,
        ),
      },
    });

    act(() => {
      root?.unmount();
      root = null;
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: fundedAdapter },
        React.createElement(
          WalletTestProvider,
          { value: makeWallet() },
          React.createElement(AuditView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const amountInput = findElement(dom.container, (el) => el.id === "migrate-amount-units");
    expect(amountInput).not.toBeNull();

    const setInputValue = (input: FakeElement, nextValue: string) => {
      input.value = nextValue;
      const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
      expect(reactPropsKey).toBeTruthy();
      const onChange = (
        input as unknown as Record<
          string,
          { onChange?: (e: { target: { value: string } }) => void }
        >
      )[reactPropsKey!]?.onChange;
      expect(typeof onChange).toBe("function");
      onChange!({ target: { value: nextValue } });
    };

    const blurInput = (input: FakeElement) => {
      const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
      expect(reactPropsKey).toBeTruthy();
      const onBlur = (input as unknown as Record<string, { onBlur?: () => void }>)[reactPropsKey!]
        ?.onBlur;
      expect(typeof onBlur).toBe("function");
      onBlur!();
    };

    act(() => {
      setInputValue(amountInput!, "");
    });
    act(() => {
      blurInput(amountInput!);
    });

    const wizard = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "migration-wizard",
    );
    expect(wizard).not.toBeNull();
    expect(wizard!.textContent).toContain("Enter an amount to move.");
    expect(wizard!.textContent).not.toContain("No funds above the minimum");

    act(() => {
      setInputValue(amountInput!, "999");
    });
    act(() => {
      blurInput(amountInput!);
    });
    expect(wizard!.textContent).toContain("Amount exceeds the migratable balance");
    expect(wizard!.textContent).not.toContain("No funds above the minimum");
  });
});
