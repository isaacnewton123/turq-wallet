import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  ApproveDetailView,
  ExploreView,
  FullTxApprovalView,
  PlatformAdapterProvider,
  SendSignView,
  StatusMessage,
  type ApprovalItemResponse,
  type PlatformAdapter,
} from "@turq/wallet-ui";
import { createFakeDomMount, type FakeDomMountEnv } from "@turq/wallet-ui/testing/mount-harness";
import { createMockPlatformAdapter as createBaseMockPlatformAdapter } from "@turq/wallet-ui/testing/platform-adapter";
import {
  WalletTestProvider,
  type WalletTestSlices,
} from "@turq/wallet-ui/testing/wallet-test-provider";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import { ActiveRouteView } from "@/components/wallet-app";
import { ExtensionRouterProvider, useExtensionRouter } from "@/context/router-context";
import type { PendingDappApproval } from "@/lib/extension-types";

const mockGetPendingDappRequest = vi.fn<(reqId: string) => Promise<PendingDappApproval | null>>();
const mockSignOffchainMessage = vi.fn();
let suspendAuditView: Promise<void> | null = null;

vi.mock("@/lib/crypto/worker-client", () => ({
  cryptoWorker: {
    signOffchainMessage: (...args: unknown[]) => mockSignOffchainMessage(...args),
    signSorobanAuth: vi.fn(),
  },
}));

vi.mock("@/lib/extension-bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/extension-bridge")>();
  return {
    ...actual,
    getPendingDappRequest: (reqId: string) => mockGetPendingDappRequest(reqId),
    resolvePendingDappRequest: vi.fn(),
  };
});

vi.mock("@turq/wallet-ui/views/portfolio-view", () => ({
  PortfolioView: () => <div data-testid="mock-portfolio-view">Portfolio</div>,
}));

vi.mock("@turq/wallet-ui/views/audit-view", () => ({
  AuditView: () => {
    if (suspendAuditView) {
      throw suspendAuditView;
    }
    return <div data-testid="mock-audit-view">Audit Ready</div>;
  },
}));

const TEST_C_ADDRESS = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

function createMockPlatformAdapter(overrides?: {
  searchParams?: URLSearchParams;
  listDapps?: () => Promise<
    Array<{ id: string; name: string; tagline: string; explorer_url: string; app_url?: string }>
  >;
  getApprovalItem?: () => Promise<ApprovalItemResponse>;
  loadStellarXdr?: () => Promise<{
    runRecordingSimulation?: () => Promise<{
      assembledXdrB64: string;
      latestLedger: number;
      expirationLedger: number;
      minResourceFeeStroops: string;
      returnValue: unknown;
    }>;
    inspectSorobanTransactionAuthXdr?: () => { ok: false; error: string };
  }>;
  runRecordingSimulation?: () => Promise<{
    assembledXdrB64: string;
    latestLedger: number;
    expirationLedger: number;
    minResourceFeeStroops: string;
    returnValue: unknown;
  }>;
}): PlatformAdapter {
  return createBaseMockPlatformAdapter({
    navigation: {
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      push: vi.fn(),
      replace: vi.fn(),
      approvalHref: (id: string) => `/approve?id=${id}`,
      pairingHref: (id: string) => `/agent/pair?id=${id}`,
    },
    surface: { surface: "tab", isCompact: false },
    services: {
      runtime: {
        getWebAppUrl: () => "http://127.0.0.1:3000",
      },
      api: {
        listDapps: (overrides?.listDapps ??
          (() => new Promise(() => {}))) as PlatformAdapter["services"]["api"]["listDapps"],
        getApprovalItem: overrides?.getApprovalItem ?? (() => new Promise(() => {})),
      },
      cryptoWorker: {
        signAdminProof: vi.fn(),
      },
      loadStellarXdr: (overrides?.loadStellarXdr ??
        (async () => ({
          runRecordingSimulation:
            overrides?.runRecordingSimulation ?? (() => new Promise(() => {})),
        }))) as unknown as PlatformAdapter["services"]["loadStellarXdr"],
    },
  });
}

function createMockWallet(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    surface: "tab",
    isCompact: false,
    identity: {
      c_address: TEST_C_ADDRESS,
      public_key_sha256_hex: "ab".repeat(32),
      public_key_hex: "cd".repeat(1952),
    },
    accountInfo: {
      is_frozen: false,
      max_per_tx_stroops: null,
      balances: [
        {
          asset: "native",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "100000000",
        },
      ],
    },
    approvals: [],
    activity: [],
    relayerGAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    pulseContractId: null,
    modalTarget: null,
    closeApprovalModal: vi.fn(),
    completeUserApproval: vi.fn(),
    requestTxApproval: vi.fn(),
    announceNotice: vi.fn(),
    ...overrides,
  } as unknown as WalletTestSlices;
}

describe("StatusMessage", () => {
  let env: FakeDomMountEnv<Root>;

  beforeEach(() => {
    env = createFakeDomMount(
      { createRoot, act },
      {
        windowOverrides: {
          location: { search: "", hash: "" },
          history: { pushState: vi.fn(), replaceState: vi.fn() },
        },
      },
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    await env.cleanup();
  });

  it("keeps the outer role=status live region persistently mounted across empty and populated states", async () => {
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          {null}
        </StatusMessage>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "live-status",
    );
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          Loading apps…
        </StatusMessage>,
      );
    });

    const updatedNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "live-status",
    );
    expect(updatedNodes).toHaveLength(1);
    expect(updatedNodes[0]).toBe(liveNode);
    expect(liveNode.className).toBe("rounded-2xl bg-well p-4 text-xs text-muted");
    expect(liveNode.textContent).toBe("Loading apps…");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          {"   "}
        </StatusMessage>,
      );
    });

    expect(env.container.findAll((el) => el.getAttribute("data-testid") === "live-status")[0]).toBe(
      liveNode,
    );
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");
  });

  it("debounces rapid updates, clears immediately when empty, and cleans up timers on unmount", async () => {
    vi.useFakeTimers();

    await act(async () => {
      env.root.render(
        <StatusMessage data-testid="debounced-status" debounceMs={300} className="p-4 text-xs">
          {null}
        </StatusMessage>,
      );
    });

    const liveNode = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "debounced-status",
    )[0]!;
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="z"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;z&rdquo;.
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="zx"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;zx&rdquo;.
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(liveNode.textContent).toBe("");

    // Re-rendering with fresh JSX but the same messageKey must not reset the timer.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="zx"
          className="p-4 text-xs"
        >
          <>
            No tokens matched &ldquo;zx&rdquo;. <code className="font-mono">C…</code>
          </>
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(liveNode.className).toBe("p-4 text-xs");
    expect(liveNode.textContent).toBe("No tokens matched “zx”. C…");

    // Clearing to empty applies immediately without waiting for debounceMs.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey={null}
          className="p-4 text-xs"
        >
          {null}
        </StatusMessage>,
      );
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    // A new non-empty value after clearing must not flash the stale previous message.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="abc"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;abc&rdquo;.
        </StatusMessage>,
      );
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    // Unmounting while a timer is pending must clear the timer cleanly.
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      env.root.unmount();
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("announces simulation loading in FullTxApprovalView and clears cleanly when simulation finishes", async () => {
    let resolveSim!: (value: {
      assembledXdrB64: string;
      latestLedger: number;
      expirationLedger: number;
      minResourceFeeStroops: string;
      returnValue: unknown;
    }) => void;

    const adapter = createMockPlatformAdapter({
      runRecordingSimulation: () =>
        new Promise((resolve) => {
          resolveSim = resolve;
        }),
    });

    const wallet = createMockWallet({
      modalTarget: {
        mode: "user",
        originLabel: "Turq Wallet",
        summary: "Send 10 XLM",
        balanceDeltaLabel: "-10 XLM",
        contractId: stroops.NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        args: [],
        resolve: vi.fn(),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <FullTxApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(statusNodes.length).toBe(3);
    const liveNode = statusNodes[0]!;
    const rejectedStatusNode = statusNodes[1]!;
    const autoCloseStatusNode = statusNodes[2]!;
    expect(liveNode.textContent).toBe("Checking transaction details on Stellar Testnet…");
    expect(liveNode.className).toBe("text-center text-xs text-muted");
    expect(rejectedStatusNode.className).toBe("sr-only");
    expect(rejectedStatusNode.textContent).toBe("");
    expect(autoCloseStatusNode.getAttribute("data-testid")).toBe("approval-autoclose-banner");
    expect(autoCloseStatusNode.className).toBe("sr-only");
    expect(autoCloseStatusNode.textContent).toBe("");

    await act(async () => {
      resolveSim({
        assembledXdrB64: "AAAA",
        latestLedger: 100,
        expirationLedger: 200,
        minResourceFeeStroops: "10000",
        returnValue: null,
      });
    });

    const afterNodes = env.container.findAll((el) => el.getAttribute("role") === "status");
    expect(afterNodes).toEqual([liveNode, rejectedStatusNode, autoCloseStatusNode]);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("announces loading and empty states in ExploreView while preserving divide-y list layout", async () => {
    let resolveDapps!: (
      entries: Array<{ id: string; name: string; tagline: string; explorer_url: string }>,
    ) => void;

    const adapter = createMockPlatformAdapter({
      listDapps: () =>
        new Promise((resolve) => {
          resolveDapps = resolve;
        }),
    });
    const wallet = createMockWallet();

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ExploreView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const liveNode = env.container.findAll((el) => el.getAttribute("role") === "status")[0]!;
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.textContent).toBe("Loading apps…");
    expect(liveNode.className).toBe("py-4 text-xs text-muted @sm/wallet:py-5");

    await act(async () => {
      resolveDapps([
        {
          id: "soroswap",
          name: "Soroswap",
          tagline: "DEX on Stellar",
          explorer_url: "https://stellar.expert/explorer/testnet",
        },
      ]);
    });

    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
    const divideContainers = env.container.findAll((el) =>
      el.className.includes("divide-y divide-hairline"),
    );
    expect(divideContainers).toHaveLength(1);
    expect(divideContainers[0]!.findAll((el) => el.getAttribute("role") === "status")).toHaveLength(
      0,
    );

    vi.useFakeTimers();
    const searchInput = env.container.findAll(
      (el) => el.getAttribute("id") === "dapp-search-input",
    )[0]!;
    const reactPropsKey = Object.keys(searchInput).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      searchInput as unknown as Record<
        string,
        { onChange: (e: { target: { value: string } }) => void }
      >
    )[reactPropsKey!]!.onChange;

    await act(async () => {
      onChange({ target: { value: "no-such-dapp" } });
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(env.container.findAll((el) => el.getAttribute("role") === "status")[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("No apps matched your search.");
    expect(liveNode.className).toBe("py-4 text-center text-xs text-muted @sm/wallet:py-5");
  });

  it("keeps the StatusMessage live region persistently mounted in SendSignView and debounces empty search announcements", async () => {
    vi.useFakeTimers();
    const adapter = createMockPlatformAdapter();
    const wallet = createMockWallet();

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain('data-testid="send-step-select"');
    expect(html).toContain('data-testid="send-token-search"');
    expect(html).toContain('data-testid="select-token-custom"');
    expect(html).toMatch(
      /<div[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*class="sr-only"><\/div>/,
    );

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <SendSignView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const liveNode = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    )[0]!;
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    const searchInput = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "send-token-search",
    )[0]!;
    const reactPropsKey = Object.keys(searchInput).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      searchInput as unknown as Record<
        string,
        { onChange: (e: { target: { value: string } }) => void }
      >
    )[reactPropsKey!]!.onChange;

    await act(async () => {
      onChange({ target: { value: "z" } });
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      onChange({ target: { value: "zzz" } });
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(liveNode.className).toBe(
      "rounded-2xl bg-well p-4 text-center text-xs text-muted @sm/wallet:p-5",
    );
    expect(liveNode.textContent).toContain("No tokens matched “zzz”.");

    await act(async () => {
      onChange({ target: { value: "xlm" } });
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");
  });

  it("keeps the StatusMessage live region persistently mounted across inspectingAuth transitions in ApproveDetailView", async () => {
    let resolveLoadXdr!: (value: {
      inspectSorobanTransactionAuthXdr: () => { ok: false; error: string };
    }) => void;

    const approvalItem: ApprovalItemResponse = {
      approval_id: "apr_1",
      token_id: "tok_1",
      c_address: TEST_C_ADDRESS,
      kind: "transfer",
      asset_or_contract: stroops.NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      recipient: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      amount_stroops: "10000000",
      summary: "Send 1 XLM",
      args_json: {},
      risk_flags: [],
      status: "PENDING_APPROVAL",
      unsigned_xdr: "AAAA",
      ml_dsa_pk_hex: "cd".repeat(1952),
      network_passphrase: stroops.STELLAR_TESTNET_PASSPHRASE,
      tx_hash: null,
      error_message: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      expires_at: "2026-01-02T00:00:00Z",
    };

    const adapter = createMockPlatformAdapter({
      searchParams: new URLSearchParams("id=apr_1"),
      getApprovalItem: () => Promise.resolve(approvalItem),
      loadStellarXdr: () =>
        new Promise((resolve) => {
          resolveLoadXdr = resolve;
        }),
    });
    const wallet = createMockWallet({ status: "unlocked" });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ApproveDetailView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const loadingNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-auth-loading",
    );
    expect(loadingNodes).toHaveLength(1);
    const liveNode = loadingNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.textContent).toBe("Checking transaction details…");
    expect(liveNode.className).toBe(
      "rounded-2xl border border-hairline bg-well p-3.5 text-center text-xs text-muted",
    );

    await act(async () => {
      resolveLoadXdr({
        inspectSorobanTransactionAuthXdr: () => ({
          ok: false,
          error: "Invalid XDR payload.",
        }),
      });
    });

    const afterNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-auth-loading",
    );
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("keeps the StatusMessage live region persistently mounted across effectiveLoading transitions in ConfirmDappView", async () => {
    await env.cleanup();
    env = createFakeDomMount(
      { createRoot, act },
      { windowOverrides: { location: { search: "?reqId=req-1" } } },
    );

    let resolvePendingRequest!: (value: PendingDappApproval | null) => void;
    mockGetPendingDappRequest.mockReset();
    mockGetPendingDappRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePendingRequest = resolve;
        }),
    );

    const adapter = createMockPlatformAdapter();
    const wallet = createMockWallet({ status: "unlocked" });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ConfirmDappView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.textContent).toBe("Preparing approval details…");

    await act(async () => {
      resolvePendingRequest({
        reqId: "req-1",
        origin: "https://pulse.turqwallet.xyz",
        method: "turq:sign_message",
        params: {
          appName: "TurqPulse",
          message: "Authenticate session",
        },
        createdAt: "2026-01-01T00:00:00Z",
        expiresAt: Date.now() + 60_000,
      });
    });

    const afterNodes = env.container.findAll((el) => el.getAttribute("role") === "status");
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
    for (const node of afterNodes.slice(1)) {
      expect(node.className).toBe("sr-only");
      expect(node.textContent).toBe("");
    }
    expect(
      env.container.findAll((el) => el.getAttribute("data-testid") === "dapp-confirm-approve-btn"),
    ).toHaveLength(1);
  });

  it("announces ConfirmDappView load errors assertively via useLiveAnnouncer and renders ReviewErrorBox with live={false}", async () => {
    const adapter = createMockPlatformAdapter();

    // Case 1: Missing reqId
    const announceMissing = vi.fn();
    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createMockWallet({ status: "unlocked", announceLive: announceMissing })}
          >
            <ConfirmDappView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(announceMissing).toHaveBeenCalledTimes(1);
    expect(announceMissing).toHaveBeenCalledWith(
      "assertive",
      "Missing approval request identifier.",
    );
    expect(env.container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(0);
    expect(
      env.container.findAll((el) => el.getAttribute("aria-live") === "assertive"),
    ).toHaveLength(0);
    expect(env.container.textContent).toContain("Missing approval request identifier.");

    // Case 2: getPendingDappRequest returns null (expired/already handled)
    await env.cleanup();
    env = createFakeDomMount(
      { createRoot, act },
      { windowOverrides: { location: { search: "?reqId=req-expired" } } },
    );
    mockGetPendingDappRequest.mockReset();
    mockGetPendingDappRequest.mockResolvedValueOnce(null);
    const announceExpired = vi.fn();

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createMockWallet({ status: "unlocked", announceLive: announceExpired })}
          >
            <ConfirmDappView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
    });

    expect(announceExpired).toHaveBeenCalledTimes(1);
    expect(announceExpired).toHaveBeenCalledWith(
      "assertive",
      "This approval request has expired or was already handled.",
    );
    expect(env.container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(0);
    expect(env.container.textContent).toContain(
      "This approval request has expired or was already handled.",
    );

    // Case 3: getPendingDappRequest rejects
    await env.cleanup();
    env = createFakeDomMount(
      { createRoot, act },
      { windowOverrides: { location: { search: "?reqId=req-fail" } } },
    );
    mockGetPendingDappRequest.mockReset();
    mockGetPendingDappRequest.mockRejectedValueOnce(new Error("Background worker unavailable"));
    const announceRejected = vi.fn();

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createMockWallet({ status: "unlocked", announceLive: announceRejected })}
          >
            <ConfirmDappView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
    });

    expect(announceRejected).toHaveBeenCalledTimes(1);
    expect(announceRejected).toHaveBeenCalledWith("assertive", "Background worker unavailable");
    expect(env.container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(0);
    expect(env.container.textContent).toContain("Background worker unavailable");
  });

  it("announces approval politely via ApprovalReviewShell when ConfirmDappView approves a request", async () => {
    vi.useFakeTimers();
    const announceLive = vi.fn();
    const adapter = createMockPlatformAdapter();
    const initialRequest: PendingDappApproval = {
      reqId: "req-approve-1",
      origin: "https://pulse.turqwallet.xyz",
      method: "turq:connect",
      params: {
        appName: "TurqPulse",
      },
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: Date.now() + 60_000,
    };

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createMockWallet({ status: "unlocked", announceLive })}>
            <ConfirmDappView initialRequest={initialRequest} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const approveBtn = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "dapp-confirm-approve-btn",
    )[0]!;
    expect(approveBtn).toBeTruthy();
    const reactPropsKey = Object.keys(approveBtn).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onClick = (approveBtn as unknown as Record<string, { onClick: () => void }>)[
      reactPropsKey!
    ]!.onClick;

    await act(async () => {
      onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(announceLive).toHaveBeenCalledTimes(1);
    expect(announceLive).toHaveBeenCalledWith("polite", "Wallet connected.");
    const approvedCard = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-terminal-approved",
    );
    expect(approvedCard).toHaveLength(1);
    expect(approvedCard[0]!.textContent).toContain("Wallet connected.");
    expect(env.container.textContent).toContain("Wallet connected");
    expect(env.container.textContent).not.toContain("Approved and signed");
  });

  it("keeps signing confirmation copy when ConfirmDappView approves a signing request", async () => {
    vi.useFakeTimers();
    mockSignOffchainMessage.mockReset();
    mockSignOffchainMessage.mockResolvedValue({
      signatureHex: "ab".repeat(32),
      publicKeyHex: "cd".repeat(32),
      messageHashHex: "ef".repeat(32),
    });
    const announceLive = vi.fn();
    const adapter = createMockPlatformAdapter();
    const initialRequest: PendingDappApproval = {
      reqId: "req-sign-1",
      origin: "https://pulse.turqwallet.xyz",
      method: "turq:sign_message",
      params: {
        appName: "TurqPulse",
        message: "Sign in to TurqPulse",
      },
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: Date.now() + 60_000,
    };

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createMockWallet({ status: "unlocked", announceLive })}>
            <ConfirmDappView initialRequest={initialRequest} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const approveBtn = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "dapp-confirm-approve-btn",
    )[0]!;
    expect(approveBtn).toBeTruthy();
    const reactPropsKey = Object.keys(approveBtn).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onClick = (approveBtn as unknown as Record<string, { onClick: () => void }>)[
      reactPropsKey!
    ]!.onClick;

    await act(async () => {
      onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSignOffchainMessage).toHaveBeenCalledTimes(1);
    expect(announceLive).toHaveBeenCalledTimes(1);
    expect(announceLive).toHaveBeenCalledWith("polite", "Approved and signed.");
    const approvedCard = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-terminal-approved",
    );
    expect(approvedCard).toHaveLength(1);
    expect(approvedCard[0]!.textContent).toContain("Approved and signed.");
  });

  it("hoists a persistent sr-only StatusMessage above Suspense in ActiveRouteView without duplicating visual fallback text", async () => {
    let pushRoute!: (href: string) => void;
    function RouterBridge() {
      const { push } = useExtensionRouter();
      pushRoute = push;
      return null;
    }

    let resolveAudit!: () => void;
    suspendAuditView = new Promise<void>((resolve) => {
      resolveAudit = resolve;
    });

    await act(async () => {
      env.root.render(
        <ExtensionRouterProvider>
          <RouterBridge />
          <ActiveRouteView />
        </ExtensionRouterProvider>,
      );
    });

    const initialStatusNodes = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(initialStatusNodes).toHaveLength(1);
    const hoistedNode = initialStatusNodes[0]!;
    expect(hoistedNode.className).toBe("sr-only");
    expect(hoistedNode.textContent).toBe("");

    // Navigate to lazy /audit route while it suspends
    await act(async () => {
      pushRoute("/audit");
      await Promise.resolve();
    });

    const loadingStatusNodes = env.container.findAll((el) => el.getAttribute("role") === "status");
    expect(loadingStatusNodes).toEqual([hoistedNode]);
    expect(hoistedNode.className).toBe("sr-only");
    expect(hoistedNode.textContent).toBe("Loading…");

    const visualFallbacks = env.container.findAll(
      (el) => el.getAttribute("role") !== "status" && el.textContent === "Loading…",
    );
    expect(visualFallbacks).toHaveLength(1);
    expect(visualFallbacks[0]!.getAttribute("aria-hidden")).toBe("true");

    // Resolve suspended lazy route
    await act(async () => {
      suspendAuditView = null;
      resolveAudit();
      await Promise.resolve();
    });

    expect(env.container.findAll((el) => el.getAttribute("role") === "status")).toEqual([
      hoistedNode,
    ]);
    expect(hoistedNode.className).toBe("sr-only");
    expect(hoistedNode.textContent).toBe("");
    expect(
      env.container.findAll((el) => el.getAttribute("data-testid") === "mock-audit-view"),
    ).toHaveLength(1);
  });
});
