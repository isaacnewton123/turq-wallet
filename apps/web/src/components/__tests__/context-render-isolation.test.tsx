import React, { act, memo, Profiler, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountInfoResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  HealthResponse,
  PublicWalletIdentity,
  ToastMessage,
  VaultStatusSnapshot,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  PlatformAdapterProvider,
  WalletProvider,
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  useWalletActions,
  useWalletData,
  type PlatformAdapter,
  type PlatformLinkProps,
  type PlatformServicesContextValue,
  type WalletActionsContextValue,
} from "@turq/wallet-ui";
import { setupFakeDom as installFakeDom } from "@turq/wallet-ui/testing/dom-shim";
import {
  createSseRefreshScheduler,
  createWalletDataRefresher,
} from "@turq/wallet-core/wallet-refresh";
import { TurqConnectView } from "@/components/views/turq-connect-view";

let mockPathname = "/";
let mockSearchParams = new URLSearchParams();
let mockParams: Record<string, string> = {};
const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
};

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useParams: () => mockParams,
  useRouter: () => mockRouter,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) =>
    React.createElement("img", { alt, ...props }),
}));

vi.mock("@/lib/crypto/worker-client", () => ({
  cryptoWorker: {
    onAutoLock: () => () => {},
    getStatus: async () => ({
      status: "no_vault",
      identity: null,
      autoLockMinutes: 15,
      wasmVersion: "0.1.0",
    }),
  },
}));

vi.mock("@/lib/api-client", () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
  formatActionableError: (err: unknown) => String(err),
  turqApi: {
    getHealth: async () => ({
      status: "ok",
      network: "testnet",
      rpc_healthy: true,
      protocol_version: 22,
      latest_ledger: 100,
      relayer_address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      relayer_balance_stroops: "1000000000",
      factory_contract_id: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY",
      pulse_contract_id: null,
    }),
  },
}));

import { WebPlatformProvider } from "@/components/web-platform-provider";

interface TestDomEnv {
  root: Root;
  cleanup: () => Promise<void>;
}

function setupFakeDom(): TestDomEnv {
  const dom = installFakeDom({
    windowOverrides: {
      location: { origin: "http://localhost:3000" },
    },
  });
  const root = createRoot(dom.container as unknown as Element);

  return {
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
}

const TEST_C_ADDR = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TEST_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY";
const TEST_PK_HEX = "aa".repeat(64);

function makeIdentity(cAddress = TEST_C_ADDR): PublicWalletIdentity {
  return {
    c_address: cAddress,
    public_key_hex: TEST_PK_HEX,
    public_key_sha256_hex: "bb".repeat(32),
    deploy_salt_hex: "cc".repeat(32),
    factory_contract_id: TEST_FACTORY,
  };
}

function makeAccountInfo(overrides: Partial<AccountInfoResponse> = {}): AccountInfoResponse {
  return {
    c_address: TEST_C_ADDR,
    network: "testnet",
    deployed: true,
    is_frozen: false,
    ml_dsa_public_key_hex: TEST_PK_HEX,
    max_per_tx_stroops: null,
    balances: [],
    ...overrides,
  };
}

function makeApproval(id: string): ApprovalRecord {
  return {
    approval_id: id,
    c_address: TEST_C_ADDR,
    token_id: "tok_1",
    kind: "transfer",
    status: "PENDING_APPROVAL",
    asset_or_contract: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    method: "transfer",
    recipient: null,
    amount_stroops: "10000000",
    args_json: null,
    unsigned_xdr: "",
    risk_flags: [],
    summary: `Approve ${id}`,
    tx_hash: null,
    error_message: null,
    expires_at: "2026-01-02T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function makeSseEvent(id: string, summary: string): ApprovalSseEvent {
  return {
    approval_id: id,
    c_address: TEST_C_ADDR,
    status: "PENDING_APPROVAL",
    summary,
    tx_hash: null,
    risk_flags: [],
    timestamp: "2026-01-01T00:00:00Z",
  };
}

function createHarnessAdapter() {
  let accountData = makeAccountInfo();
  let approvalsData: ApprovalRecord[] = [];
  let activityData: WalletActivityItem[] = [];
  let emitSseEvent: ((ev: ApprovalSseEvent) => void) | null = null;

  const health: HealthResponse = {
    status: "ok",
    network: "testnet",
    rpc_healthy: true,
    protocol_version: 22,
    latest_ledger: 100,
    relayer_address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    relayer_balance_stroops: "1000000000",
    factory_contract_id: TEST_FACTORY,
    pulse_contract_id: null,
  };

  const snapshot: VaultStatusSnapshot = {
    status: "unlocked",
    identity: makeIdentity(),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  };

  const services: PlatformAdapter["services"] = {
    api: {
      getHealth: vi.fn(async () => health),
      getAccount: vi.fn(async () => accountData),
      listApprovals: vi.fn(async () => approvalsData),
      listAccountActivity: vi.fn(async () => activityData),
      listDapps: vi.fn(async () => []),
      listTokens: vi.fn(async () => []),
      subscribeApprovalStream: vi.fn((_c, _sign, onEvent) => {
        emitSseEvent = onEvent;
        return () => {
          emitSseEvent = null;
        };
      }),
    } as unknown as PlatformAdapter["services"]["api"],
    formatActionableError: (err: unknown) => String(err),
    isApiError: ((err: unknown) =>
      Boolean(
        err && typeof err === "object" && "status" in err,
      )) as PlatformAdapter["services"]["isApiError"],
    cryptoWorker: {
      onAutoLock: vi.fn(() => () => {}),
      getStatus: vi.fn(async () => snapshot),
      signAdminProof: vi.fn(async () => ({
        "x-turq-admin-c-address": TEST_C_ADDR,
        "x-turq-admin-timestamp": "1",
        "x-turq-admin-nonce": "nonce",
        "x-turq-admin-signature": "sig",
      })),
      unlockVault: vi.fn(async () => snapshot),
      lockVault: vi.fn(async () => ({ ...snapshot, status: "locked" as const })),
      wipeVault: vi.fn(async () => ({ ...snapshot, status: "no_vault" as const, identity: null })),
      setAutoLockMinutes: vi.fn(async (m: number) => ({ ...snapshot, autoLockMinutes: m })),
    } as unknown as PlatformAdapter["services"]["cryptoWorker"],
    loadStellarXdr: vi.fn(),
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getWebAppUrl: () => "http://localhost:3000",
    },
    qr: {
      generateQrMatrix: vi.fn(async () => ({ size: 1, margin: 2, rows: [[true]] })),
      generateQrSvg: vi.fn(async () => "<svg />"),
    },
    agentPrompt: { buildOneLineAgentPrompt: () => "prompt" },
    stroops: {
      STELLAR_TESTNET_PASSPHRASE: "Test SDF Network ; September 2015",
      NATIVE_XLM_SAC_TESTNET: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      formatAddressPillLabel: (a: string) => a,
      formatAddressPillActionText: () => "Copy",
      ACCOUNT_MENU_SR_LABEL: "Account menu",
      formatAccountMenuLabel: (a: string) => a,
      truncateStrKey: (a: string) => a,
      stellarExpertContractUrl: (a: string) => a,
      stellarLabTxUrl: (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`,
      orderedWalletBalances: (balances: AccountInfoResponse["balances"]) => balances,
      formatStroopsToUnits7: (stroops: string) => stroops,
      formatFriendlyAmount: (stroops: string) => stroops,
      friendlyAssetMeta: (_sac: string, asset: string) => ({
        symbol: asset,
        name: asset,
        badge: asset,
      }),
      friendlyRiskMeta: (flag: string) => ({ title: flag, description: flag }),
    } as unknown as PlatformAdapter["services"]["stroops"],
    toastQueue: {
      enqueueToast: (
        queue: ToastMessage[],
        next: Omit<ToastMessage, "durationMs"> & { durationMs?: number },
      ) => [...queue, { ...next, durationMs: next.durationMs ?? 4000 }],
      removeToast: (queue: ToastMessage[], id: string) => queue.filter((t) => t.id !== id),
    },
    walletRefresh: {
      createWalletDataRefresher,
      createSseRefreshScheduler: (opts) => createSseRefreshScheduler({ ...opts, debounceMs: 0 }),
    },
  };

  const surface: PlatformAdapter["surface"] = { surface: "web", isCompact: false };
  const assets: PlatformAdapter["assets"] = {
    resolveAssetUrl: (p) => p,
    Image: ({ alt }) => React.createElement("img", { alt }),
  };

  function makeAdapter(pathname: string, search = ""): PlatformAdapter {
    const searchParams = new URLSearchParams(search);
    return {
      navigation: {
        pathname,
        searchParams,
        fullPath: search ? `${pathname}?${search}` : pathname,
        params: {},
        push: vi.fn(),
        replace: vi.fn(),
        Link: ({ href, children, ...props }: PlatformLinkProps) =>
          React.createElement("a", { href, ...props }, children),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface,
      assets,
      services,
    };
  }

  return {
    makeAdapter,
    setNextData(next: {
      account?: AccountInfoResponse;
      approvals?: ApprovalRecord[];
      activity?: WalletActivityItem[];
    }) {
      if (next.account) accountData = next.account;
      if (next.approvals) approvalsData = next.approvals;
      if (next.activity) activityData = next.activity;
    },
    triggerSse(ev: ApprovalSseEvent) {
      emitSseEvent?.(ev);
    },
  };
}

describe("WebPlatformProvider and TurqConnectView render isolation", () => {
  let env: TestDomEnv;

  beforeEach(() => {
    mockPathname = "/";
    mockSearchParams = new URLSearchParams();
    mockParams = {};
    env = setupFakeDom();
  });

  afterEach(async () => {
    await env.cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps PlatformServicesContext stable across WebPlatformProvider route changes without re-rendering service-only consumers or WalletProvider", async () => {
    const serviceRefs: PlatformServicesContextValue[] = [];
    let serviceOnlyRenders = 0;
    let optionalServiceRenders = 0;
    let navRenders = 0;
    let walletProviderCommits = 0;
    let latestPathname = "";

    const ServiceOnlyConsumer = memo(function ServiceOnlyConsumer() {
      const ctx = usePlatformServices();
      serviceRefs.push(ctx);
      serviceOnlyRenders += 1;
      return React.createElement("span", null, ctx.surface.surface);
    });

    const OptionalServiceConsumer = memo(function OptionalServiceConsumer() {
      const ctx = useOptionalPlatformServices();
      optionalServiceRenders += 1;
      return React.createElement("span", null, String(ctx?.surface.isCompact ?? false));
    });

    const NavConsumer = memo(function NavConsumer() {
      const nav = usePlatformNavigation();
      navRenders += 1;
      latestPathname = nav.fullPath;
      return React.createElement("span", null, nav.fullPath);
    });

    // Stable children element passed into WebPlatformProvider (mirrors Next.js layout).
    const stableTree = React.createElement(
      React.Fragment,
      null,
      React.createElement(
        Profiler,
        {
          id: "wallet-provider",
          onRender: () => {
            walletProviderCommits += 1;
          },
        },
        React.createElement(WalletProvider, null, React.createElement(ServiceOnlyConsumer)),
      ),
      React.createElement(OptionalServiceConsumer),
      React.createElement(NavConsumer),
    );

    let triggerRouteRender!: () => void;
    function RouteHost() {
      const [, setTick] = useState(0);
      triggerRouteRender = () => setTick((t) => t + 1);
      return React.createElement(WebPlatformProvider, null, stableTree);
    }

    await act(async () => {
      env.root.render(React.createElement(RouteHost));
      await Promise.resolve();
    });

    const initialWalletCommits = walletProviderCommits;
    const initialServiceRenders = serviceOnlyRenders;
    const initialOptionalRenders = optionalServiceRenders;
    const initialNavRenders = navRenders;

    // Simulate navigating across routes and query strings.
    await act(async () => {
      mockPathname = "/send";
      mockSearchParams = new URLSearchParams("asset=XLM");
      triggerRouteRender();
    });

    await act(async () => {
      mockPathname = "/explore";
      mockSearchParams = new URLSearchParams("q=pulse");
      triggerRouteRender();
    });

    expect(latestPathname).toBe("/explore?q=pulse");
    expect(navRenders).toBe(initialNavRenders + 2);
    expect(serviceOnlyRenders).toBe(initialServiceRenders);
    expect(optionalServiceRenders).toBe(initialOptionalRenders);
    expect(walletProviderCommits).toBe(initialWalletCommits);
    expect(serviceRefs.length).toBeGreaterThan(0);
    for (const ref of serviceRefs) {
      expect(ref).toBe(serviceRefs[0]);
    }
  });

  it("keeps migrated TurqConnectView idle on modal toggles and unrelated SSE data updates", async () => {
    const harness = createHarnessAdapter();
    let connectCommits = 0;
    let latestActions: WalletActionsContextValue | null = null;
    let latestPendingCount = 0;

    const ActionsGrabber = memo(function ActionsGrabber() {
      latestActions = useWalletActions();
      return null;
    });

    const DataObserver = memo(function DataObserver() {
      latestPendingCount = useWalletData().pendingCount;
      return null;
    });

    const MemoTurqConnect = memo(TurqConnectView);

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={harness.makeAdapter("/connect")}>
          <WalletProvider>
            <ActionsGrabber />
            <DataObserver />
            <Profiler
              id="turq-connect-view"
              onRender={() => {
                connectCommits += 1;
              }}
            >
              <MemoTurqConnect defaultMode="connect" />
            </Profiler>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const baseConnectCommits = connectCommits;
    expect(baseConnectCommits).toBeGreaterThan(0);

    // 1. Toggle modals -> TurqConnectView stays completely idle.
    await act(async () => {
      latestActions!.openReceiveModal();
    });
    await act(async () => {
      latestActions!.closeReceiveModal();
    });
    await act(async () => {
      latestActions!.openFreezeModal();
    });
    await act(async () => {
      latestActions!.closeFreezeModal();
    });

    expect(connectCommits).toBe(baseConnectCommits);

    // 2. Push SSE approval & account update -> WalletDataContext updates,
    //    but TurqConnectView stays completely idle.
    harness.setNextData({
      account: makeAccountInfo({ is_frozen: true }),
      approvals: [makeApproval("apr_iso_1"), makeApproval("apr_iso_2")],
    });
    await act(async () => {
      harness.triggerSse(makeSseEvent("apr_iso_1", "Transfer 5 XLM"));
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(latestPendingCount).toBe(2);
    expect(connectCommits).toBe(baseConnectCommits);
  });
});
