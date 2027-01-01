import React, { StrictMode, act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActionRetryBanner,
  AgentPairView,
  ExploreView,
  FocusRecoveryBoundary,
  PlatformAdapterProvider,
  PortfolioView,
  SendSignView,
  TokenDetailSheet,
  type DappEntry,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type WalletActivityItem,
} from "../../index";
import {
  ActionRetryBanner as PrimitiveActionRetryBanner,
  FocusRecoveryBoundary as PrimitiveFocusRecoveryBoundary,
} from "../../primitives";
import {
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import { TEST_WALLET_C } from "../../testing/soroban-fixtures";
import {
  WalletTestProvider,
  createWalletTestSlices,
  type WalletTestSlices,
} from "../../testing/wallet-test-provider";

const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const activeCleanups: Array<() => void> = [];

function createFocusDomHarness(): FakeDomEnv {
  const domRef: { current: FakeDomEnv | null } = { current: null };
  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      const body = domRef.current?.doc.body;
      if (!body) return [];
      let found: FakeElement | null = null;
      if (selector === "main h1") {
        const main = findElement(body, (el) => el.tagName === "MAIN");
        found = main ? findElement(main, (el) => el.tagName === "H1") : null;
      } else if (selector === "h1") {
        found = findElement(body, (el) => el.tagName === "H1");
      } else if (selector === "main") {
        found = findElement(body, (el) => el.tagName === "MAIN");
      }
      return found ? [found] : [];
    },
  });
  domRef.current = dom;
  dom.doc.activeElement = dom.doc.body;
  activeCleanups.push(dom.cleanup);
  return dom;
}

function makeAdapter(overrides?: {
  searchParams?: URLSearchParams;
  api?: Partial<PlatformApiClient>;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/",
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      fullPath: "/",
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      api: {
        listDapps: vi.fn(async () => []),
        getPairingSession: vi.fn(),
        approvePairing: vi.fn(),
        rejectPairing: vi.fn(),
        ...overrides?.api,
      },
      cryptoWorker: {
        signAdminProof: vi.fn(async () => ({
          address: TEST_WALLET_C,
          nonce: "nonce-1",
          signatureHex: "cc".repeat(32),
          timestamp: 1700000000,
        })),
      },
    },
  });
}

function makeActivityItems(count: number): WalletActivityItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `act-${idx + 1}`,
    kind: "transfer",
    summary: `Transfer #${idx + 1}`,
    status: "APPROVED_SETTLED",
    direction: "out",
    source: "on_chain",
    asset_sac: XLM_SAC,
    amount_stroops: "10000000",
    symbol: "XLM",
    contract_id: null,
    method: null,
    counterparty: null,
    tx_hash: null,
    ledger: 100 + idx,
    approval_id: null,
    on_chain: true,
    created_at: "2026-01-01T00:00:00Z",
  }));
}

function makePairingSession(
  status: PairingSessionPublic["status"] = "PENDING",
): PairingSessionPublic {
  return {
    pairing_id: "pair_focus_1",
    user_code: "ABCD-1234",
    client_name: "Claude Desktop",
    client_type: "mcp",
    c_address: status === "PENDING" ? null : TEST_WALLET_C,
    token_id: status === "APPROVED" ? "tok_1" : null,
    rejection_reason: status === "REJECTED" ? "Declined by wallet owner" : null,
    requested_scopes: ["read:balances"],
    requested_per_tx_limit_stroops: "250000000",
    requested_daily_limit_stroops: "1000000000",
    requested_ttl_seconds: 86_400,
    status,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    expires_at: "2026-01-02T00:00:00Z",
  };
}

describe("ActionRetryBanner and six view focus-recovery transitions (WCAG 2.2 SC 2.4.3)", () => {
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it("re-exports ActionRetryBanner and FocusRecoveryBoundary from primitives and barrel", () => {
    expect(ActionRetryBanner).toBe(PrimitiveActionRetryBanner);
    expect(FocusRecoveryBoundary).toBe(PrimitiveFocusRecoveryBoundary);
  });

  it("ActionRetryBanner stays mounted when empty, defaults live={false}, and restores focus without stealing active focus", async () => {
    const dom = createFocusDomHarness();
    let setErrorFn: ((next: string | null) => void) | null = null;

    function Demo() {
      const [error, setError] = useState<string | null>("Network request failed.");
      const headingRef = useRef<HTMLHeadingElement>(null);
      const inputRef = useRef<HTMLInputElement>(null);
      setErrorFn = setError;

      return (
        <main>
          <h1 ref={headingRef} data-testid="demo-heading">
            Summary
          </h1>
          <input ref={inputRef} data-testid="demo-input" />
          <ActionRetryBanner
            message={error}
            onRetry={() => setError(null)}
            restoreFocusTo={headingRef}
            data-testid="demo-retry-banner"
            retryTestId="demo-retry-btn"
          />
        </main>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Demo />
        </StrictMode>,
      );
    });

    const banner = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "demo-retry-banner",
    );
    expect(banner).not.toBeNull();
    // Defaults to live={false} to avoid double screen-reader announcements with announceNotice.
    expect(banner?.getAttribute("role")).toBeNull();
    expect(banner?.getAttribute("aria-live")).toBeNull();

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "demo-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const heading = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "demo-heading",
    );
    expect(dom.doc.activeElement).toBe(heading);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
    expect(heading?.getAttribute("tabindex")).toBe("-1");

    // Re-show error, focus unrelated input, then clear error in background -> must NOT steal focus.
    await act(async () => {
      setErrorFn?.("Transient error");
    });
    const input = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "demo-input",
    );
    input?.focus();
    expect(dom.doc.activeElement).toBe(input);

    await act(async () => {
      setErrorFn?.(null);
    });
    expect(dom.doc.activeElement).toBe(input);
  });

  it("1. PortfolioView restores focus from portfolio-account-retry-btn to balance heading on Retry", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();

    function Harness() {
      const [accountError, setAccountError] = useState<string | null>(
        "Could not load wallet balances.",
      );
      const wallet: WalletTestSlices = createWalletTestSlices({
        accountInfo: null,
        accountStatus: { loading: false, error: accountError, lastUpdatedAt: null },
        refreshWalletState: async () => {
          setAccountError(null);
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <PortfolioView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-account-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const balanceHeading = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-xlm-balance",
    );
    expect(dom.doc.activeElement).toBe(balanceHeading);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("2. PortfolioView restores focus from portfolio-activity-retry-btn to the Activity tabpanel on Retry", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();

    function Harness() {
      const [activityError, setActivityError] = useState<string | null>(
        "Could not load recent activity.",
      );
      const wallet: WalletTestSlices = createWalletTestSlices({
        accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C }),
        activity: [],
        activityStatus: { loading: false, error: activityError, lastUpdatedAt: null },
        refreshWalletState: async () => {
          setActivityError(null);
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <PortfolioView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const activityTab = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tab" && el.textContent.includes("Activity"),
    );
    expect(activityTab).not.toBeNull();
    await act(async () => {
      activityTab?.dispatchEvent(new FakeEvent("click"));
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-activity-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const activityPanel = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-activity"),
    );
    expect(dom.doc.activeElement).toBe(activityPanel);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("3. PortfolioView restores focus from portfolio-deploy-btn to balance heading after activation", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();

    function Harness() {
      const [deployed, setDeployed] = useState(false);
      const wallet: WalletTestSlices = createWalletTestSlices({
        accountInfo: makeAccountInfo({
          c_address: TEST_WALLET_C,
          deployed,
          ml_dsa_public_key_hex: deployed ? "aa".repeat(32) : null,
        }),
        deployCurrentAccount: async () => {
          setDeployed(true);
          return {
            c_address: TEST_WALLET_C,
            deployed: true,
            already_deployed: false,
            factory_contract_id: "CFACTORY123",
            tx_hash: "a".repeat(64),
          };
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <PortfolioView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const deployBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-deploy-btn",
    );
    expect(deployBtn).not.toBeNull();
    deployBtn?.focus();
    expect(dom.doc.activeElement).toBe(deployBtn);

    await act(async () => {
      deployBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "portfolio-deploy-btn"),
    ).toBeNull();
    const balanceHeading = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "portfolio-xlm-balance",
    );
    expect(dom.doc.activeElement).toBe(balanceHeading);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("4. PortfolioView restores focus from activity-show-more-btn to the first newly revealed row on the final page", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const activity = makeActivityItems(25);
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C }),
      activity,
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <PortfolioView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    const activityTab = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tab" && el.textContent.includes("Activity"),
    );
    await act(async () => {
      activityTab?.dispatchEvent(new FakeEvent("click"));
    });

    const showMoreBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "activity-show-more-btn",
    );
    expect(showMoreBtn).not.toBeNull();
    showMoreBtn?.focus();
    expect(dom.doc.activeElement).toBe(showMoreBtn);

    await act(async () => {
      showMoreBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "activity-show-more-btn",
      ),
    ).toBeNull();
    const rows = dom.container.findAll((el) => el.getAttribute("data-testid") === "activity-row");
    expect(rows).toHaveLength(25);
    expect(dom.doc.activeElement).toBe(rows[20]);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("5. ExploreView restores focus from explore-dapps-retry-btn to #dapp-search-input on Retry", async () => {
    const dom = createFocusDomHarness();
    let shouldFail = true;
    const adapter = makeAdapter({
      api: {
        listDapps: vi.fn((_category?: string, _signal?: AbortSignal): Promise<DappEntry[]> => {
          void _category;
          void _signal;
          if (shouldFail) {
            return Promise.reject(new Error("Directory temporarily unavailable"));
          }
          return new Promise<DappEntry[]>(() => {});
        }),
      },
    });
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C }),
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <ExploreView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "explore-dapps-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    shouldFail = false;
    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const searchInput = findElement(dom.container, (el) => el.id === "dapp-search-input");
    expect(dom.doc.activeElement).toBe(searchInput);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("6a. AgentPairView restores focus from pair-approve-btn to Go to AI Assistants link after approval", async () => {
    const dom = createFocusDomHarness();
    const pendingSession = makePairingSession("PENDING");
    const approvedSession = makePairingSession("APPROVED");
    const adapter = makeAdapter({
      searchParams: new URLSearchParams("id=pair_focus_1"),
      api: {
        getPairingSession: vi.fn(async () => pendingSession),
        approvePairing: vi.fn(async () => ({
          pairing: approvedSession,
          token: {
            token_id: "tok_1",
            label: "Claude Desktop",
            c_address: TEST_WALLET_C,
            scopes: ["read:balances" as const],
            per_tx_limit_stroops: "250000000",
            daily_limit_stroops: "1000000000",
            allowed_recipients: [],
            allowed_contracts: [],
            expires_at: "2026-01-02T00:00:00Z",
            revoked_at: null,
            created_at: "2026-01-01T00:00:00Z",
            last_used_at: null,
            daily_spent_or_pending_stroops: "0",
          },
        })),
      },
    });
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C }),
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <AgentPairView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const approveBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pair-approve-btn",
    );
    const pairForm = findElement(dom.container, (el) => el.id === "agent-pair-form");
    expect(approveBtn).not.toBeNull();
    expect(pairForm).not.toBeNull();
    approveBtn?.focus();
    expect(dom.doc.activeElement).toBe(approveBtn);

    await act(async () => {
      pairForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const goToAgentsLink = findElement(
      dom.container,
      (el) => el.tagName === "A" && el.textContent.includes("Go to AI Assistants"),
    );
    expect(goToAgentsLink).not.toBeNull();
    expect(dom.doc.activeElement).toBe(goToAgentsLink);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("6b. AgentPairView restores focus from pair-reject-btn to Go to AI Assistants link after rejection", async () => {
    const dom = createFocusDomHarness();
    const pendingSession = makePairingSession("PENDING");
    const rejectedSession = makePairingSession("REJECTED");
    const adapter = makeAdapter({
      searchParams: new URLSearchParams("id=pair_focus_1"),
      api: {
        getPairingSession: vi.fn(async () => pendingSession),
        rejectPairing: vi.fn(async () => rejectedSession),
      },
    });
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C }),
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <AgentPairView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const rejectBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pair-reject-btn",
    );
    expect(rejectBtn).not.toBeNull();
    rejectBtn?.focus();
    expect(dom.doc.activeElement).toBe(rejectBtn);

    await act(async () => {
      rejectBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const goToAgentsLink = findElement(
      dom.container,
      (el) => el.tagName === "A" && el.textContent.includes("Go to AI Assistants"),
    );
    expect(goToAgentsLink).not.toBeNull();
    expect(dom.doc.activeElement).toBe(goToAgentsLink);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("7. TokenDetailSheet restores focus from token-detail-activity-retry-btn to Recent activity heading when activityStatus.error clears", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const token = {
      asset: "XLM",
      sac_address: XLM_SAC,
      amount_stroops: "1000000000",
      display: "100.0000000",
    };

    function Harness() {
      const [activityError, setActivityError] = useState<string | null>(
        "Activity service temporarily unavailable.",
      );
      const wallet = createWalletTestSlices({
        accountInfo: makeAccountInfo({ c_address: TEST_WALLET_C, balances: [token] }),
        activity: [],
        activityStatus: { loading: false, error: activityError, lastUpdatedAt: null },
        refreshWalletState: async () => {
          setActivityError(null);
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <TokenDetailSheet token={token} onClose={vi.fn()} />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "token-detail-activity-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const activityHeading = findElement(
      dom.container,
      (el) => el.tagName === "H2" && el.textContent.includes("Recent XLM activity"),
    );
    expect(activityHeading).not.toBeNull();
    expect(dom.doc.activeElement).toBe(activityHeading);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("8a. SendSignView (Step 1) restores focus from send-account-retry-btn to send-token-search when accountStatus.error clears", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();

    function Harness() {
      const [accountError, setAccountError] = useState<string | null>(
        "Unable to load balances right now.",
      );
      const wallet = createWalletTestSlices({
        accountInfo: null,
        accountStatus: { loading: false, error: accountError, lastUpdatedAt: null },
        refreshWalletState: async () => {
          setAccountError(null);
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <SendSignView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "send-account-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const searchInput = findElement(dom.container, (el) => el.id === "send-token-search");
    expect(searchInput).not.toBeNull();
    expect(dom.doc.activeElement).toBe(searchInput);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("8b. SendSignView (Step 2) restores focus from send-account-retry-btn to transfer-recipient when accountStatus.error clears", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter({
      searchParams: new URLSearchParams(`asset=${XLM_SAC}`),
    });

    function Harness() {
      const [accountError, setAccountError] = useState<string | null>("Account fetch timed out.");
      const wallet = createWalletTestSlices({
        accountInfo: null,
        accountStatus: { loading: false, error: accountError, lastUpdatedAt: null },
        refreshWalletState: async () => {
          setAccountError(null);
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <SendSignView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    const retryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "send-account-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn?.focus();
    expect(dom.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const recipientInput = findElement(dom.container, (el) => el.id === "transfer-recipient");
    expect(recipientInput).not.toBeNull();
    expect(dom.doc.activeElement).toBe(recipientInput);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });
});
