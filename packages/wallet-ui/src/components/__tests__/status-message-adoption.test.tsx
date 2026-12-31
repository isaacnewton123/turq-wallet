import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
} from "@turq/wallet-core/stroops-format";
import {
  AgentPairView,
  ApproveDetailView,
  DappApprovalReview,
  ExploreView,
  FullTxApprovalView,
  OnboardingStudio,
  PlatformAdapterProvider,
  ReviewErrorBox,
  ReviewInlineGateCard,
  SendSignView,
  StatusMessage,
  UnlockScreen,
  WalletShell,
  type ApprovalItemResponse,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformStellarXdr,
} from "../../index";
import { StatusMessage as PrimitiveStatusMessage } from "../../primitives";
import { FakeEvent, setupFakeDom, type FakeElement } from "../../testing/dom-shim";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import {
  TEST_RELAYER_G,
  TEST_WALLET_C,
  makeSorobanAuthEntry,
  makeSorobanAuthPreimageB64,
  makeSorobanTxXdr,
} from "../../testing/soroban-fixtures";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createTestAdapter(overrides?: {
  searchParams?: URLSearchParams;
  loadStellarXdr?: () => Promise<PlatformStellarXdr>;
  api?: Partial<PlatformApiClient>;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/review",
      searchParams: overrides?.searchParams,
      fullPath: "/review",
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      api: {
        getApprovalItem: vi.fn(() => new Promise<ApprovalItemResponse>(() => {})),
        getPairingSession: vi.fn(() => new Promise<PairingSessionPublic>(() => {})),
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
    refreshHealth: vi.fn(async () => null),
    announceNotice: vi.fn(),
    unlock: vi.fn(),
    ...overrides,
  };
}

function findStatusNodes(container: FakeElement): FakeElement[] {
  return container.findAll(
    (el) =>
      el.getAttribute("role") === "status" &&
      el.getAttribute("aria-live") === "polite" &&
      el.getAttribute("aria-atomic") === "true",
  );
}

function findAlertNodes(container: FakeElement): FakeElement[] {
  return container.findAll(
    (el) =>
      el.getAttribute("role") === "alert" &&
      el.getAttribute("aria-live") === "assertive" &&
      el.getAttribute("aria-atomic") === "true",
  );
}

describe("persistent StatusMessage adoption in @turq/wallet-ui", () => {
  let dom: ReturnType<typeof setupFakeDom>;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    root = createRoot(dom.container as unknown as Element);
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

  it("re-exports StatusMessage from @turq/wallet-ui/primitives", () => {
    expect(PrimitiveStatusMessage).toBe(StatusMessage);
  });

  it("renders role='alert' and aria-live='assertive' when politeness='assertive' while keeping the container persistently mounted", async () => {
    await act(async () => {
      root!.render(
        <StatusMessage politeness="assertive" data-testid="assertive-status" className="alert-box">
          {null}
        </StatusMessage>,
      );
    });

    const node = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "assertive-status",
    )[0]!;
    expect(node).toBeTruthy();
    expect(node.getAttribute("role")).toBe("alert");
    expect(node.getAttribute("aria-live")).toBe("assertive");
    expect(node.getAttribute("aria-atomic")).toBe("true");
    expect(node.className).toBe("sr-only");
    expect(node.textContent).toBe("");

    await act(async () => {
      root!.render(
        <StatusMessage politeness="assertive" data-testid="assertive-status" className="alert-box">
          Relayer unavailable
        </StatusMessage>,
      );
    });

    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "assertive-status")[0],
    ).toBe(node);
    expect(node.getAttribute("role")).toBe("alert");
    expect(node.getAttribute("aria-live")).toBe("assertive");
    expect(node.getAttribute("aria-atomic")).toBe("true");
    expect(node.className).toBe("alert-box");
    expect(node.textContent).toBe("Relayer unavailable");

    await act(async () => {
      root!.render(
        <StatusMessage politeness="assertive" data-testid="assertive-status" className="alert-box">
          {null}
        </StatusMessage>,
      );
    });

    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "assertive-status")[0],
    ).toBe(node);
    expect(node.className).toBe("sr-only");
    expect(node.textContent).toBe("");
  });

  it("keeps StatusMessage persistently mounted and updates confirmLabel during turq:sign_transaction and turq:sign_auth_entry inspection", async () => {
    const txDeferred = createDeferred<PlatformStellarXdr>();
    const txAdapter = createTestAdapter({ loadStellarXdr: () => txDeferred.promise });
    const wallet = createTestWallet();

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={txAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{
                method: "turq:sign_transaction",
                unsignedXdr: makeSorobanTxXdr({ outerMethod: "transfer" }),
              }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={false}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="approve-btn"
              originTestId="origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const txLiveNode = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "dapp-inspection-loading",
    )[0]!;
    expect(txLiveNode).toBeTruthy();
    expect(txLiveNode.getAttribute("role")).toBe("status");
    expect(txLiveNode.getAttribute("aria-live")).toBe("polite");
    expect(txLiveNode.getAttribute("aria-atomic")).toBe("true");
    expect(txLiveNode.textContent).toBe("Inspecting transaction details…");

    const txApproveBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "approve-btn",
    )[0]!;
    expect(txApproveBtn.disabled).toBe(true);
    expect(txApproveBtn.textContent).toBe("Inspecting…");

    await act(async () => {
      txDeferred.resolve(realStellarXdr);
      await txDeferred.promise;
    });

    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "dapp-inspection-loading",
      )[0],
    ).toBe(txLiveNode);
    expect(txLiveNode.textContent).toBe("");
    expect(txLiveNode.className).toBe("sr-only");
    expect(txApproveBtn.disabled).toBe(false);
    expect(txApproveBtn.textContent).toBe("Approve & Sign");

    const authDeferred = createDeferred<PlatformStellarXdr>();
    const authAdapter = createTestAdapter({ loadStellarXdr: () => authDeferred.promise });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={authAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{
                method: "turq:sign_auth_entry",
                preimageXdr: makeSorobanAuthPreimageB64(),
              }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={false}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="approve-btn"
              originTestId="origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(txLiveNode.textContent).toBe("Inspecting authorization details…");
    expect(txApproveBtn.disabled).toBe(true);
    expect(txApproveBtn.textContent).toBe("Inspecting…");

    await act(async () => {
      authDeferred.resolve(realStellarXdr);
      await authDeferred.promise;
    });

    expect(txLiveNode.textContent).toBe("");
    expect(txLiveNode.className).toBe("sr-only");
    expect(txApproveBtn.disabled).toBe(false);
    expect(txApproveBtn.textContent).toBe("Approve & Sign");
  });

  it("keeps a persistent StatusMessage mounted across all status branches in ReviewInlineGateCard", async () => {
    const adapter = createTestAdapter();
    const wallet = createTestWallet({ status: "locked" });

    const renderGate = async (status: "loading" | "no_vault" | "locked" | "unlocked") => {
      await act(async () => {
        root!.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <ReviewInlineGateCard status={status} loadingText="Loading wallet gate…" />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
    };

    await renderGate("locked");
    const statusNodes = findStatusNodes(dom.container);
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    await renderGate("loading");
    expect(findStatusNodes(dom.container)).toEqual([liveNode]);
    expect(liveNode.textContent).toBe("Loading wallet gate…");
    expect(liveNode.className).toContain("rounded-3xl");

    await renderGate("no_vault");
    expect(findStatusNodes(dom.container)).toEqual([liveNode]);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");

    await renderGate("unlocked");
    expect(findStatusNodes(dom.container)).toEqual([liveNode]);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("hoists a persistent sr-only StatusMessage above conditional branches in ApproveDetailView without duplicating accessible text", async () => {
    const approvalDeferred = createDeferred<ApprovalItemResponse>();
    const adapter = createTestAdapter({
      searchParams: new URLSearchParams("id=apr_1"),
      api: {
        getApprovalItem: vi.fn(() => approvalDeferred.promise),
      },
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "locked", identity: null })}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    // Hoisted ApproveDetailView StatusMessage is mounted before unlocking (first status node).
    const initialStatusNodes = findStatusNodes(dom.container);
    expect(initialStatusNodes.length).toBeGreaterThanOrEqual(1);
    const hoistedLiveNode = initialStatusNodes[0]!;
    expect(hoistedLiveNode.className).toBe("sr-only");
    expect(hoistedLiveNode.textContent).toBe("");

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "unlocked" })}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(findStatusNodes(dom.container)).toEqual([hoistedLiveNode]);
    expect(hoistedLiveNode.textContent).toBe("Fetching AI assistant request details…");

    const visualLoadingBoxes = dom.container.findAll(
      (el) =>
        el.getAttribute("role") !== "status" &&
        el.childNodes.every((child) => child.nodeType === 3) &&
        el.textContent === "Fetching AI assistant request details…",
    );
    expect(visualLoadingBoxes.length).toBe(1);
    expect(visualLoadingBoxes[0]!.getAttribute("aria-hidden")).toBe("true");

    await act(async () => {
      approvalDeferred.resolve({
        approval_id: "apr_1",
        token_id: "tok_1",
        c_address: TEST_WALLET_C,
        kind: "transfer",
        asset_or_contract: NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        recipient: TEST_RELAYER_G,
        amount_stroops: "10000000",
        summary: "Send 1 XLM",
        args_json: {},
        risk_flags: [],
        status: "PENDING_APPROVAL",
        unsigned_xdr: makeSorobanTxXdr({ outerMethod: "transfer" }),
        ml_dsa_pk_hex: "cd".repeat(32),
        network_passphrase: STELLAR_TESTNET_PASSPHRASE,
        tx_hash: null,
        error_message: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        expires_at: "2026-01-02T00:00:00Z",
      });
      await approvalDeferred.promise;
    });

    expect(findStatusNodes(dom.container)[0]).toBe(hoistedLiveNode);
    expect(hoistedLiveNode.textContent).toBe("");
    expect(hoistedLiveNode.className).toBe("sr-only");
  });

  it("hoists a persistent sr-only StatusMessage above conditional branches in AgentPairView without duplicating accessible text", async () => {
    const pairingDeferred = createDeferred<PairingSessionPublic>();
    const adapter = createTestAdapter({
      searchParams: new URLSearchParams("id=pair_1"),
      api: {
        getPairingSession: vi.fn(() => pairingDeferred.promise),
      },
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "locked", identity: null })}>
            <AgentPairView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialStatusNodes = findStatusNodes(dom.container);
    expect(initialStatusNodes.length).toBeGreaterThanOrEqual(1);
    const hoistedLiveNode = initialStatusNodes[0]!;
    expect(hoistedLiveNode.className).toBe("sr-only");
    expect(hoistedLiveNode.textContent).toBe("");

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "unlocked" })}>
            <AgentPairView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(findStatusNodes(dom.container)).toEqual([hoistedLiveNode]);
    expect(hoistedLiveNode.textContent).toBe("Loading assistant connection request…");

    const visualLoadingBoxes = dom.container.findAll(
      (el) =>
        el.getAttribute("role") !== "status" &&
        el.childNodes.every((child) => child.nodeType === 3) &&
        el.textContent === "Loading assistant connection request…",
    );
    expect(visualLoadingBoxes.length).toBe(1);
    expect(visualLoadingBoxes[0]!.getAttribute("aria-hidden")).toBe("true");

    await act(async () => {
      pairingDeferred.resolve({
        pairing_id: "pair_1",
        user_code: "ABCD-1234",
        client_name: "Claude Desktop",
        client_type: "mcp",
        c_address: null,
        token_id: null,
        rejection_reason: null,
        requested_scopes: ["read:balances"],
        requested_per_tx_limit_stroops: "250000000",
        requested_daily_limit_stroops: "1000000000",
        requested_ttl_seconds: 86_400,
        status: "PENDING",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        expires_at: "2026-01-02T00:00:00Z",
      });
      await pairingDeferred.promise;
    });

    const resolvedStatusNodes = findStatusNodes(dom.container);
    expect(resolvedStatusNodes).toHaveLength(3);
    expect(resolvedStatusNodes[0]).toBe(hoistedLiveNode);
    expect(hoistedLiveNode.textContent).toBe("");
    expect(hoistedLiveNode.className).toBe("sr-only");
    // Approved and rejected StatusBanner nodes are mounted empty when PENDING
    expect(resolvedStatusNodes[1]!.className).toBe("sr-only");
    expect(resolvedStatusNodes[1]!.textContent).toBe("");
    expect(resolvedStatusNodes[2]!.className).toBe("sr-only");
    expect(resolvedStatusNodes[2]!.textContent).toBe("");
  });

  it("keeps ReviewErrorBox mounted as an sr-only assertive live region when empty and attaches testId only when populated", async () => {
    await act(async () => {
      root!.render(
        <ReviewErrorBox title="Transaction check failed" testId="review-err-box">
          {null}
        </ReviewErrorBox>,
      );
    });

    const alertNodes = findAlertNodes(dom.container);
    expect(alertNodes).toHaveLength(1);
    const alertNode = alertNodes[0]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.getAttribute("data-testid")).toBeNull();
    expect(alertNode.textContent).toBe("");
    expect(alertNode.childNodes).toHaveLength(0);

    await act(async () => {
      root!.render(
        <ReviewErrorBox title="Transaction check failed" testId="review-err-box">
          Simulation failed: insufficient balance
        </ReviewErrorBox>,
      );
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("review-err-box");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Transaction check failed");
    expect(alertNode.textContent).toContain("Simulation failed: insufficient balance");

    await act(async () => {
      root!.render(
        <ReviewErrorBox title="Transaction check failed" testId="review-err-box">
          {"   "}
        </ReviewErrorBox>,
      );
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(alertNode.getAttribute("data-testid")).toBeNull();
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(alertNode.childNodes).toHaveLength(0);
  });

  it("keeps ShellStatusBanners alert and status live regions mounted in WalletShell across async updates", async () => {
    const adapter = createTestAdapter();
    const renderShell = async (isFrozen: boolean, pendingCount: number) => {
      await act(async () => {
        root!.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider
              value={createTestWallet({
                accountInfo: makeAccountInfo({ is_frozen: isFrozen }),
                pendingCount,
              })}
            >
              <WalletShell>
                <div data-testid="shell-body">Wallet body</div>
              </WalletShell>
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
    };

    await renderShell(false, 0);

    const initialAlerts = findAlertNodes(dom.container);
    const initialStatuses = findStatusNodes(dom.container);
    expect(initialAlerts).toHaveLength(1);
    expect(initialStatuses).toHaveLength(1);
    const alertNode = initialAlerts[0]!;
    const statusNode = initialStatuses[0]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(statusNode.className).toBe("sr-only");
    expect(statusNode.textContent).toBe("");

    await renderShell(true, 2);

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(findStatusNodes(dom.container)).toEqual([statusNode]);
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Wallet paused.");
    expect(alertNode.textContent).toContain("Unpause wallet");
    expect(statusNode.className).toContain("border-caution/30");
    expect(statusNode.textContent).toContain("2 AI assistant requests waiting for your");
    expect(statusNode.textContent).toContain("Review");

    await renderShell(false, 0);

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(findStatusNodes(dom.container)).toEqual([statusNode]);
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(statusNode.className).toBe("sr-only");
    expect(statusNode.textContent).toBe("");
  });

  it("keeps ReviewErrorBox mounted in FullTxApprovalView before async simulation fails", async () => {
    const simDeferred =
      createDeferred<Awaited<ReturnType<PlatformStellarXdr["runRecordingSimulation"]>>>();
    const adapter = createTestAdapter({
      loadStellarXdr: async () => ({
        ...realStellarXdr,
        runRecordingSimulation: () => simDeferred.promise,
      }),
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createTestWallet({
              modalTarget: {
                mode: "user",
                contractId: NATIVE_XLM_SAC_TESTNET,
                method: "transfer",
                args: [],
                summary: "Send 1 XLM",
                balanceDeltaLabel: "-1 XLM",
                originLabel: "Turq Wallet",
                resolve: vi.fn(),
              },
            })}
          >
            <FullTxApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialAlerts = findAlertNodes(dom.container);
    expect(initialAlerts.length).toBe(2);
    const alertNode = initialAlerts[0]!;
    const riskAlertNode = initialAlerts[1]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(riskAlertNode.className).toBe("sr-only");
    expect(riskAlertNode.textContent).toBe("");

    await act(async () => {
      simDeferred.reject(new Error("RPC simulation host error"));
      await simDeferred.promise.catch(() => {});
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode, riskAlertNode]);
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Transaction check failed");
    expect(alertNode.textContent).toContain("RPC simulation host error");
  });

  it("keeps ReviewErrorBox mounted in DappApprovalReview before async XDR inspection fails while preserving warning box", async () => {
    const authDeferred = createDeferred<PlatformStellarXdr>();
    const authAdapter = createTestAdapter({ loadStellarXdr: () => authDeferred.promise });
    const wallet = createTestWallet();

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={authAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{ method: "turq:sign_auth_entry", preimageXdr: "not-valid-xdr" }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={false}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="approve-btn"
              originTestId="origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialAlerts = findAlertNodes(dom.container);
    expect(initialAlerts).toHaveLength(2);
    const alertNode = initialAlerts[0]!;
    const riskAlertNode = initialAlerts[1]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(riskAlertNode.className).toBe("sr-only");
    expect(riskAlertNode.textContent).toBe("");
    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "invalid-auth-preimage-alert",
      ),
    ).toHaveLength(0);
    // Warning box still renders while no error is active
    expect(dom.container.textContent).toContain("Verify the requested permission");

    await act(async () => {
      authDeferred.resolve(realStellarXdr);
      await authDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode, riskAlertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("invalid-auth-preimage-alert");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Invalid Authorization Preimage");
    expect(dom.container.textContent).not.toContain("Verify the requested permission");

    const txDeferred = createDeferred<PlatformStellarXdr>();
    const txAdapter = createTestAdapter({ loadStellarXdr: () => txDeferred.promise });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={txAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{ method: "turq:sign_transaction", unsignedXdr: "not-valid-tx-xdr" }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={false}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="approve-btn"
              originTestId="origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode, riskAlertNode]);
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.getAttribute("data-testid")).toBeNull();

    await act(async () => {
      txDeferred.resolve(realStellarXdr);
      await txDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode, riskAlertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("invalid-soroban-tx-alert");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Invalid Soroban Transaction");
  });

  it("keeps ReviewErrorBox mounted in ApproveDetailView before async auth XDR decoding fails", async () => {
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const adapter = createTestAdapter({
      searchParams: new URLSearchParams("id=apr_bad_xdr"),
      loadStellarXdr: () => xdrDeferred.promise,
      api: {
        getApprovalItem: vi.fn(async (): Promise<ApprovalItemResponse> => ({
          approval_id: "apr_bad_xdr",
          token_id: "tok_1",
          c_address: TEST_WALLET_C,
          kind: "transfer",
          asset_or_contract: NATIVE_XLM_SAC_TESTNET,
          method: "transfer",
          recipient: TEST_RELAYER_G,
          amount_stroops: "10000000",
          summary: "Send 1 XLM",
          args_json: {},
          risk_flags: [],
          status: "PENDING_APPROVAL",
          unsigned_xdr: "not-valid-tx-xdr",
          ml_dsa_pk_hex: "cd".repeat(32),
          network_passphrase: STELLAR_TESTNET_PASSPHRASE,
          tx_hash: null,
          error_message: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          expires_at: "2026-01-02T00:00:00Z",
        })),
      },
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "unlocked" })}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialAlerts = findAlertNodes(dom.container);
    expect(initialAlerts.length).toBe(3);
    const mismatchAlertNode = initialAlerts[0]!;
    const alertNode = initialAlerts[1]!;
    const riskAlertNode = initialAlerts[2]!;
    expect(mismatchAlertNode.className).toBe("sr-only");
    expect(mismatchAlertNode.textContent).toBe("");
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(riskAlertNode.className).toBe("sr-only");
    expect(riskAlertNode.textContent).toBe("");
    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "approval-auth-decode-error",
      ),
    ).toHaveLength(0);

    await act(async () => {
      xdrDeferred.resolve(realStellarXdr);
      await xdrDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([mismatchAlertNode, alertNode, riskAlertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("approval-auth-decode-error");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Unable to decode transaction authorizations");
    expect(alertNode.textContent).toContain(
      "Signing is disabled until the transaction can be decoded.",
    );
  });

  it("updates mounted approved, rejected, and expired live regions in place in AgentPairView", async () => {
    const baseSession: PairingSessionPublic = {
      pairing_id: "pair_2",
      user_code: "WXYZ-5678",
      client_name: "Claude Desktop",
      client_type: "mcp",
      c_address: null,
      token_id: null,
      rejection_reason: null,
      requested_scopes: ["read:balances"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      status: "PENDING",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      expires_at: "2026-01-02T00:00:00Z",
    };

    const rejectPairing = vi.fn(async () => ({
      ...baseSession,
      status: "REJECTED" as const,
    }));

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams("id=pair_2"),
      api: {
        getPairingSession: vi.fn(async () => baseSession),
        rejectPairing,
      },
    });
    const wallet = createTestWallet({ status: "unlocked" });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <AgentPairView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const statusNodes = findStatusNodes(dom.container);
    const alertNodes = findAlertNodes(dom.container);
    expect(statusNodes).toHaveLength(3);
    expect(alertNodes).toHaveLength(1);
    const approvedNode = statusNodes[1]!;
    const rejectedNode = statusNodes[2]!;
    const expiredNode = alertNodes[0]!;

    expect(approvedNode.className).toBe("sr-only");
    expect(approvedNode.getAttribute("data-testid")).toBeNull();
    expect(approvedNode.childNodes).toHaveLength(0);
    expect(rejectedNode.className).toBe("sr-only");
    expect(rejectedNode.getAttribute("data-testid")).toBeNull();
    expect(rejectedNode.childNodes).toHaveLength(0);
    expect(expiredNode.className).toBe("sr-only");
    expect(expiredNode.childNodes).toHaveLength(0);

    // Reject the pairing session and verify rejected StatusBanner updates in place
    const rejectBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "pair-reject-btn",
    )[0]!;
    expect(rejectBtn).toBeTruthy();

    await act(async () => {
      rejectBtn.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    expect(findStatusNodes(dom.container)[2]).toBe(rejectedNode);
    expect(rejectedNode.getAttribute("data-testid")).toBe("pair-rejected-banner");
    expect(rejectedNode.textContent).toContain("Connection declined. Nothing was authorized.");
    expect(approvedNode.className).toBe("sr-only");
  });

  it("keeps wallet mismatch ReviewErrorBox and SorobanTxAuthRiskBanners danger alert mounted in ApproveDetailView", async () => {
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const dangerousTxXdr = makeSorobanTxXdr({
      outerContractId: TEST_WALLET_C,
      outerMethod: "rotate_signer",
      authEntries: [
        makeSorobanAuthEntry({
          walletCAddress: TEST_WALLET_C,
          nonce: 1n,
          contractId: TEST_WALLET_C,
          functionName: "rotate_signer",
        }),
      ],
    });
    const otherWalletC = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

    const adapter = createTestAdapter({
      searchParams: new URLSearchParams("id=apr_risk"),
      loadStellarXdr: () => xdrDeferred.promise,
      api: {
        getApprovalItem: vi.fn(async (): Promise<ApprovalItemResponse> => ({
          approval_id: "apr_risk",
          token_id: "tok_1",
          c_address: TEST_WALLET_C,
          kind: "contract_call",
          asset_or_contract: TEST_WALLET_C,
          method: "rotate_signer",
          recipient: null,
          amount_stroops: "0",
          summary: "Rotate signer",
          args_json: {},
          risk_flags: [],
          status: "PENDING_APPROVAL",
          unsigned_xdr: dangerousTxXdr,
          ml_dsa_pk_hex: "cd".repeat(32),
          network_passphrase: STELLAR_TESTNET_PASSPHRASE,
          tx_hash: null,
          error_message: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          expires_at: "2026-01-02T00:00:00Z",
        })),
      },
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "unlocked" })}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialAlerts = findAlertNodes(dom.container);
    expect(initialAlerts.length).toBe(3);
    const mismatchNode = initialAlerts[0]!;
    const decodeErrorNode = initialAlerts[1]!;
    const riskDangerNode = initialAlerts[2]!;
    expect(mismatchNode.className).toBe("sr-only");
    expect(decodeErrorNode.className).toBe("sr-only");
    expect(riskDangerNode.className).toBe("sr-only");
    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "approval-auth-risk-banners",
      ),
    ).toHaveLength(0);

    // Resolve XDR inspection with high-risk danger warning
    await act(async () => {
      xdrDeferred.resolve(realStellarXdr);
      await xdrDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([mismatchNode, decodeErrorNode, riskDangerNode]);
    expect(riskDangerNode.className).not.toBe("sr-only");
    expect(riskDangerNode.textContent).toContain("Critical risk");
    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "approval-auth-risk-banners",
      ),
    ).toHaveLength(1);

    // Switch unlocked wallet to trigger mismatch in place on the same ReviewErrorBox node
    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createTestWallet({
              status: "unlocked",
              identity: {
                c_address: otherWalletC,
                public_key_sha256_hex: "aa".repeat(32),
                public_key_hex: "bb".repeat(32),
                deploy_salt_hex: "cc".repeat(32),
              },
            })}
          >
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(findAlertNodes(dom.container)[0]).toBe(mismatchNode);
    expect(mismatchNode.className).toContain("bg-danger-container");
    expect(mismatchNode.textContent).toContain("Wrong unlocked wallet");
  });

  it("updates mounted SorobanAuthRiskBanners danger alert in place in DappApprovalReview and toggles ReviewWarningBox", async () => {
    const authDeferred = createDeferred<PlatformStellarXdr>();
    const authAdapter = createTestAdapter({ loadStellarXdr: () => authDeferred.promise });
    const wallet = createTestWallet();
    const dangerousPreimage = makeSorobanAuthPreimageB64({
      contractId: TEST_WALLET_C,
      functionName: "rotate_signer",
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={authAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{ method: "turq:sign_auth_entry", preimageXdr: dangerousPreimage }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={false}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="approve-btn"
              originTestId="origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const initialAlerts = findAlertNodes(dom.container);
    expect(initialAlerts).toHaveLength(2);
    const inspectionErrorNode = initialAlerts[0]!;
    const riskDangerNode = initialAlerts[1]!;
    expect(riskDangerNode.className).toBe("sr-only");
    expect(riskDangerNode.textContent).toBe("");
    // ReviewWarningBox is visible before risk warnings arrive
    expect(dom.container.textContent).toContain("Verify the requested permission");

    await act(async () => {
      authDeferred.resolve(realStellarXdr);
      await authDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([inspectionErrorNode, riskDangerNode]);
    expect(riskDangerNode.className).not.toBe("sr-only");
    expect(riskDangerNode.textContent).toContain("Critical risk");
    // ReviewWarningBox hides once risk banners are active
    expect(dom.container.textContent).not.toContain("Verify the requested permission");
  });

  it("keeps alert live regions mounted in UnlockScreen, ExploreView, ReviewInlineGateCard, and OnboardingStudio", async () => {
    const adapter = createTestAdapter();
    const unlock = vi.fn(async () => {
      throw new Error("Incorrect password");
    });

    // 1. UnlockScreen
    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "locked", unlock })}>
            <UnlockScreen />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const unlockAlerts = findAlertNodes(dom.container);
    expect(unlockAlerts).toHaveLength(1);
    const unlockAlert = unlockAlerts[0]!;
    expect(unlockAlert.className).toBe("sr-only");
    expect(unlockAlert.textContent).toBe("");
    const unlockInput = dom.container.findAll((el) => el.id === "unlock-passphrase")[0]!;
    expect(unlockInput.getAttribute("aria-describedby")).toBeNull();

    const unlockForm = dom.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      unlockForm.dispatchEvent(new FakeEvent("submit"));
    });
    expect(findAlertNodes(dom.container)).toEqual([unlockAlert]);
    expect(unlockAlert.className).toContain("bg-danger-container");
    expect(unlockAlert.textContent).toContain("Enter your password to unlock your wallet.");
    expect(unlockInput.getAttribute("aria-describedby")).toBe(unlockAlert.id);

    // 2. ReviewInlineGateCard
    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "locked", unlock })}>
            <ReviewInlineGateCard status="locked" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const gateAlerts = findAlertNodes(dom.container);
    expect(gateAlerts).toHaveLength(1);
    const gateAlert = gateAlerts[0]!;
    expect(gateAlert.className).toBe("sr-only");
    expect(gateAlert.textContent).toBe("");
    const gateInput = dom.container.findAll((el) => el.id === "review-unlock-passphrase")[0]!;
    expect(gateInput.getAttribute("aria-describedby")).toBeNull();

    const gateForm = dom.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      gateForm.dispatchEvent(new FakeEvent("submit"));
    });
    expect(findAlertNodes(dom.container)).toEqual([gateAlert]);
    expect(gateAlert.className).toContain("text-danger");
    expect(gateAlert.textContent).toContain("Enter your password to unlock your wallet.");
    expect(gateInput.getAttribute("aria-describedby")).toBe(gateAlert.id);

    // 3. ExploreView (custom URL disclosure form)
    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet()}>
            <ExploreView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const exploreAlerts = findAlertNodes(dom.container);
    expect(exploreAlerts).toHaveLength(1);
    const exploreAlert = exploreAlerts[0]!;
    expect(exploreAlert.className).toBe("sr-only");
    expect(exploreAlert.textContent).toBe("");
    const customUrlInput = dom.container.findAll((el) => el.id === "custom-app-url-input")[0]!;
    expect(customUrlInput.getAttribute("aria-describedby") ?? "").not.toContain(exploreAlert.id);

    const customUrlDisclosure = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "custom-app-url-disclosure",
    )[0]!;
    const customUrlForm = customUrlDisclosure.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      customUrlForm.dispatchEvent(new FakeEvent("submit"));
    });
    expect(findAlertNodes(dom.container)).toEqual([exploreAlert]);
    expect(exploreAlert.className).toContain("text-danger");
    expect(exploreAlert.textContent.length).toBeGreaterThan(0);
    expect(customUrlInput.getAttribute("aria-describedby")).toContain(exploreAlert.id);

    // 4. OnboardingStudio (password step + import step)
    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createTestWallet({ status: "no_vault", identity: null })}>
            <OnboardingStudio />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const createBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    )[0]!;
    await act(async () => {
      createBtn.dispatchEvent(new FakeEvent("click"));
    });

    const onboardAlerts = findAlertNodes(dom.container);
    expect(onboardAlerts).toHaveLength(1);
    const onboardAlert = onboardAlerts[0]!;
    expect(onboardAlert.className).toBe("sr-only");
    expect(onboardAlert.textContent).toBe("");

    const onboardForm = dom.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      onboardForm.dispatchEvent(new FakeEvent("submit"));
    });
    expect(findAlertNodes(dom.container)).toEqual([onboardAlert]);
    expect(onboardAlert.className).toContain("bg-danger-container");
    expect(onboardAlert.textContent.length).toBeGreaterThan(0);
  });

  it("keeps zero-balance StatusBanner mounted in SendSignView without rendering send-faucet-btn while inactive", async () => {
    const adapter = createTestAdapter({
      searchParams: new URLSearchParams(`asset=${NATIVE_XLM_SAC_TESTNET}`),
    });

    const renderWithBalance = async (amountStroops: string) => {
      await act(async () => {
        root!.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider
              value={createTestWallet({
                accountInfo: makeAccountInfo({
                  balances: [
                    {
                      asset: "XLM",
                      sac_address: NATIVE_XLM_SAC_TESTNET,
                      amount_stroops: amountStroops,
                      display: amountStroops === "0" ? "0.0000000" : "100.0000000",
                    },
                  ],
                }),
              })}
            >
              <SendSignView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
    };

    await renderWithBalance("1000000000");

    const statusNodes = findStatusNodes(dom.container);
    expect(statusNodes).toHaveLength(1);
    const zeroBalanceNode = statusNodes[0]!;
    expect(zeroBalanceNode.className).toBe("sr-only");
    expect(zeroBalanceNode.getAttribute("data-testid")).toBeNull();
    expect(zeroBalanceNode.textContent).toBe("");
    expect(zeroBalanceNode.childNodes).toHaveLength(0);
    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "send-faucet-btn"),
    ).toHaveLength(0);

    await renderWithBalance("0");

    expect(findStatusNodes(dom.container)).toEqual([zeroBalanceNode]);
    expect(zeroBalanceNode.getAttribute("data-testid")).toBe("send-zero-balance-guard");
    expect(zeroBalanceNode.className).toContain("border-caution/35");
    expect(zeroBalanceNode.textContent).toContain("Your XLM balance is 0");
    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "send-faucet-btn"),
    ).toHaveLength(1);
  });

  it("recovers focus via restoreFocusTo (ref, resolver, and main h1 fallback) when an inline button unmounts, without stealing active focus", async () => {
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

    function Harness({
      showMessage,
      inputDisabled = false,
      useResolver = false,
    }: {
      showMessage: boolean;
      inputDisabled?: boolean;
      useResolver?: boolean;
    }) {
      const inputRef = React.useRef<HTMLInputElement>(null);
      const altBtnRef = React.useRef<HTMLButtonElement>(null);

      return (
        <main>
          <h1 data-testid="fallback-heading">Workspace</h1>
          <StatusMessage
            data-testid="recoverable-banner"
            restoreFocusTo={useResolver ? () => altBtnRef.current : inputRef}
          >
            {showMessage ? (
              <button type="button" data-testid="banner-dismiss">
                Dismiss
              </button>
            ) : null}
          </StatusMessage>
          <input ref={inputRef} data-testid="target-input" disabled={inputDisabled} />
          <button ref={altBtnRef} type="button" data-testid="alt-target-btn">
            Alt target
          </button>
          <button type="button" data-testid="unrelated-btn">
            Unrelated
          </button>
        </main>
      );
    }

    // 1. Ref target receives focus when focused inline button unmounts.
    await act(async () => {
      root!.render(<Harness showMessage />);
    });
    const dismissBtn1 = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "banner-dismiss",
    )[0]!;
    const targetInput = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "target-input",
    )[0]!;
    dismissBtn1.focus();
    expect(dom.doc.activeElement).toBe(dismissBtn1);

    await act(async () => {
      root!.render(<Harness showMessage={false} />);
    });
    expect(dom.doc.activeElement).toBe(targetInput);

    // 2. Resolver target receives focus when focused inline button unmounts.
    await act(async () => {
      root!.render(<Harness showMessage useResolver />);
    });
    const dismissBtn2 = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "banner-dismiss",
    )[0]!;
    const altBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "alt-target-btn",
    )[0]!;
    dismissBtn2.focus();

    await act(async () => {
      root!.render(<Harness showMessage={false} useResolver />);
    });
    expect(dom.doc.activeElement).toBe(altBtn);

    // 3. Disabled ref target falls back to main h1 (tabindex="-1").
    await act(async () => {
      root!.render(<Harness showMessage inputDisabled />);
    });
    const dismissBtn3 = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "banner-dismiss",
    )[0]!;
    const heading = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "fallback-heading",
    )[0]!;
    dismissBtn3.focus();

    await act(async () => {
      root!.render(<Harness showMessage={false} inputDisabled />);
    });
    expect(dom.doc.activeElement).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");

    // 4. Clearing banner while focus is on an unrelated control leaves focus untouched.
    await act(async () => {
      root!.render(<Harness showMessage />);
    });
    const unrelatedBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "unrelated-btn",
    )[0]!;
    unrelatedBtn.focus();

    await act(async () => {
      root!.render(<Harness showMessage={false} />);
    });
    expect(dom.doc.activeElement).toBe(unrelatedBtn);
  });
});
