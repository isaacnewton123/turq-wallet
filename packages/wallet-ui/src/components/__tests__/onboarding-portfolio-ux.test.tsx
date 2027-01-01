import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  UnlockScreen,
  type PlatformAdapter,
  type WalletActivityItem,
} from "../../index";
import { FakeEvent, findElement, findElements } from "../../testing/dom-shim";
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

const TEST_C_ADDRESS = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const DEFAULT_WALLET_OVERRIDES: WalletTestSlices = {
  identity: makeIdentity(TEST_C_ADDRESS, { factory_contract_id: "CFACTORY_CURRENT" }),
  factoryContractId: "CFACTORY_CURRENT",
  accountInfo: makeAccountInfo({
    c_address: TEST_C_ADDRESS,
    balances: [
      {
        asset: "XLM",
        sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "1000000000",
        display: "100.00 XLM",
      },
    ],
  }),
};

function renderHtml(
  node: React.ReactNode,
  walletOverrides?: WalletTestSlices,
  extension?: PlatformAdapter["extension"],
): string {
  return renderToStaticMarkup(
    React.createElement(
      PlatformAdapterProvider,
      { adapter: createMockPlatformAdapter(extension ? { extension } : undefined) },
      React.createElement(
        WalletTestProvider,
        { value: createWalletTestSlices({ ...DEFAULT_WALLET_OVERRIDES, ...walletOverrides }) },
        node,
      ),
    ),
  );
}

describe("PortfolioView activation split, plain copy, and controls", () => {
  let dom: FakeDomMountEnv<Root> | null = null;

  afterEach(async () => {
    if (dom) {
      await dom.cleanup();
      dom = null;
    }
  });

  it("shows Update wallet banner with recovery phrase reassurance on factoryMismatch without Smart Account jargon", () => {
    const html = renderHtml(React.createElement(PortfolioView), {
      identity: {
        c_address: TEST_C_ADDRESS,
        public_key_hex: "aa".repeat(32),
        public_key_sha256_hex: "bb".repeat(32),
        deploy_salt_hex: "cc".repeat(32),
        factory_contract_id: "CFACTORY_OLD",
      },
      factoryContractId: "CFACTORY_NEW",
      accountInfo: {
        c_address: TEST_C_ADDRESS,
        deployed: true,
        is_frozen: false,
        balances: [],
        network: "testnet",
        ml_dsa_public_key_hex: "aa".repeat(32),
        max_per_tx_stroops: null,
      },
    });

    expect(html).toContain('data-testid="portfolio-deploy-banner"');
    expect(html).toContain("Update wallet");
    expect(html).toContain("recovery phrase");
    expect(html).not.toContain("Smart Account");
    expect(html).not.toContain("Deploy Smart Account");
    expect(html).not.toContain("Activation required");
  });

  it("shows Activate wallet banner when undeployed and disables Get free test XLM while activation runs", async () => {
    let resolveDeploy!: (value: {
      c_address: string;
      factory_contract_id: string;
      deployed: boolean;
      tx_hash: string | null;
      already_deployed: boolean;
    }) => void;
    const deployCurrentAccount = vi.fn(
      () =>
        new Promise<{
          c_address: string;
          factory_contract_id: string;
          deployed: boolean;
          tx_hash: string | null;
          already_deployed: boolean;
        }>((resolve) => {
          resolveDeploy = resolve;
        }),
    );
    const announceNotice = vi.fn();

    dom = createFakeDomMount({ createRoot, act });

    await act(async () => {
      dom?.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: createMockPlatformAdapter() },
          React.createElement(
            WalletTestProvider,
            {
              value: createWalletTestSlices({
                ...DEFAULT_WALLET_OVERRIDES,
                accountInfo: {
                  c_address: TEST_C_ADDRESS,
                  deployed: false,
                  is_frozen: false,
                  balances: [],
                  network: "testnet",
                  ml_dsa_public_key_hex: null,
                  max_per_tx_stroops: null,
                },
                deployCurrentAccount,
                announceNotice,
              }),
            },
            React.createElement(PortfolioView),
          ),
        ),
      );
    });

    const banner = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-deploy-banner",
    );
    const deployBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-deploy-btn",
    );
    const faucetBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "faucet-btn",
    );

    expect(banner?.textContent).toContain("Activate wallet");
    expect(banner?.textContent).not.toContain("Smart Account");
    expect(faucetBtn?.textContent).toContain("Free XLM");
    expect(faucetBtn?.getAttribute("disabled")).toBeNull();

    await act(async () => {
      deployBtn?.click();
    });

    expect(deployBtn?.textContent).toContain("Activating…");
    expect(faucetBtn?.getAttribute("disabled")).not.toBeNull();

    await act(async () => {
      resolveDeploy({
        c_address: TEST_C_ADDRESS,
        factory_contract_id: "CFACTORY_CURRENT",
        deployed: true,
        tx_hash: null,
        already_deployed: false,
      });
      await Promise.resolve();
    });

    expect(faucetBtn?.getAttribute("disabled")).toBeNull();
    expect(announceNotice).toHaveBeenCalledWith(
      "success",
      "Your wallet is now active on Stellar Testnet.",
    );
  });

  it("replaces faucet slang, adds Savings external-link cue, adds Receive tour hook, and avoids repeating token symbols three times", () => {
    const activity: WalletActivityItem[] = [
      {
        id: "act-faucet",
        kind: "faucet",
        summary: "Added 100 XLM",
        status: "APPROVED_SETTLED",
        direction: "in",
        source: "faucet",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "1000000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: null,
        ledger: 1,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-01T00:00:00Z",
      },
    ];

    const emptyHtml = renderHtml(React.createElement(PortfolioView), { activity: [] });
    expect(emptyHtml).not.toContain("Faucet");
    expect(emptyHtml).not.toContain("faucet drips");
    expect(emptyHtml).not.toContain("Deploy Smart Account");
    expect(emptyHtml).toContain("Your transfers, test funds, and AI approvals appear here.");
    expect(emptyHtml).toContain('data-tour="action-receive"');
    expect(emptyHtml).toContain("Free XLM");
    expect(emptyHtml).toContain("@xl/wallet:grid-cols-4");
    expect(emptyHtml).not.toContain("@md/wallet:grid-cols-4");

    // Savings external link has ExternalLink icon and screen-reader cue.
    const savingsMatch = emptyHtml.match(
      /<a[^>]*href="https:\/\/pulse\.turqwallet\.xyz"[^>]*>([\s\S]*?)<\/a>/,
    );
    expect(savingsMatch).not.toBeNull();
    expect(savingsMatch?.[1]).toContain("Savings");
    expect(savingsMatch?.[1]).toContain("<svg");
    expect(savingsMatch?.[1]).toContain("opens in a new tab");

    // Token row does not repeat XLM three times.
    const rowMatch = emptyHtml.match(
      new RegExp(
        `<button[^>]*data-testid="balance-card-${stroops.NATIVE_XLM_SAC_TESTNET}"[^>]*>([\\s\\S]*?)</button>`,
      ),
    );
    expect(rowMatch).not.toBeNull();
    const xlmOccurrences = (rowMatch?.[1] ?? "").match(/\bXLM\b/g) ?? [];
    expect(xlmOccurrences.length).toBeLessThan(3);

    // Activity source label renders Test funds instead of Faucet.
    const activityHtml = renderHtml(React.createElement(PortfolioView), { activity });
    expect(activityHtml).toContain("Test funds");
    expect(activityHtml).not.toContain(">Faucet<");
  });

  it("allows the faucet button label to wrap cleanly with fluid min-h-10 sizing and no truncation", () => {
    dom = createFakeDomMount({ createRoot, act });

    act(() => {
      dom?.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: createMockPlatformAdapter() },
          React.createElement(
            WalletTestProvider,
            { value: createWalletTestSlices(DEFAULT_WALLET_OVERRIDES) },
            React.createElement(PortfolioView),
          ),
        ),
      );
    });

    const faucetBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "faucet-btn",
    );
    expect(faucetBtn).not.toBeNull();

    const buttonClasses = (faucetBtn?.getAttribute("class") ?? "").split(/\s+/);
    expect(buttonClasses).toContain("min-h-10");
    expect(buttonClasses).not.toContain("truncate");
    expect(buttonClasses).not.toContain("whitespace-nowrap");

    const labelSpan = faucetBtn
      ? findElement(
          faucetBtn,
          (el) =>
            el.tagName.toLowerCase() === "span" && (el.textContent ?? "").includes("Free XLM"),
        )
      : null;
    expect(labelSpan).not.toBeNull();

    const labelClasses = (labelSpan?.getAttribute("class") ?? "").split(/\s+/);
    expect(labelClasses).toContain("min-w-0");
    expect(labelClasses).toContain("whitespace-normal");
    expect(labelClasses).toContain("break-words");
    expect(labelClasses).toContain("text-center");
    expect(labelClasses).not.toContain("truncate");
    expect(labelClasses).not.toContain("whitespace-nowrap");
  });

  it("renders Wallet default source, Review links for pending approvals with approval_id, and unwrapped summaries", () => {
    const longSummary =
      "Transfer 12.5 XLM to a long Stellar smart account recipient for recurring savings deposit";
    const activity: WalletActivityItem[] = [
      {
        id: "act-pending-with-id",
        kind: "transfer",
        summary: longSummary,
        status: "PENDING_APPROVAL",
        direction: "out",
        source: "ai_assistant",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "125000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: null,
        ledger: null,
        approval_id: "apr_pending_1",
        on_chain: false,
        created_at: "2026-01-02T10:00:00Z",
      },
      {
        id: "act-pending-null-id",
        kind: "transfer",
        summary: "Pending transfer without approval id",
        status: "PENDING_APPROVAL",
        direction: "out",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "50000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: null,
        ledger: null,
        approval_id: null,
        on_chain: false,
        created_at: "2026-01-02T09:00:00Z",
      },
    ];

    const html = renderHtml(React.createElement(PortfolioView), { activity });

    // Default source label uses Wallet instead of On-chain.
    expect(html).toContain(">Wallet<");
    expect(html).not.toContain(">On-chain<");

    // Pending approval with approval_id gets a Review link with sr-only context; null approval_id does not.
    expect(html).toContain('href="/approve/apr_pending_1"');
    expect(html).toContain(`Review<span class="sr-only"> for ${longSummary}</span>`);
    expect(html).not.toContain(
      'Review<span class="sr-only"> for Pending transfer without approval id</span>',
    );

    // Activity summary uses break-words and omits truncate.
    expect(html).toMatch(new RegExp(`<p class="[^"]*break-words[^"]*">${longSummary}</p>`));
    expect(html).not.toMatch(new RegExp(`<p class="[^"]*truncate[^"]*">${longSummary}</p>`));

    // Activity tabpanel omits tabIndex="0" because the pending Review link is focusable.
    const activityPanelMatch = html.match(/<div\b[^>]*id="[^"]*-panel-activity"[^>]*>/);
    expect(activityPanelMatch).not.toBeNull();
    expect(activityPanelMatch?.[0]).not.toContain('tabindex="0"');
  });

  it("shows total Activity count in the tab label and paginates past 20 rows with Show more", async () => {
    const activity: WalletActivityItem[] = Array.from({ length: 25 }, (_, i) => ({
      id: `act-${i + 1}`,
      kind: "transfer",
      summary: `Activity item ${i + 1}`,
      status: "APPROVED_SETTLED",
      direction: "out",
      source: "on_chain",
      asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "10000000",
      symbol: "XLM",
      contract_id: null,
      method: null,
      counterparty: null,
      tx_hash: null,
      ledger: i + 1,
      approval_id: null,
      on_chain: true,
      created_at: "2026-01-01T00:00:00Z",
    }));

    dom = createFakeDomMount({ createRoot, act });

    await act(async () => {
      dom?.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: createMockPlatformAdapter() },
          React.createElement(
            WalletTestProvider,
            { value: createWalletTestSlices({ ...DEFAULT_WALLET_OVERRIDES, activity }) },
            React.createElement(PortfolioView),
          ),
        ),
      );
    });

    const activityTab = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tab" && el.id.endsWith("-tab-activity"),
    );
    expect(activityTab?.textContent).toBe("Activity (25)");

    // Activate the Activity tab to verify tabpanel focusability with Show more present.
    await act(async () => {
      activityTab?.click();
    });

    // Initially renders 20 rows and a Show more button with remaining count.
    expect(
      findElements(dom.container, (el) => el.getAttribute("data-testid") === "activity-row").length,
    ).toBe(20);

    const activityPanel = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-activity"),
    );
    expect(activityPanel).not.toBeNull();
    expect(activityPanel?.getAttribute("tabindex")).toBeNull();

    const showMoreBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "activity-show-more-btn",
    );
    expect(showMoreBtn).not.toBeNull();
    expect(showMoreBtn?.textContent).toContain("Show more");
    expect(showMoreBtn?.textContent).toContain("5");

    await act(async () => {
      showMoreBtn?.click();
    });

    expect(
      findElements(dom.container, (el) => el.getAttribute("data-testid") === "activity-row").length,
    ).toBe(25);
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "activity-show-more-btn",
      ),
    ).toBeNull();
  });

  it("keeps real balances visible while showing an inline Retry banner in Activity tab on partial activity failure", async () => {
    const refreshWalletState = vi.fn(async () => {});
    dom = createFakeDomMount({ createRoot, act });

    await act(async () => {
      dom?.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: createMockPlatformAdapter() },
          React.createElement(
            WalletTestProvider,
            {
              value: createWalletTestSlices({
                ...DEFAULT_WALLET_OVERRIDES,
                activity: [],
                accountStatus: { loading: false, error: null, lastUpdatedAt: 1_700_000_000_000 },
                activityStatus: {
                  loading: false,
                  error: "Activity service temporarily unavailable.",
                  lastUpdatedAt: null,
                },
                refreshWalletState,
              }),
            },
            React.createElement(PortfolioView),
          ),
        ),
      );
    });

    const balanceHeading = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-xlm-balance",
    );
    expect(balanceHeading?.textContent).toContain("100");
    expect(balanceHeading?.textContent).toContain("XLM");
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "portfolio-account-error",
      ),
    ).toBeNull();

    const activityError = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-activity-error",
    );
    expect(activityError).not.toBeNull();
    expect(activityError?.textContent).toContain("Activity service temporarily unavailable.");
    expect(dom.container.textContent).not.toContain("No activity yet");

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-activity-retry-btn",
    );
    expect(retryBtn?.textContent).toContain("Retry");

    await act(async () => {
      retryBtn?.click();
    });
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
  });

  it("hides 0.00 XLM and test funds prompt when accountInfo is null during loading or account error, and renders inline account Retry banner", async () => {
    const loadingHtml = renderHtml(React.createElement(PortfolioView), {
      accountInfo: null,
      accountStatus: { loading: true, error: null, lastUpdatedAt: null },
      activityStatus: { loading: true, error: null, lastUpdatedAt: null },
    });

    expect(loadingHtml).not.toContain("0.00 XLM");
    expect(loadingHtml).not.toContain("Tap Free XLM to add free test funds.");
    expect(loadingHtml).toContain("Loading balances…");
    expect(loadingHtml).toContain("Loading activity…");
    expect(loadingHtml).not.toContain("No activity yet");
    expect(loadingHtml).not.toContain('data-testid="balance-card-');

    const refreshWalletState = vi.fn(async () => {});
    dom = createFakeDomMount({ createRoot, act });

    await act(async () => {
      dom?.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: createMockPlatformAdapter() },
          React.createElement(
            WalletTestProvider,
            {
              value: createWalletTestSlices({
                ...DEFAULT_WALLET_OVERRIDES,
                accountInfo: null,
                accountStatus: {
                  loading: false,
                  error: "Unable to load balances right now.",
                  lastUpdatedAt: null,
                },
                refreshWalletState,
              }),
            },
            React.createElement(PortfolioView),
          ),
        ),
      );
    });

    expect(dom.container.textContent).not.toContain("0.00");
    expect(dom.container.textContent).not.toContain("Tap Free XLM to add free test funds.");
    const accountError = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-account-error",
    );
    expect(accountError?.textContent).toContain("Unable to load balances right now.");

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-account-retry-btn",
    );
    expect(retryBtn?.textContent).toContain("Retry");

    await act(async () => {
      retryBtn?.click();
    });
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
  });
});

describe("OnboardingStudio and UnlockScreen deduplication and validation copy", () => {
  let dom: FakeDomMountEnv<Root> | null = null;

  afterEach(async () => {
    if (dom) {
      await dom.cleanup();
      dom = null;
    }
  });

  it("renders a single BrandLogo and single Open in full tab button in OnboardingStudio popup mode", () => {
    const html = renderHtml(
      React.createElement(OnboardingStudio),
      { surface: "popup", isCompact: true, identity: null },
      { openFullTab: vi.fn(async () => {}) },
    );

    const logoMatches = html.match(/data-testid="brand-logo-img"/g) ?? [];
    expect(logoMatches).toHaveLength(1);
    expect(html.match(/data-testid="brand-logo-img-light"/g) ?? []).toHaveLength(1);
    expect(html.match(/data-testid="brand-logo-img-dark"/g) ?? []).toHaveLength(1);

    const fullTabMatches = html.match(/Open in full tab/g) ?? [];
    // Appears once in aria-label on the single header button without a redundant title attribute.
    expect(fullTabMatches).toHaveLength(1);
    expect(html).toContain('aria-label="Open in full tab"');
    expect(html).not.toContain('title="Open in full tab"');
    expect(html).not.toContain("Open setup in full tab");
  });

  it("renders a single BrandLogo and Open in full tab label in UnlockScreen popup mode", () => {
    const html = renderHtml(
      React.createElement(UnlockScreen),
      { surface: "popup", isCompact: true },
      { openFullTab: vi.fn(async () => {}) },
    );

    const logoMatches = html.match(/data-testid="brand-logo-img"/g) ?? [];
    expect(logoMatches).toHaveLength(1);
    expect(html.match(/data-testid="brand-logo-img-light"/g) ?? []).toHaveLength(1);
    expect(html.match(/data-testid="brand-logo-img-dark"/g) ?? []).toHaveLength(1);
    expect(html).toContain('aria-label="Open in full tab"');
    expect(html).not.toContain('title="Open in full tab"');
    expect(html).not.toContain("Open full view");
  });

  it("renders the ready wallet address once with a copy button on OnboardingStudio step 4", () => {
    const html = renderHtml(React.createElement(OnboardingStudio), {
      onboardingCompletePending: true,
    });

    expect(html).toContain('data-testid="ready-c-address"');
    expect(html).toContain("Copy address");
    const addressOccurrences = html.match(new RegExp(TEST_C_ADDRESS, "g")) ?? [];
    expect(addressOccurrences).toHaveLength(1);
  });

  it("shows plain-language missing and extra word count errors on recovery phrase import", async () => {
    const cases = [
      {
        phrase: "",
        expected: "Enter your 24-word recovery phrase to continue.",
      },
      {
        phrase: "alpha beta gamma",
        expected: "You entered 3 words. Add 21 more words to reach 24.",
      },
      {
        phrase: Array.from({ length: 25 }, (_, i) => `word${i + 1}`).join(" "),
        expected: "You entered 25 words. Remove 1 extra word so there are 24.",
      },
    ];

    for (const testCase of cases) {
      dom = createFakeDomMount({ createRoot, act });

      const adapter = createMockPlatformAdapter({
        extension: {
          onboardingDraft: {
            read: vi.fn(async () => ({
              step: 2 as const,
              flow: "import" as const,
              generatedMnemonic: "",
              restorePhrase: testCase.phrase,
              backedUp: false,
            })),
            save: vi.fn(async () => {}),
            clear: vi.fn(async () => {}),
          },
        },
      });

      await act(async () => {
        dom?.root.render(
          React.createElement(
            PlatformAdapterProvider,
            { adapter },
            React.createElement(
              WalletTestProvider,
              { value: createWalletTestSlices({ ...DEFAULT_WALLET_OVERRIDES, identity: null }) },
              React.createElement(OnboardingStudio),
            ),
          ),
        );
      });

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const form = findElement(dom.container, (el) => el.tagName === "FORM");
      expect(form).not.toBeNull();

      await act(async () => {
        form?.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
      });

      const textarea = findElement(dom.container, (el) => el.id === "restore-mnemonic-input");
      const errorId = textarea?.getAttribute("aria-describedby");
      expect(errorId).toBeTruthy();
      const inlineError = findElement(dom.container, (el) => el.id === errorId);
      expect(inlineError?.getAttribute("role")).toBeNull();
      const alertText = inlineError?.textContent ?? "";
      expect(alertText).toContain(testCase.expected);
      expect(alertText).not.toContain("Expected 24 recovery words");

      await dom.cleanup();
      dom = null;
    }
  });
});
