import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, Address, hash, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
} from "@turq/wallet-core/stroops-format";
import {
  AgentPairView,
  ApproveDetailView,
  DappApprovalReview,
  FullTxApprovalView,
  PlatformAdapterProvider,
  ReviewErrorBox,
  ReviewInlineGateCard,
  StatusMessage,
  WalletShell,
  type ApprovalItemResponse,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformStellarXdr,
} from "../../index";
import { StatusMessage as PrimitiveStatusMessage } from "../../primitives";
import { setupFakeDom, type FakeElement } from "../../testing/dom-shim";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePreimageB64(): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)),
      nonce: 42n,
      signatureExpirationLedger: 7_000_000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    }),
  );
  return preimage.toXDR("base64");
}

function makeTxXdrB64(): string {
  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        auth: [],
      }),
    ),
  });
  return new TransactionBuilder(new Account(RELAYER_G, "0"), {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build()
    .toXDR();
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
      c_address: WALLET_C,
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
              request={{ method: "turq:sign_transaction", unsignedXdr: makeTxXdrB64() }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={WALLET_C}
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
              request={{ method: "turq:sign_auth_entry", preimageXdr: makePreimageB64() }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={WALLET_C}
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
        c_address: WALLET_C,
        kind: "transfer",
        asset_or_contract: NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        recipient: RELAYER_G,
        amount_stroops: "10000000",
        summary: "Send 1 XLM",
        args_json: {},
        risk_flags: [],
        status: "PENDING_APPROVAL",
        unsigned_xdr: makeTxXdrB64(),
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

    expect(findStatusNodes(dom.container)).toEqual([hoistedLiveNode]);
    expect(hoistedLiveNode.textContent).toBe("");
    expect(hoistedLiveNode.className).toBe("sr-only");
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
    expect(initialAlerts).toHaveLength(1);
    const alertNode = initialAlerts[0]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");

    await act(async () => {
      simDeferred.reject(new Error("RPC simulation host error"));
      await simDeferred.promise.catch(() => {});
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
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
              walletCAddress={WALLET_C}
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
    expect(initialAlerts).toHaveLength(1);
    const alertNode = initialAlerts[0]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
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

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("invalid-auth-preimage-alert");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Invalid Authorization Preimage");

    const txDeferred = createDeferred<PlatformStellarXdr>();
    const txAdapter = createTestAdapter({ loadStellarXdr: () => txDeferred.promise });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={txAdapter}>
          <WalletTestProvider value={wallet}>
            <DappApprovalReview
              request={{ method: "turq:sign_transaction", unsignedXdr: "not-valid-tx-xdr" }}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={WALLET_C}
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

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.getAttribute("data-testid")).toBeNull();

    await act(async () => {
      txDeferred.resolve(realStellarXdr);
      await txDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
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
          c_address: WALLET_C,
          kind: "transfer",
          asset_or_contract: NATIVE_XLM_SAC_TESTNET,
          method: "transfer",
          recipient: RELAYER_G,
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
    expect(initialAlerts).toHaveLength(1);
    const alertNode = initialAlerts[0]!;
    expect(alertNode.className).toBe("sr-only");
    expect(alertNode.textContent).toBe("");
    expect(
      dom.container.findAll(
        (el) => el.getAttribute("data-testid") === "approval-auth-decode-error",
      ),
    ).toHaveLength(0);

    await act(async () => {
      xdrDeferred.resolve(realStellarXdr);
      await xdrDeferred.promise;
    });

    expect(findAlertNodes(dom.container)).toEqual([alertNode]);
    expect(alertNode.getAttribute("data-testid")).toBe("approval-auth-decode-error");
    expect(alertNode.className).toContain("bg-danger-container");
    expect(alertNode.textContent).toContain("Unable to decode transaction authorizations");
    expect(alertNode.textContent).toContain(
      "Signing is disabled until the transaction can be decoded.",
    );
  });
});
