import { readdirSync, readFileSync } from "node:fs";
import path, { resolve } from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentPairView,
  AgentSetupCard,
  AgentsView,
  AuditView,
  ExploreView,
  InspectableAddress,
  KeyRotationModal,
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  ReceiveModal,
  RecoveryPhraseModal,
  ResetWalletModal,
  SendSignView,
  SettingsView,
  SorobanAuthReviewRows,
  SorobanTransactionReviewRows,
  TokenDetailSheet,
  WalletTour,
  type ApprovalRecord,
  type ClassicAuditReport,
  type ScopedTokenSummary,
} from "../../index";
import {
  FakeEvent,
  findElement,
  findElements,
  setInputValue,
  type FakeElement,
} from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import {
  WalletTestProvider,
  createWalletTestSlices,
  type WalletTestSlices,
} from "../../testing/wallet-test-provider";

const currentDir = import.meta.dirname;
const baseCss = readFileSync(resolve(currentDir, "../../styles/base.css"), "utf8");

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

const DEFAULT_WALLET_OVERRIDES: WalletTestSlices = {
  accountInfo: makeAccountInfo({
    c_address: WALLET_C,
    balances: [
      {
        asset: "XLM",
        sac_address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
        amount_stroops: "1000000000",
        display: "100.00",
      },
    ],
  }),
};

describe("Semantic HTML and control regression checks", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    dom = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await dom.cleanup();
  });

  function mount(element: React.ReactElement): void {
    act(() => {
      dom.root.render(element);
    });
  }

  it("defines .turq-meter styles and Forced Colors Mode rules in base.css", () => {
    expect(baseCss).toMatch(/\.turq-meter\s*\{[^}]*appearance:\s*none;/s);
    expect(baseCss).toContain(".turq-meter::-webkit-meter-bar");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-optimum-value");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-suboptimum-value");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-even-less-good-value");
    expect(baseCss).toContain(".turq-meter::-moz-meter-bar");

    const forcedColorsMatch = baseCss.match(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*?)\n\s*\}\n\n\s*\.turq-scroll/,
    );
    expect(forcedColorsMatch).not.toBeNull();
    const forcedColorsBlock = forcedColorsMatch?.[1] ?? "";
    expect(forcedColorsBlock).toContain(".turq-meter");
    expect(forcedColorsBlock).toContain("Canvas");
    expect(forcedColorsBlock).toContain("ButtonBorder");
    expect(forcedColorsBlock).toContain("Highlight");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-bar");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-optimum-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-suboptimum-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-even-less-good-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-moz-meter-bar");
  });

  it("renders a native <meter> with turq-meter for daily spending quota in AgentsView", async () => {
    const token: ScopedTokenSummary = {
      token_id: "tok-1",
      c_address: WALLET_C,
      label: "Research Assistant",
      scopes: ["read:balances", "propose:transfer"],
      per_tx_limit_stroops: "50000000",
      daily_limit_stroops: "200000000",
      daily_spent_or_pending_stroops: "50000000",
      allowed_recipients: [],
      allowed_contracts: [],
      created_at: "2026-01-01T00:00:00Z",
      expires_at: "2099-01-01T00:00:00Z",
      revoked_at: null,
    };

    const adapter = createMockPlatformAdapter({
      services: {
        api: {
          listTokens: vi.fn(async () => [token]),
        },
      },
    });
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AgentsView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const meter = findElement(dom.container, (el) => el.tagName === "METER");
    expect(meter).not.toBeNull();
    expect(meter?.getAttribute("min")).toBe("0");
    expect(meter?.getAttribute("max")).toBe("100");
    expect(meter?.getAttribute("value")).toBe("25");
    expect(meter?.getAttribute("aria-label")).toBe("Research Assistant daily limit used");
    expect(meter?.className).toContain("turq-meter");
    expect(findElement(dom.container, (el) => el.tagName === "PROGRESS")).toBeNull();
  });

  it("wraps the classic Stellar account lookup form in a named <search> landmark in AuditView", () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <AuditView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toMatch(
      /<search aria-label="Check classic Stellar account"><form[^>]*>[\s\S]*id="audit-g-input"[\s\S]*<\/form><\/search>/,
    );
  });

  it("renders OnboardingStudio recovery phrase as a semantic <ol> with <li> items and aria-hidden index numbers", async () => {
    const words = Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`);
    const adapter = createMockPlatformAdapter({
      services: {
        cryptoWorker: {
          generateMnemonic: vi.fn(async () => words.join(" ")),
        },
      },
    });
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      status: "no_vault",
      identity: null,
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const createBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const pwInput = findElement(dom.container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(dom.container, (el) => el.id === "onboard-password-confirm");
    const pwForm = findElement(dom.container, (el) => el.tagName === "FORM");
    act(() => {
      setInputValue(pwInput!, "strongpass123");
      setInputValue(confirmInput!, "strongpass123");
    });
    await act(async () => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const grid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "mnemonic-grid",
    );
    expect(grid).not.toBeNull();
    expect(grid?.tagName).toBe("OL");
    expect(grid?.className).toContain("list-none");

    const items = findElements(grid!, (el) => el.tagName === "LI");
    expect(items).toHaveLength(24);
    expect(items[0]?.getAttribute("translate")).toBe("no");

    const firstIndexSpan = findElement(items[0]!, (el) => el.tagName === "SPAN");
    expect(firstIndexSpan?.getAttribute("aria-hidden")).toBe("true");
    expect(firstIndexSpan?.textContent.trim()).toBe("1.");
  });

  it("applies NON_PROSE_INPUT_PROPS to #transfer-amount in SendSignView", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    const xlmRow = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("XLM"),
    );
    expect(xlmRow).not.toBeNull();
    await act(async () => {
      xlmRow?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const amountInput = findElement(dom.container, (el) => el.id === "transfer-amount");
    expect(amountInput).not.toBeNull();
    expect(amountInput?.getAttribute("autocorrect")).toBe("off");
    expect(amountInput?.getAttribute("autocapitalize")).toBe("none");
    expect(amountInput?.getAttribute("spellcheck")).toBe("false");
  });

  it('omits role="status" from the static Testnet pill in PortfolioView', () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <PortfolioView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain("Testnet");
    expect(html).not.toMatch(/<span[^>]*role="status"[^>]*>[\s\S]*?Testnet/);
  });

  it("exports InspectableAddress from @turq/wallet-ui index", () => {
    const html = renderToStaticMarkup(
      <InspectableAddress value={WALLET_C} label="Contract address" align="start" />,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('translate="no"');
    expect(html).not.toContain('title="');
  });

  it("renders pending approvals and scoped tokens as semantic <ul>/<li> lists with list-none m-0 p-0 in AgentsView", async () => {
    const pendingApproval: ApprovalRecord = {
      approval_id: "apr_pending_1",
      c_address: WALLET_C,
      token_id: "tok-1",
      kind: "transfer",
      status: "PENDING_APPROVAL",
      asset_or_contract: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      method: "transfer",
      recipient: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
      amount_stroops: "50000000",
      args_json: {},
      unsigned_xdr: "",
      risk_flags: [],
      summary: "Send 5 XLM to Alice",
      tx_hash: null,
      error_message: null,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const tokens: ScopedTokenSummary[] = Array.from({ length: 2 }, (_, idx) => ({
      token_id: `tok-${idx + 1}`,
      c_address: WALLET_C,
      label: `Assistant ${idx + 1}`,
      scopes: ["read:balances"],
      per_tx_limit_stroops: "50000000",
      daily_limit_stroops: "200000000",
      daily_spent_or_pending_stroops: "50000000",
      allowed_recipients: [],
      allowed_contracts: [],
      created_at: "2026-01-01T00:00:00Z",
      expires_at: "2099-01-01T00:00:00Z",
      revoked_at: null,
    }));

    const adapter = createMockPlatformAdapter({
      services: {
        api: {
          listTokens: vi.fn(async () => tokens),
        },
      },
    });
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      approvals: [pendingApproval],
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AgentsView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const pendingList = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pending-approvals-list",
    );
    expect(pendingList?.tagName).toBe("UL");
    expect(pendingList?.className).toContain("list-none");
    expect(pendingList?.className).toContain("m-0");
    expect(pendingList?.className).toContain("p-0");
    const pendingItem = findElement(
      pendingList!,
      (el) => el.getAttribute("data-testid") === "pending-approval-apr_pending_1",
    );
    expect(pendingItem?.tagName).toBe("LI");

    const tokensList = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "scoped-tokens-list",
    );
    expect(tokensList?.tagName).toBe("UL");
    expect(tokensList?.className).toContain("list-none");
    expect(tokensList?.className).toContain("m-0");
    expect(tokensList?.className).toContain("p-0");
    const firstTokenItem = findElement(
      tokensList!,
      (el) => el.getAttribute("data-testid") === "token-row-tok-1",
    );
    const secondTokenItem = findElement(
      tokensList!,
      (el) => el.getAttribute("data-testid") === "token-row-tok-2",
    );
    expect(firstTokenItem?.tagName).toBe("LI");
    expect(secondTokenItem?.tagName).toBe("LI");

    const agentsSource = readFileSync(resolve(currentDir, "../views/agents-view.tsx"), "utf8");
    expect(agentsSource).toMatch(
      /<li[\s\S]*?data-testid=\{`token-row-\$\{tok\.token_id\}`\}[\s\S]*?turq-deferred-row[\s\S]*?--turq-row-intrinsic-height/,
    );
  });

  it("renders classic account assets as semantic <ul>/<li> and marks technical values translate=no in AuditView", async () => {
    const report: ClassicAuditReport = {
      g_address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
      network: "testnet",
      quantum_vulnerable: true,
      outbound_tx_count_sampled: 3,
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      master_key_weight: 1,
      ed25519_signers_count: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      xlm_balance_stroops: "500000000",
      xlm_reserve_stroops: "150000000",
      xlm_migratable_stroops: "350000000",
      recommended_action: "Migrate soon",
      assets: [
        {
          code: "USDC",
          issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
          sac_address: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
          sac_deployed: true,
          balance_stroops: "250000000",
          migratable_stroops: "250000000",
          trustline_authorized: true,
          flags: {
            auth_required: true,
            auth_revocable: false,
            auth_immutable: false,
            auth_clawback_enabled: false,
          },
          blocking_reasons: ["AUTH_REQUIRED_ASSET"],
        },
      ],
    };

    const adapter = createMockPlatformAdapter({
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => report),
        },
      },
    });
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      relayerGAddress: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AuditView)),
      ),
    );

    const sampleSpans = findElements(dom.container, (el) => el.getAttribute("translate") === "no");
    expect(sampleSpans.some((el) => el.textContent.includes("GAAZ"))).toBe(true);
    expect(sampleSpans.some((el) => el.textContent.includes("GBBD"))).toBe(true);

    const gInput = findElement(dom.container, (el) => el.id === "audit-g-input");
    const form = findElement(dom.container, (el) => el.tagName === "FORM");
    act(() => {
      setInputValue(gInput!, report.g_address);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const assetRow = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "audit-asset-USDC",
    );
    expect(assetRow?.tagName).toBe("LI");
    const assetList = assetRow?.parentNode as FakeElement | null;
    expect(assetList?.tagName).toBe("UL");
    expect(assetList?.className).toContain("list-none");
    expect(assetList?.className).toContain("m-0");
    expect(assetList?.className).toContain("p-0");

    const noTranslateTexts = findElements(
      dom.container,
      (el) => el.getAttribute("translate") === "no",
    ).map((el) => el.textContent.trim());
    expect(noTranslateTexts).toContain("EXPOSED_ACTIVE_ED25519");
    expect(noTranslateTexts.some((t) => t.includes("AUTH_REQUIRED_ASSET"))).toBe(true);
    expect(noTranslateTexts.filter((t) => t === "USDC").length).toBeGreaterThanOrEqual(2);
    expect(noTranslateTexts.some((t) => t.startsWith("GBBD4") && t.endsWith("LFLA5"))).toBe(true);
  });

  it("hides decorative token symbol badges with aria-hidden=true in SendSignView", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    const xlmRow = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("XLM"),
    );
    expect(xlmRow).not.toBeNull();
    const pickerBadge = findElement(
      xlmRow!,
      (el) =>
        el.tagName === "SPAN" &&
        el.className.includes("rounded-full") &&
        el.textContent.trim() === "XLM",
    );
    expect(pickerBadge?.getAttribute("aria-hidden")).toBe("true");

    await act(async () => {
      xlmRow?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const stepForm = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "send-step-form",
    );
    const headerBadge = findElement(
      stepForm!,
      (el) =>
        el.tagName === "SPAN" &&
        el.className.includes("rounded-full") &&
        el.textContent.trim() === "XLM",
    );
    expect(headerBadge?.getAttribute("aria-hidden")).toBe("true");
  });

  it("marks raw technical strings with translate=no in SorobanAuthReview, AgentPairView, ExploreView, AgentSetupCard, and SettingsView", async () => {
    const sorobanAuthHtml = renderToStaticMarkup(
      <dl>
        <SorobanAuthReviewRows
          inspected={{
            preimageType: "envelopeTypeSorobanAuthorization",
            payloadHex: "00".repeat(32),
            networkIdHex: "11".repeat(32),
            networkName: "Stellar Testnet",
            expectedNetworkName: "Stellar Testnet",
            networkMatchesExpected: true,
            nonce: "777",
            signatureExpirationLedger: 6999000,
            authorizingAddress: WALLET_C,
            totalInvocationCount: 2,
            hasTruncatedValues: false,
            rootInvocation: {
              kind: "contract_fn",
              contractId: WALLET_C,
              functionName: "transfer",
              args: ["10000000"],
              argsTruncated: false,
              subInvocations: [
                {
                  kind: "upload_contract_wasm",
                  contractId: null,
                  functionName: "upload",
                  args: ["deadbeef"],
                  argsTruncated: false,
                  subInvocations: [],
                  subInvocationsTruncated: false,
                },
              ],
              subInvocationsTruncated: false,
            },
            risks: {
              isHighRisk: false,
              hasSelfCallDanger: false,
              hasNetworkWarning: false,
              warnings: [],
            },
          }}
        />
        <SorobanTransactionReviewRows
          inspected={{
            networkPassphrase: "Test SDF Network ; September 2015",
            networkIdHex: "11".repeat(32),
            networkName: "Stellar Testnet",
            expectedNetworkName: "Stellar Testnet",
            networkMatchesExpected: true,
            totalInvocationCount: 1,
            hasTruncatedValues: false,
            outerInvocation: {
              kind: "contract_fn",
              contractId: WALLET_C,
              functionName: "transfer",
              args: ["42"],
              argsTruncated: false,
              subInvocations: [],
              subInvocationsTruncated: false,
            },
            authEntries: [
              {
                credentialsType: "sorobanCredentialsSourceAccount",
                credentialAddress: null,
                nonce: null,
                signatureExpirationLedger: null,
                matchesWallet: false,
                rootInvocation: {
                  kind: "contract_fn",
                  contractId: WALLET_C,
                  functionName: "transfer",
                  args: [],
                  argsTruncated: false,
                  subInvocations: [],
                  subInvocationsTruncated: false,
                },
              },
            ],
            totalAuthEntryCount: 1,
            matchingWalletAuthEntryCount: 0,
            authEntriesTruncated: false,
            risks: {
              isHighRisk: false,
              hasSelfCallDanger: false,
              hasNetworkWarning: false,
              warnings: [],
            },
          }}
        />
      </dl>,
    );
    expect(sorobanAuthHtml).toMatch(/<ol[^>]*translate="no"[^>]*>[\s\S]*?10000000/);
    expect(sorobanAuthHtml).toMatch(/<span[^>]*translate="no"[^>]*>upload_contract_wasm<\/span>/);
    expect(sorobanAuthHtml).toMatch(/<ol[^>]*translate="no"[^>]*>[\s\S]*?deadbeef/);
    expect(sorobanAuthHtml).toMatch(
      /<span[^>]*translate="no"[^>]*>sorobanCredentialsSourceAccount<\/span>/,
    );

    const setupCardHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
        <AgentSetupCard headingId="setup-heading" promptText="Connect to Turq Wallet" />
      </PlatformAdapterProvider>,
    );
    expect(setupCardHtml).toContain(
      '<code class="font-mono text-ink" translate="no">/agent-setup/prompt.md</code>',
    );
    expect(setupCardHtml).toContain(
      '<code class="font-mono text-ink" translate="no">pair_…</code>',
    );

    const exploreAdapter = createMockPlatformAdapter({
      services: {
        api: {
          listDapps: vi.fn(async () => [
            {
              id: "turq-pulse",
              name: "TurqPulse",
              tagline: "Post-quantum savings vault",
              category: "defi" as const,
              network: "testnet",
              contract_id: "CPULSECONTRACT123456",
              description: "Save XLM and USDC.",
              technical_details: "Soroban savings vault contract.",
              methods: [],
              url: "https://pulse.turqwallet.xyz",
              explorer_url: "https://stellar.expert/explorer/testnet/contract/CPULSECONTRACT123456",
              live_on_testnet: true,
              verified: true,
            },
          ]),
        },
      },
    });
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: exploreAdapter },
        React.createElement(
          WalletTestProvider,
          {
            value: createWalletTestSlices({
              ...DEFAULT_WALLET_OVERRIDES,
              pulseContractId: "CPULSECONTRACT123456",
            }),
          },
          React.createElement(ExploreView),
        ),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const pulseContractSpan = findElement(
      dom.container,
      (el) =>
        el.tagName === "SPAN" &&
        el.getAttribute("translate") === "no" &&
        el.textContent === "CPULSECONTRACT123456",
    );
    expect(pulseContractSpan).not.toBeNull();

    const defaultEndpointConfig = {
      apiUrl: "https://api.turqwallet.xyz",
      rpcUrl: "https://soroban-testnet.stellar.org",
      webAppUrl: "https://app.turqwallet.xyz",
    };
    const settingsAdapter = createMockPlatformAdapter({
      extension: {
        endpoints: {
          defaults: {
            prodApiUrl: "https://api.turqwallet.xyz",
            localApiUrl: "http://127.0.0.1:4000",
            testnetRpcUrl: "https://soroban-testnet.stellar.org",
          },
          load: async () => defaultEndpointConfig,
          save: async () => defaultEndpointConfig,
          getCached: () => defaultEndpointConfig,
          subscribeChanged: () => () => {},
        },
      },
    });
    const settingsHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={settingsAdapter}>
        <WalletTestProvider value={createWalletTestSlices(DEFAULT_WALLET_OVERRIDES)}>
          <SettingsView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );
    expect(settingsHtml).toContain('<span translate="no">api.turqwallet.xyz</span>');
    expect(settingsHtml).toContain('<span translate="no">127.0.0.1:4000</span>');
    expect(settingsHtml).toContain(
      '<code class="break-all font-mono" translate="no">verify_sig_ml_dsa_65</code>',
    );

    const agentPairSource = readFileSync(
      resolve(currentDir, "../views/agent-pair-view.tsx"),
      "utf8",
    );
    expect(agentPairSource).toContain('<code className="font-mono" translate="no">');
    expect(agentPairSource).toMatch(
      /translate="no"[\s\S]*?\{urlCode\}[\s\S]*?translate="no"[\s\S]*?\{session\.user_code\}/,
    );
    expect(typeof AgentPairView).toBe("function");
  });

  it('renders AuditView XLM reserve summary cards as a <dl> with <dt>/<dd> pairs and translate="no" on XLM', async () => {
    const report: ClassicAuditReport = {
      g_address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
      network: "testnet",
      quantum_vulnerable: true,
      outbound_tx_count_sampled: 3,
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      master_key_weight: 1,
      ed25519_signers_count: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      xlm_balance_stroops: "500000000",
      xlm_reserve_stroops: "150000000",
      xlm_migratable_stroops: "350000000",
      recommended_action: "Migrate soon",
      assets: [],
    };

    const adapter = createMockPlatformAdapter({
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => report),
        },
      },
    });
    const wallet = createWalletTestSlices(DEFAULT_WALLET_OVERRIDES);

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AuditView)),
      ),
    );

    const gInput = findElement(dom.container, (el) => el.id === "audit-g-input");
    const form = findElement(dom.container, (el) => el.tagName === "FORM");
    act(() => {
      setInputValue(gInput!, report.g_address);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const migratableValue = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "audit-migratable-xlm",
    );
    expect(migratableValue).not.toBeNull();
    expect(migratableValue?.tagName).toBe("DD");

    const reserveCard = migratableValue?.parentNode as FakeElement | null;
    const reserveDl = reserveCard?.parentNode as FakeElement | null;
    expect(reserveDl?.tagName).toBe("DL");

    const dts = findElements(reserveDl!, (el) => el.tagName === "DT");
    const dds = findElements(reserveDl!, (el) => el.tagName === "DD");
    expect(dts).toHaveLength(3);
    expect(dds).toHaveLength(3);
    expect(dts.map((el) => el.textContent.trim())).toEqual([
      "Total XLM on account",
      "Required Stellar reserve",
      "Ready to move",
    ]);

    const xlmNoTranslate = findElements(
      reserveDl!,
      (el) => el.getAttribute("translate") === "no" && el.textContent.trim() === "XLM",
    );
    expect(xlmNoTranslate).toHaveLength(4);
  });

  it('renders OnboardingStudio import word count in <output htmlFor="restore-mnemonic-input" aria-live="off">', async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      status: "no_vault",
      identity: null,
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    const importBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-import-btn",
    );
    expect(importBtn).not.toBeNull();
    await act(async () => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const output = findElement(dom.container, (el) => el.tagName === "OUTPUT");
    expect(output).not.toBeNull();
    expect(output?.getAttribute("for")).toBe("restore-mnemonic-input");
    expect(output?.getAttribute("aria-live")).toBe("off");
    expect(output?.textContent.trim()).toBe("0 / 24 words");

    const textarea = findElement(dom.container, (el) => el.id === "restore-mnemonic-input");
    expect(textarea).not.toBeNull();
    act(() => {
      setInputValue(textarea!, "abandon ability able");
    });
    expect(output?.textContent.trim()).toBe("3 / 24 words");
  });

  it('renders RecoveryPhraseModal countdown badge with role="timer" and implicit aria-live="off"', () => {
    const words = Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`).join(" ");

    mount(
      React.createElement(RecoveryPhraseModal, {
        mnemonic: words,
        onClose: vi.fn(),
        autoHideSeconds: 60,
      }),
    );

    const countdown = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
    );
    expect(countdown).not.toBeNull();
    expect(countdown?.getAttribute("role")).toBe("timer");
    expect(countdown?.getAttribute("aria-live")).toBeNull();
  });

  it('enforces role="list" on every Preflight-reset <ul>/<ol> outside <nav> across all workspace frontend roots', () => {
    const repoRoot = resolve(currentDir, "../../../../..");
    const scanRoots = [
      "packages/wallet-ui/src",
      "apps/web/src",
      "apps/extension",
      "apps/pulse/src",
    ] as const;
    const sourcePattern = /\.(?:ts|tsx)$/;
    const testPattern = /\.(?:test|spec|e2e)\.(?:ts|tsx)$/;
    const ignoredDirs = new Set([
      "__tests__",
      "tests",
      "node_modules",
      ".next",
      ".output",
      ".wxt",
      "dist",
    ]);
    const listMarkerPattern = /\blist-(?:disc|decimal)\b/;

    const collectFiles = (dir: string, out: string[]): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!ignoredDirs.has(entry.name)) {
            collectFiles(path.join(dir, entry.name), out);
          }
          continue;
        }
        if (entry.isFile() && sourcePattern.test(entry.name) && !testPattern.test(entry.name)) {
          out.push(path.join(dir, entry.name));
        }
      }
    };

    const scanPreflightListRoles = (
      sourceText: string,
      fileLabel: string,
    ): {
      totalPreflightListsOutsideNav: number;
      violations: Array<{ file: string; line: number; tag: string }>;
    } => {
      const sf = ts.createSourceFile(
        fileLabel,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );

      // Map identifier names and object property names to whether their initializer declares an explicit marker class (`list-disc` or `list-decimal`).
      const identHasListMarker = new Set<string>();
      const propHasListMarker = new Set<string>();

      const nodeContainsListMarker = (node: ts.Node, depth = 0): boolean => {
        if (depth > 4) return false;
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          return listMarkerPattern.test(node.text);
        }
        if (ts.isTemplateExpression(node)) {
          if (listMarkerPattern.test(node.head.text)) return true;
          for (const span of node.templateSpans) {
            if (
              listMarkerPattern.test(span.literal.text) ||
              nodeContainsListMarker(span.expression, depth + 1)
            ) {
              return true;
            }
          }
          return false;
        }
        if (ts.isIdentifier(node)) {
          return identHasListMarker.has(node.text);
        }
        if (ts.isPropertyAccessExpression(node)) {
          return propHasListMarker.has(node.name.text);
        }
        let found = false;
        ts.forEachChild(node, (child) => {
          if (!found && nodeContainsListMarker(child, depth + 1)) {
            found = true;
          }
        });
        return found;
      };

      const collectBindings = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
          if (nodeContainsListMarker(node.initializer)) {
            identHasListMarker.add(node.name.text);
          }
        }
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
          if (nodeContainsListMarker(node.initializer)) {
            propHasListMarker.add(node.name.text);
          }
        }
        ts.forEachChild(node, collectBindings);
      };
      collectBindings(sf);

      const getAttr = (
        opening: ts.JsxOpeningLikeElement,
        name: string,
      ): ts.JsxAttribute | undefined => {
        for (const prop of opening.attributes.properties) {
          if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === name) {
            return prop;
          }
        }
        return undefined;
      };

      const hasRoleList = (opening: ts.JsxOpeningLikeElement): boolean => {
        const attr = getAttr(opening, "role");
        if (!attr?.initializer) return false;
        if (ts.isStringLiteral(attr.initializer)) {
          return attr.initializer.text === "list";
        }
        if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
          const expr = attr.initializer.expression;
          return (
            (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) &&
            expr.text === "list"
          );
        }
        return false;
      };

      const hasListMarkerClass = (opening: ts.JsxOpeningLikeElement): boolean => {
        const attr = getAttr(opening, "className");
        if (!attr?.initializer) return false;
        return nodeContainsListMarker(attr.initializer);
      };

      let totalPreflightListsOutsideNav = 0;
      const violations: Array<{ file: string; line: number; tag: string }> = [];

      const visit = (node: ts.Node, insideNav: boolean): void => {
        let nextInsideNav = insideNav;
        if (ts.isJsxElement(node)) {
          const tag = ts.isIdentifier(node.openingElement.tagName)
            ? node.openingElement.tagName.text
            : "";
          if (tag === "nav") {
            nextInsideNav = true;
          }
          if (
            !insideNav &&
            (tag === "ul" || tag === "ol") &&
            !hasListMarkerClass(node.openingElement)
          ) {
            totalPreflightListsOutsideNav += 1;
            if (!hasRoleList(node.openingElement)) {
              const { line } = sf.getLineAndCharacterOfPosition(node.openingElement.getStart(sf));
              violations.push({ file: fileLabel, line: line + 1, tag });
            }
          }
        } else if (ts.isJsxSelfClosingElement(node)) {
          const tag = ts.isIdentifier(node.tagName) ? node.tagName.text : "";
          if (!insideNav && (tag === "ul" || tag === "ol") && !hasListMarkerClass(node)) {
            totalPreflightListsOutsideNav += 1;
            if (!hasRoleList(node)) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              violations.push({ file: fileLabel, line: line + 1, tag });
            }
          }
        }
        ts.forEachChild(node, (child) => visit(child, nextInsideNav));
      };

      visit(sf, false);
      return { totalPreflightListsOutsideNav, violations };
    };

    // Self-check: verify the static guard catches Preflight-reset lists missing role="list"
    // while allowing explicit marker classes, role="list", and <nav> lists.
    expect(
      scanPreflightListRoles('<ul className="space-y-2"><li /></ul>', "synthetic-preflight-bad.tsx")
        .violations,
    ).toHaveLength(1);
    expect(
      scanPreflightListRoles("<ol><li /></ol>", "synthetic-bare-ol-bad.tsx").violations,
    ).toHaveLength(1);
    expect(
      scanPreflightListRoles('<ul className="list-none m-0 p-0"><li /></ul>', "synthetic-bad.tsx")
        .violations,
    ).toHaveLength(1);
    expect(
      scanPreflightListRoles(
        'const GRID = "m-0 grid list-none p-0"; export const X = () => <ol className={GRID}><li /></ol>;',
        "synthetic-const-bad.tsx",
      ).violations,
    ).toHaveLength(1);
    expect(
      scanPreflightListRoles('<ul className="list-disc"><li /></ul>', "synthetic-disc-good.tsx")
        .violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles(
        '<ol className="list-decimal pl-4"><li /></ol>',
        "synthetic-decimal-good.tsx",
      ).violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles(
        'const MARKER = "list-disc pl-4"; export const X = () => <ul className={MARKER}><li /></ul>;',
        "synthetic-const-marker-good.tsx",
      ).violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles(
        '<ul role="list" className="space-y-2"><li /></ul>',
        "synthetic-preflight-good.tsx",
      ).violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles(
        '<ul role="list" className="list-none m-0 p-0"><li /></ul>',
        "synthetic-good.tsx",
      ).violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles("<nav><ul><li /></ul></nav>", "synthetic-nav-bare.tsx").violations,
    ).toHaveLength(0);
    expect(
      scanPreflightListRoles(
        '<nav aria-label="Primary"><ul className="list-none m-0 p-0"><li /></ul></nav>',
        "synthetic-nav.tsx",
      ).violations,
    ).toHaveLength(0);

    const files: string[] = [];
    for (const root of scanRoots) {
      collectFiles(resolve(repoRoot, root), files);
    }

    let totalPreflightLists = 0;
    const allViolations: Array<{ file: string; line: number; tag: string }> = [];
    for (const absFile of files) {
      const relFile = path.relative(repoRoot, absFile);
      const result = scanPreflightListRoles(readFileSync(absFile, "utf8"), relFile);
      totalPreflightLists += result.totalPreflightListsOutsideNav;
      allViolations.push(...result.violations);
    }

    expect(totalPreflightLists).toBeGreaterThanOrEqual(21);
    expect(allViolations).toEqual([]);
  });

  it("renders <h1> for all six modal dialog titles and sequential <h2> subheadings", async () => {
    const token: ScopedTokenSummary = {
      token_id: "tok-modal-1",
      c_address: WALLET_C,
      label: "Research Assistant",
      scopes: ["read:balances"],
      per_tx_limit_stroops: "50000000",
      daily_limit_stroops: "200000000",
      daily_spent_or_pending_stroops: "50000000",
      allowed_recipients: [],
      allowed_contracts: [],
      created_at: "2026-01-01T00:00:00Z",
      expires_at: "2099-01-01T00:00:00Z",
      revoked_at: null,
      status: "active",
    };
    const adapter = createMockPlatformAdapter({
      services: {
        cryptoWorker: {
          generateMnemonic: vi.fn(
            async () =>
              "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
          ),
        },
        api: {
          listTokens: vi.fn(async () => [token]),
        },
      },
    });
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      receiveModalOpen: true,
    });
    const xlmBalance = DEFAULT_WALLET_OVERRIDES.accountInfo!.balances[0]!;

    function assertModalH1(expectedTitle: string, testId?: string): FakeElement {
      const dialog = findElement(
        dom.container,
        (el) =>
          el.tagName === "DIALOG" && (testId ? el.getAttribute("data-testid") === testId : true),
      );
      expect(dialog).not.toBeNull();
      const labelledBy = dialog?.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const titleEl = findElement(dialog!, (el) => el.id === labelledBy);
      expect(titleEl).not.toBeNull();
      expect(titleEl?.tagName).toBe("H1");
      expect(titleEl?.textContent.trim()).toBe(expectedTitle);
      return dialog!;
    }

    // 1. ResetWalletModal
    mount(<ResetWalletModal open={true} onClose={vi.fn()} onConfirm={vi.fn(async () => {})} />);
    assertModalH1("Reset wallet on this device?", "reset-wallet-modal");

    // 2. KeyRotationModal
    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <KeyRotationModal open={true} onClose={vi.fn()} />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    assertModalH1("Rotate signing key", "key-rotation-modal");

    // 3. RecoveryPhraseModal
    mount(
      <RecoveryPhraseModal
        mnemonic="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art"
        onClose={vi.fn()}
        autoHideSeconds={0}
      />,
    );
    assertModalH1("Your recovery phrase", "recovery-phrase-modal");

    // 4. TokenDetailSheet (primary <h1> + sequential <h2> for recent activity)
    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <TokenDetailSheet token={xlmBalance} onClose={vi.fn()} />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );
    const tokenDialog = assertModalH1("Stellar Lumens", "token-detail-sheet");
    const activityHeading = findElement(
      tokenDialog,
      (el) => el.tagName === "H2" && el.textContent.trim() === "Recent XLM activity",
    );
    expect(activityHeading).not.toBeNull();
    expect(findElement(tokenDialog, (el) => el.tagName === "H3")).toBeNull();

    // 5. ReceiveModal
    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <ReceiveModal />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    assertModalH1("Receive tokens");

    // 6. AgentsView assistant inspector modal
    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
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
      (el) => el.getAttribute("data-testid") === "manage-token-tok-modal-1",
    );
    expect(manageBtn).not.toBeNull();
    await act(async () => {
      manageBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    assertModalH1("Research Assistant", "assistant-inspector-dialog");
  });

  it("keeps <h2> for non-modal WalletTour dialog title", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({
      ...DEFAULT_WALLET_OVERRIDES,
      tourOpen: true,
    });

    mount(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <WalletTour />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const tourDialog = findElement(
      dom.container,
      (el) => el.tagName === "DIALOG" && el.getAttribute("data-testid") === "wallet-tour-card",
    );
    expect(tourDialog).not.toBeNull();
    expect(tourDialog?.getAttribute("aria-labelledby")).toBe("wallet-tour-title");
    const tourTitle = findElement(tourDialog!, (el) => el.id === "wallet-tour-title");
    expect(tourTitle).not.toBeNull();
    expect(tourTitle?.tagName).toBe("H2");
    expect(findElement(tourDialog!, (el) => el.tagName === "H1")).toBeNull();
  });
});
