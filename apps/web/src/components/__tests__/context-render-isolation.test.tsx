import React, { act, memo, Profiler, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlatformAdapterProvider,
  WalletProvider,
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  useWalletActions,
  useWalletData,
  type PlatformServicesContextValue,
  type WalletActionsContextValue,
} from "@turq/wallet-ui";
import { setupFakeDom as installFakeDom } from "@turq/wallet-ui/testing/dom-shim";
import {
  createRenderIsolationHarness,
  makeAccountInfo,
  makeApproval,
  makeSseEvent,
} from "@turq/wallet-ui/testing/platform-adapter";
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
    const harness = createRenderIsolationHarness();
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
