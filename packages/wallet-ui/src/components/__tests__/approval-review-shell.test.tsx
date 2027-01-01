import React, { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import {
  AgentsView,
  ApprovalReviewShell,
  ApproveDetailView,
  FullTxApprovalView,
  PlatformAdapterProvider,
  type ApprovalItemResponse,
  type ApprovalSummary,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformStellarXdr,
} from "../../index";
import {
  FakeEvent,
  serializeFakeNode,
  setupFakeDom,
  type FakeElement,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import {
  TEST_RELAYER_G,
  TEST_WALLET_C,
  makeDangerRotateSignerTxXdr,
  makeSorobanTxXdr,
} from "../../testing/soroban-fixtures";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const ALT_RECIPIENT_G = "GB3JDWCQMUWMJ3I3M4J4F4K4L4M4N4O4P4Q4R4S4T4U4V4W4X4Y4Z222";

function createTestAdapter(overrides?: {
  searchParams?: URLSearchParams;
  api?: Partial<PlatformApiClient>;
  loadStellarXdr?: () => Promise<PlatformStellarXdr>;
  onPush?: (href: string) => void;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/approve",
      searchParams: overrides?.searchParams,
      fullPath: "/approve",
      push: overrides?.onPush ?? vi.fn<(href: string) => void>(),
      replace: vi.fn<(href: string) => void>(),
    },
    services: {
      api: {
        getApprovalItem: vi.fn(() => new Promise<ApprovalItemResponse>(() => {})),
        ...overrides?.api,
      },
      loadStellarXdr: overrides?.loadStellarXdr ?? (async () => realStellarXdr),
    },
  });
}

function createTestWallet(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    status: "unlocked",
    identity: {
      c_address: TEST_WALLET_C,
      public_key_sha256_hex: "aa".repeat(32),
      public_key_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    approvals: [],
    activity: [],
    refreshWalletState: vi.fn(),
    announceNotice: vi.fn(),
    unlock: vi.fn(),
    ...overrides,
  };
}

function findByTestId(container: FakeElement, testId: string): FakeElement | undefined {
  return container.findAll((el) => el.getAttribute("data-testid") === testId)[0];
}

function clickButton(button: FakeElement | null | undefined) {
  if (!button) throw new Error("Expected button element to exist");
  button.dispatchEvent(new FakeEvent("click", { bubbles: true }));
}

describe("ApprovalReviewShell unified review flows", () => {
  let dom: ReturnType<typeof setupFakeDom>;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    root = createRoot(dom.container as unknown as Element);
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
  });

  it("auto-expands native bundled actions details under risk banners when additionalActionsCount > 0 and keeps TechDetails collapsed", async () => {
    const adapter = createTestAdapter();
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve contract action"
              review={{
                actionLabel: "Claim reward",
                verifiedRecipient: TEST_RELAYER_G,
                unverifiedRecipient: ALT_RECIPIENT_G,
                additionalActionsCount: 1,
                bundledActions: [
                  {
                    id: "act-1",
                    actionLabel: "Claim reward",
                    balanceImpactLabel: null,
                    recipientAddress: null,
                    isSelfCall: false,
                    depth: 0,
                  },
                  {
                    id: "act-2",
                    actionLabel: "Change wallet signer",
                    balanceImpactLabel: null,
                    recipientAddress: TEST_WALLET_C,
                    isSelfCall: true,
                    depth: 1,
                  },
                ],
                riskWarnings: [
                  {
                    code: "NESTED_SUB_INVOCATIONS",
                    severity: "warning",
                    title: "Multiple bundled actions",
                    description:
                      "This authorization covers 2 contract calls. Review every nested action in the Bundled actions breakdown below.",
                  },
                ],
              }}
              techDetails={{
                label: "Technical details",
                testId: "shell-tech-details",
                content: <div data-testid="raw-xdr-block">raw_snake_case_payload</div>,
              }}
              actions={{
                confirmLabel: "Approve",
                cancelLabel: "Decline",
                onConfirm: () => {},
                onCancel: () => {},
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    const bundledDetails = findByTestId(dom.container, "approval-bundled-actions");
    const techDetails = findByTestId(dom.container, "shell-tech-details");

    expect(bundledDetails).toBeTruthy();
    expect(bundledDetails?.tagName).toBe("DETAILS");
    expect(bundledDetails?.getAttribute("open")).not.toBeNull();
    expect(bundledDetails?.getAttribute("name")).toBeNull();
    expect(techDetails).toBeTruthy();
    expect(techDetails?.getAttribute("open")).toBeNull();

    // Bundled actions appear directly after risk warnings and before TechDetails
    const riskIdx = html.indexOf("approval-risk-banners");
    const bundledIdx = html.indexOf('data-testid="approval-bundled-actions"');
    const techIdx = html.indexOf('data-testid="shell-tech-details"');
    expect(riskIdx).toBeGreaterThan(-1);
    expect(bundledIdx).toBeGreaterThan(riskIdx);
    expect(techIdx).toBeGreaterThan(bundledIdx);

    // Verified vs unverified recipient rows are clearly separated and use InspectableAddress
    expect(html).toContain('data-testid="approval-verified-recipient"');
    expect(html).toContain('data-testid="approval-unverified-recipient"');
    expect(html).toContain("App-provided recipient (unverified)");
    expect(html).toContain("Follow-up action");
    expect(html).not.toContain("Nested call");
    expect(html).not.toContain("Auth #");

    const verifiedRow = findByTestId(dom.container, "approval-verified-recipient");
    const unverifiedRow = findByTestId(dom.container, "approval-unverified-recipient");
    expect(verifiedRow?.textContent).toContain(truncateStrKey(TEST_RELAYER_G, 6, 5));
    expect(verifiedRow?.textContent).not.toContain(TEST_RELAYER_G);
    expect(unverifiedRow?.textContent).toContain(truncateStrKey(ALT_RECIPIENT_G, 6, 5));
    expect(unverifiedRow?.textContent).not.toContain(ALT_RECIPIENT_G);

    const verifiedBtn = verifiedRow?.findAll((el) => el.tagName === "BUTTON")[0];
    expect(verifiedBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(verifiedBtn?.getAttribute("translate")).toBe("no");
    await act(async () => {
      clickButton(verifiedBtn);
    });
    expect(verifiedBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(verifiedRow?.textContent).toContain(TEST_RELAYER_G);
  });

  it("renders Step N badges for multi-step bundled actions and known contract labels alongside InspectableAddress", async () => {
    const adapter = createTestAdapter();
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve transfer"
              review={{
                actionLabel: "Send 10.00 USDC",
                verifiedRecipient: USDC_SAC_TESTNET,
                additionalActionsCount: 1,
                bundledActions: [
                  {
                    id: "step-1",
                    actionLabel: "Send 10.00 USDC",
                    balanceImpactLabel: "-10.00 USDC",
                    recipientAddress: NATIVE_XLM_SAC_TESTNET,
                    isSelfCall: false,
                    depth: 0,
                    authIndex: 1,
                  },
                  {
                    id: "step-2",
                    actionLabel: "Run app contract action",
                    balanceImpactLabel: null,
                    recipientAddress: null,
                    isSelfCall: false,
                    depth: 0,
                    authIndex: 2,
                  },
                ],
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    expect(html).toContain("Step 1");
    expect(html).toContain("Step 2");
    expect(html).not.toContain("Auth #1");
    expect(html).not.toContain("Auth #2");

    const verifiedRow = findByTestId(dom.container, "approval-verified-recipient");
    expect(verifiedRow?.textContent).toContain("USD Coin (USDC)");
    expect(verifiedRow?.textContent).toContain(truncateStrKey(USDC_SAC_TESTNET, 6, 5));
    expect(verifiedRow?.textContent).not.toContain(USDC_SAC_TESTNET);

    const firstAction = findByTestId(dom.container, "approval-bundled-action-0");
    expect(firstAction?.textContent).toContain("Stellar Lumens (XLM)");
    expect(firstAction?.textContent).toContain(truncateStrKey(NATIVE_XLM_SAC_TESTNET, 6, 5));
  });

  it("renders terminal state with cancelable popup auto-close and explicit footer actions", async () => {
    vi.useFakeTimers();
    const onCloseWindow = vi.fn();
    const adapter = createTestAdapter();

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve transaction"
              review={{ actionLabel: "Send XLM" }}
              terminalState={{
                outcome: "approved",
                title: "Approved and signed",
                subtitle: "Response sent to TestApp.",
                message: "Approved and signed.",
                onCloseWindow,
                autoCloseMs: 2500,
                backToWalletHref: "/home",
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const autoCloseBanner = findByTestId(dom.container, "approval-autoclose-banner");
    expect(autoCloseBanner?.getAttribute("role")).toBe("status");
    expect(autoCloseBanner?.getAttribute("aria-live")).toBe("polite");

    const stayOpenBtn = findByTestId(dom.container, "approval-cancel-autoclose-btn");
    const closeBtn = findByTestId(dom.container, "approval-terminal-close-btn");
    expect(stayOpenBtn).toBeTruthy();
    expect(closeBtn).toBeTruthy();
    expect(findByTestId(dom.container, "approval-terminal-back-link")).toBeTruthy();

    // Focus and click Stay open -> cancels auto-close, removes visible banner, and restores focus to Close window
    stayOpenBtn!.focus();
    expect(dom.doc.activeElement).toBe(stayOpenBtn);
    await act(async () => {
      clickButton(stayOpenBtn);
    });

    expect(findByTestId(dom.container, "approval-cancel-autoclose-btn")).toBeUndefined();
    expect(autoCloseBanner?.className).toContain("sr-only");
    expect(dom.doc.activeElement).toBe(closeBtn);
    expect(dom.doc.activeElement?.isConnected).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(onCloseWindow).not.toHaveBeenCalled();

    // Clicking Close window still invokes handler explicitly
    await act(async () => {
      clickButton(closeBtn);
    });
    expect(onCloseWindow).toHaveBeenCalledTimes(1);
  });

  it("restores focus to primary return link or main h1 fallback when auto-close banner collapses", async () => {
    await act(async () => {
      root?.unmount();
    });
    dom.cleanup();

    let domRef: ReturnType<typeof setupFakeDom> | null = null;
    dom = setupFakeDom({
      querySelectorAll: (selector: string) => {
        if (!domRef) return [];
        const body = domRef.doc.body;
        if (selector === "main h1") {
          const mains = body.findAll((el) => el.tagName === "MAIN" && !el.hidden);
          for (const main of mains) {
            const heading = main.findAll((el) => el.tagName === "H1")[0];
            if (heading) return [heading];
          }
          return [];
        }
        return [];
      },
    });
    domRef = dom;
    root = createRoot(dom.container as unknown as Element);

    const onCloseWindow = vi.fn();
    const adapter = createTestAdapter();

    // 1. When returnUrl is present alongside onCloseWindow, Stay open restores focus to Return to app link
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve transaction"
              review={{ actionLabel: "Send XLM" }}
              terminalState={{
                outcome: "approved",
                title: "Approved and signed",
                message: "Approved and signed.",
                returnUrl: "https://example.test/return",
                backToWalletHref: "/home",
                onCloseWindow,
                autoCloseMs: 2500,
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const stayOpenBtn = findByTestId(dom.container, "approval-cancel-autoclose-btn");
    const returnLink = findByTestId(dom.container, "approval-terminal-return-link");
    expect(stayOpenBtn).toBeTruthy();
    expect(returnLink).toBeTruthy();

    stayOpenBtn!.focus();
    await act(async () => {
      clickButton(stayOpenBtn);
    });

    expect(dom.doc.activeElement).toBe(returnLink);
    expect(dom.doc.activeElement?.isConnected).toBe(true);

    // 2. When no terminal footer action remains mounted on banner collapse, focus falls back to main h1
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(dom.container as unknown as Element);

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve transaction"
              review={{ actionLabel: "Send XLM" }}
              terminalState={{
                outcome: "approved",
                title: "Approved and signed",
                message: "Approved and signed.",
                onCloseWindow,
                autoCloseMs: 2500,
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const stayOpenBtn2 = findByTestId(dom.container, "approval-cancel-autoclose-btn");
    expect(stayOpenBtn2).toBeTruthy();
    stayOpenBtn2!.focus();

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApprovalReviewShell
              headerLabel="Turq Wallet"
              title="Approve transaction"
              review={{ actionLabel: "Send XLM" }}
              terminalState={{
                outcome: "approved",
                title: "Approved and signed",
                message: "Approved and signed.",
              }}
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const mainHeading = dom.container.findAll((el) => el.tagName === "H1")[0];
    expect(mainHeading).toBeTruthy();
    expect(dom.doc.activeElement).toBe(mainHeading);
    expect(dom.doc.activeElement?.isConnected).toBe(true);
    expect(mainHeading?.getAttribute("tabindex")).toBe("-1");
  });

  it("announces approved terminal state politely once under React.StrictMode and supports announceApproval=false", async () => {
    const announceLive = vi.fn();
    const adapter = createTestAdapter();

    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createTestWallet({ announceLive })}>
              <ApprovalReviewShell
                headerLabel="Turq Wallet"
                title="Approve request"
                review={{ actionLabel: "Sign message" }}
                terminalState={null}
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });
    expect(announceLive).not.toHaveBeenCalled();

    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createTestWallet({ announceLive })}>
              <ApprovalReviewShell
                headerLabel="Turq Wallet"
                title="Approve request"
                review={{ actionLabel: "Sign message" }}
                terminalState={{
                  outcome: "approved",
                  title: "Approved and signed",
                  message: "Approved and signed.",
                }}
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    expect(announceLive).toHaveBeenCalledTimes(1);
    expect(announceLive).toHaveBeenCalledWith("polite", "Approved and signed.");
    expect(findByTestId(dom.container, "approval-terminal-approved")?.textContent).toContain(
      "Approved and signed.",
    );

    // Caller opt-out via announceApproval: false suppresses duplicate announcements
    announceLive.mockClear();
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createTestWallet({ announceLive })}>
              <ApprovalReviewShell
                headerLabel="Turq Wallet"
                title="Approve request"
                review={{ actionLabel: "Sign message" }}
                terminalState={{
                  outcome: "approved",
                  title: "Approved & Signed",
                  message: "Approved & Signed",
                  announceApproval: false,
                }}
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    expect(announceLive).not.toHaveBeenCalled();
    expect(findByTestId(dom.container, "approval-terminal-approved")?.textContent).toContain(
      "Approved & Signed",
    );
  });

  it("FullTxApprovalView renders plain-language action label and recovers in-place via Retry check after simulation failure", async () => {
    const unsignedXdr = makeSorobanTxXdr({
      outerMethod: "transfer",
    });

    const runRecordingSimulation = vi
      .fn()
      .mockRejectedValueOnce(new Error("RPC temporarily unavailable"))
      .mockResolvedValueOnce({
        assembledXdrB64: unsignedXdr,
        authEntriesToSign: [],
        authPayloadHashHex: "ab".repeat(32),
        minResourceFeeStroops: "100000",
      });

    const adapter = createTestAdapter({
      loadStellarXdr: async () => ({
        ...realStellarXdr,
        runRecordingSimulation,
      }),
    });
    const closeApprovalModal = vi.fn();

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createTestWallet({
              relayerGAddress: TEST_RELAYER_G,
              modalTarget: {
                mode: "user",
                contractId: NATIVE_XLM_SAC_TESTNET,
                method: "transfer",
                args: [],
                summary: "Send 12.5 XLM",
                originLabel: "Turq Wallet",
                balanceDeltaLabel: "-12.5 XLM",
                resolve: () => {},
              },
              closeApprovalModal,
            })}
          >
            <FullTxApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // First attempt failed -> Retry check is shown and modal did not close
    const retryBtn = findByTestId(dom.container, "approval-retry-check-btn");
    expect(retryBtn).toBeTruthy();
    expect(closeApprovalModal).not.toHaveBeenCalled();

    // Click Retry check -> second attempt succeeds
    await act(async () => {
      clickButton(retryBtn);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(runRecordingSimulation).toHaveBeenCalledTimes(2);
    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    const techIdx = html.indexOf('data-testid="full-approval-tech-details"');
    expect(techIdx).toBeGreaterThan(-1);
    const aboveFold = html.slice(0, techIdx);
    expect(aboveFold).toContain("Transfer XLM");
    expect(aboveFold).not.toContain("transfer");
    expect(findByTestId(dom.container, "approval-retry-check-btn")).toBeUndefined();
  });

  it("ApproveDetailView separates verified vs unverified recipients and auto-expands bundled actions", async () => {
    const unsignedXdr = makeDangerRotateSignerTxXdr({ walletCAddress: TEST_WALLET_C });
    const item: ApprovalItemResponse = {
      approval_id: "appr-123",
      c_address: TEST_WALLET_C,
      token_id: "tok-1",
      kind: "contract_call",
      status: "PENDING_APPROVAL",
      asset_or_contract: NATIVE_XLM_SAC_TESTNET,
      method: "claim_reward",
      summary: "Claim staking reward",
      recipient: ALT_RECIPIENT_G,
      amount_stroops: "500000000",
      args_json: [],
      unsigned_xdr: unsignedXdr,
      ml_dsa_pk_hex: "bb".repeat(32),
      network_passphrase: STELLAR_TESTNET_PASSPHRASE,
      risk_flags: [],
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams({ id: "appr-123" }),
      api: {
        getApprovalItem: vi.fn().mockResolvedValue(item),
      },
    });

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    const bundled = findByTestId(dom.container, "approval-bundled-actions");
    expect(bundled).toBeTruthy();
    expect(bundled?.getAttribute("open")).not.toBeNull();
    expect(html).toContain('data-testid="approval-detail-unverified-recipient"');
    expect(html).toContain("approval-auth-risk-self_call_rotate_signer");
  });

  it("renders bundled-action recipients with InspectableAddress without hover-only title and copies full address with live-region feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    try {
      const adapter = createTestAdapter();
      await act(async () => {
        root?.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createTestWallet()}>
              <ApprovalReviewShell
                headerLabel="Turq Wallet"
                title="Approve contract action"
                review={{
                  actionLabel: "Transfer XLM",
                  additionalActionsCount: 1,
                  bundledActions: [
                    {
                      id: "act-1",
                      actionLabel: "Transfer XLM",
                      balanceImpactLabel: "-10 XLM",
                      recipientAddress: TEST_WALLET_C,
                      isSelfCall: false,
                      depth: 0,
                    },
                  ],
                }}
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });

      const bundled = findByTestId(dom.container, "approval-bundled-actions");
      expect(bundled).toBeTruthy();

      // No hover-only title attribute on bundled recipient address
      const bundledHtmlBefore = serializeFakeNode(bundled!);
      expect(bundledHtmlBefore).not.toContain(`title="${TEST_WALLET_C}"`);
      expect(bundledHtmlBefore).not.toContain("<code");

      const disclosureBtn = bundled!.findAll(
        (el) => el.tagName === "BUTTON" && el.getAttribute("aria-expanded") === "false",
      )[0];
      expect(disclosureBtn).toBeTruthy();
      expect(disclosureBtn?.getAttribute("translate")).toBe("no");

      await act(async () => {
        clickButton(disclosureBtn);
      });

      expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("true");
      const panelId = disclosureBtn?.getAttribute("aria-controls");
      expect(panelId).toBeTruthy();

      const panel = bundled!.findAll((el) => el.getAttribute("id") === panelId)[0];
      expect(panel).toBeTruthy();
      const fullAddressSpan = panel!.findAll(
        (el) => el.tagName === "SPAN" && el.textContent === TEST_WALLET_C,
      )[0];
      expect(fullAddressSpan).toBeTruthy();
      expect(fullAddressSpan?.getAttribute("translate")).toBe("no");

      const copyBtn = panel!.findAll((el) => el.tagName === "BUTTON")[0];
      const liveRegion = panel!.findAll((el) => el.getAttribute("role") === "status")[0];
      expect(copyBtn).toBeTruthy();
      expect(liveRegion).toBeTruthy();

      await act(async () => {
        clickButton(copyBtn);
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith(TEST_WALLET_C);
      expect(liveRegion?.textContent).toBe("Recipient address copied.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ApproveDetailView uses InspectableAddress in wrong-wallet alert and moves raw XDR parser error to TechDetails", async () => {
    const item: ApprovalItemResponse = {
      approval_id: "appr-bad-xdr",
      c_address: NATIVE_XLM_SAC_TESTNET,
      token_id: "tok-1",
      kind: "transfer",
      status: "PENDING_APPROVAL",
      asset_or_contract: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      summary: "Send 5 XLM",
      recipient: ALT_RECIPIENT_G,
      amount_stroops: "50000000",
      args_json: [],
      unsigned_xdr: "not-valid-base64!",
      ml_dsa_pk_hex: "bb".repeat(32),
      network_passphrase: STELLAR_TESTNET_PASSPHRASE,
      risk_flags: [],
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams({ id: "appr-bad-xdr" }),
      api: {
        getApprovalItem: vi.fn().mockResolvedValue(item),
      },
    });

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    const techIdx = html.indexOf('data-testid="approval-detail-tech-details"');
    expect(techIdx).toBeGreaterThan(-1);
    const aboveFold = html.slice(0, techIdx);

    // Wrong-wallet alert uses truncated InspectableAddress instead of raw 56-char strings
    expect(aboveFold).toContain("Wrong unlocked wallet");
    expect(aboveFold).toContain(truncateStrKey(NATIVE_XLM_SAC_TESTNET, 6, 5));
    expect(aboveFold).toContain(truncateStrKey(TEST_WALLET_C, 6, 5));
    expect(aboveFold).not.toContain(NATIVE_XLM_SAC_TESTNET);
    expect(aboveFold).not.toContain(TEST_WALLET_C);

    // Decode error box is plain language while raw parser error lives in TechDetails
    const decodeAlert = findByTestId(dom.container, "approval-auth-decode-error");
    expect(decodeAlert?.textContent).toContain("Could not read transaction details");
    expect(decodeAlert?.textContent).not.toContain("Malformed base64");
    expect(decodeAlert?.textContent).not.toContain("preimageXdr");

    const techErrorDetail = findByTestId(dom.container, "approval-auth-decode-error-detail");
    expect(techErrorDetail?.textContent).toContain("Malformed base64");

    const signBtn = findByTestId(dom.container, "approve-detail-sign-btn");
    expect(signBtn?.disabled).toBe(true);
  });

  it("ApproveDetailView displays AI Assistant origin, omits Requested amount hero on zero-value contract calls, and makes 0 listTokens calls", async () => {
    const unsignedXdr = makeSorobanTxXdr({
      outerContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      outerMethod: "claim_reward",
      authEntries: [],
    });
    const listTokens = vi.fn().mockResolvedValue([]);
    const item: ApprovalItemResponse = {
      approval_id: "appr-zero-call",
      c_address: TEST_WALLET_C,
      token_id: "tok_0123456789abcdef0123456789abcdef",
      token_label: "Claude Desktop",
      kind: "contract_call",
      status: "PENDING_APPROVAL",
      asset_or_contract: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      method: "claim_reward",
      summary: "Claim daily staking reward",
      recipient: null,
      amount_stroops: "0",
      args_json: [],
      unsigned_xdr: unsignedXdr,
      ml_dsa_pk_hex: "bb".repeat(32),
      network_passphrase: STELLAR_TESTNET_PASSPHRASE,
      risk_flags: [],
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams({ id: "appr-zero-call" }),
      api: {
        getApprovalItem: vi.fn().mockResolvedValue(item),
        listTokens,
      },
    });

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    expect(listTokens).not.toHaveBeenCalled();
    expect(html).toContain("AI Assistant");
    expect(findByTestId(dom.container, "approval-detail-origin")?.textContent).toBe(
      "Claude Desktop",
    );
    expect(html).not.toContain("Requested amount");
    expect(html).not.toContain("0.00 TOKEN");
  });

  it("ApproveDetailView falls back to truncated token_id when token_label is null and keeps Requested amount hero on transfers and non-zero contract calls", async () => {
    const unsignedXdr = makeSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "transfer",
      authEntries: [],
    });
    const transferItem: ApprovalItemResponse = {
      approval_id: "appr-transfer-fallback",
      c_address: TEST_WALLET_C,
      token_id: "tok_0123456789abcdef0123456789abcdef",
      token_label: null,
      kind: "transfer",
      status: "PENDING_APPROVAL",
      asset_or_contract: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      summary: "Send 2.5 XLM",
      recipient: ALT_RECIPIENT_G,
      amount_stroops: "25000000",
      args_json: [],
      unsigned_xdr: unsignedXdr,
      ml_dsa_pk_hex: "bb".repeat(32),
      network_passphrase: STELLAR_TESTNET_PASSPHRASE,
      risk_flags: [],
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams({ id: "appr-transfer-fallback" }),
      api: {
        getApprovalItem: vi.fn().mockResolvedValue(transferItem),
      },
    });

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const html = dom.container.childNodes.map(serializeFakeNode).join("");
    expect(findByTestId(dom.container, "approval-detail-origin")?.textContent).toBe(
      "tok_012345…cdef",
    );
    expect(html).toContain("Requested amount");
    expect(html).toContain("2.50 XLM");
  });

  it("AgentsView displays requesting assistant labels and omits Amount: 0.00 on zero-value contract calls", async () => {
    const zeroCall: ApprovalSummary = {
      approval_id: "apr-zero",
      c_address: TEST_WALLET_C,
      token_id: "tok_claude",
      token_label: "Claude Desktop",
      kind: "contract_call",
      status: "PENDING_APPROVAL",
      asset_or_contract: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
      method: "claim_reward",
      recipient: null,
      amount_stroops: "0",
      risk_flags: [],
      summary: "Claim staking reward",
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };
    const transferApproval: ApprovalSummary = {
      approval_id: "apr-xfer",
      c_address: TEST_WALLET_C,
      token_id: "tok_cursor",
      token_label: "Cursor Agent",
      kind: "transfer",
      status: "PENDING_APPROVAL",
      asset_or_contract: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      recipient: ALT_RECIPIENT_G,
      amount_stroops: "15000000",
      risk_flags: [],
      summary: "Send 1.50 XLM",
      tx_hash: null,
      error_message: null,
      created_at: "2026-12-30T00:00:00.000Z",
      updated_at: "2026-12-30T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };

    const adapter = createTestAdapter({
      api: {
        listTokens: vi.fn().mockResolvedValue([]),
      },
    });

    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createTestWallet({
              approvals: [zeroCall, transferApproval],
            })}
          >
            <AgentsView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(findByTestId(dom.container, "pending-approval-assistant-apr-zero")?.textContent).toBe(
      "Claude Desktop",
    );
    const zeroAmountEl = findByTestId(dom.container, "pending-approval-amount-apr-zero");
    expect(zeroAmountEl?.textContent).toContain("No direct transfer");
    expect(zeroAmountEl?.textContent).not.toContain("Amount: 0.00");

    expect(findByTestId(dom.container, "pending-approval-assistant-apr-xfer")?.textContent).toBe(
      "Cursor Agent",
    );
    expect(findByTestId(dom.container, "pending-approval-amount-apr-xfer")?.textContent).toContain(
      "Amount: 1.50 XLM",
    );
  });

  it("renders ReviewErrorBox technicalDetail inside a collapsed TechDetails disclosure with ScrollableRegion and CopyButton liveStatus", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    try {
      const adapter = createTestAdapter();
      await act(async () => {
        root?.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createTestWallet()}>
              <ApprovalReviewShell
                headerLabel="Transaction Review"
                title="Confirm transaction"
                errorBox={{
                  title: "Transaction check failed",
                  message:
                    "This transaction could not be checked right now. Check your balance and try again.",
                  technicalDetail: "Soroban simulation failed: HostError: Error(Contract, #7)",
                  testId: "sim-error-box",
                }}
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });

      const alertBox = findByTestId(dom.container, "sim-error-box");
      expect(alertBox).toBeDefined();
      expect(alertBox?.getAttribute("role")).toBe("alert");
      expect(alertBox?.getAttribute("aria-live")).toBe("assertive");
      expect(alertBox?.getAttribute("aria-atomic")).toBe("true");
      expect(alertBox?.textContent).toContain("This transaction could not be checked right now.");

      const techDetails = findByTestId(dom.container, "sim-error-box-tech-details");
      expect(techDetails?.tagName).toBe("DETAILS");
      expect(techDetails?.hasAttribute("open")).toBe(false);
      expect((techDetails?.parentNode as FakeElement | null)?.getAttribute("aria-live")).toBe(
        "off",
      );

      const detailText = findByTestId(dom.container, "sim-error-box-tech-detail-text");
      expect(detailText?.tagName).toBe("PRE");
      expect(detailText?.getAttribute("role")).toBe("region");
      expect(detailText?.getAttribute("tabindex")).toBe("0");
      const labelledById = detailText?.getAttribute("aria-labelledby");
      expect(labelledById).toBeTruthy();
      const labelEl = dom.container.findAll((el) => el.getAttribute("id") === labelledById)[0];
      expect(labelEl?.textContent).toBe("Diagnostic output");
      expect(detailText?.getAttribute("translate")).toBe("no");
      expect(detailText?.classList.contains("turq-scrollable-region")).toBe(true);
      expect(detailText?.textContent).toBe(
        "Soroban simulation failed: HostError: Error(Contract, #7)",
      );

      const codeChild = detailText?.findAll((el) => el.tagName === "CODE")[0];
      expect(codeChild).toBeDefined();
      expect(codeChild?.getAttribute("translate")).toBe("no");
      expect(codeChild?.textContent).toBe(
        "Soroban simulation failed: HostError: Error(Contract, #7)",
      );

      const copyBtn = findByTestId(dom.container, "sim-error-box-copy-tech-detail");
      expect(copyBtn).toBeDefined();
      expect(copyBtn?.classList.contains("touch-target-24")).toBe(true);

      const liveStatus = findByTestId(dom.container, "sim-error-box-copy-tech-detail-status");
      expect(liveStatus).toBeDefined();
      expect(liveStatus?.getAttribute("role")).toBe("status");
      expect(liveStatus?.getAttribute("aria-live")).toBe("polite");
      expect(liveStatus?.getAttribute("aria-atomic")).toBe("true");
      expect(liveStatus?.textContent).toBe("");

      // First copy succeeds -> polite status region announces copied message
      await act(async () => {
        clickButton(copyBtn);
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(
        "Soroban simulation failed: HostError: Error(Contract, #7)",
      );
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("copied");
      expect(liveStatus?.textContent).toBe("Diagnostic output copied.");

      // Repeat copy toggles trailing no-break space so VoiceOver re-announces
      await act(async () => {
        clickButton(copyBtn);
        await Promise.resolve();
      });
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("copied");
      expect(liveStatus?.textContent).toBe("Diagnostic output copied.\u00A0");

      // Clipboard denial -> polite status region announces copy failure
      await act(async () => {
        clickButton(copyBtn);
        await Promise.resolve();
      });
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("error");
      expect(copyBtn?.textContent).toContain("Copy failed");
      expect(liveStatus?.textContent.trim()).toBe(
        "Could not copy diagnostic output. Select and copy it manually.",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
