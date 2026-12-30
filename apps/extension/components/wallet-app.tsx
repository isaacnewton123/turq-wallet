import { WalletProvider } from "@turq/wallet-ui/context/wallet-context";
import { PortfolioView } from "@turq/wallet-ui/views/portfolio-view";
import { lazy, Suspense, useEffect } from "react";
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ExtensionShell } from "@/components/extension-shell";
import {
  ExtensionRouterProvider,
  type RoutePath,
  useExtensionRouter,
} from "@/context/router-context";
import type { ExtensionSurface } from "@/lib/extension-types";

const SendSignView = lazy(() =>
  import("@turq/wallet-ui/views/send-sign-view").then((m) => ({ default: m.SendSignView })),
);
const ExploreView = lazy(() =>
  import("@turq/wallet-ui/views/explore-view").then((m) => ({ default: m.ExploreView })),
);
const AgentsView = lazy(() =>
  import("@turq/wallet-ui/views/agents-view").then((m) => ({ default: m.AgentsView })),
);
const AuditView = lazy(() =>
  import("@turq/wallet-ui/views/audit-view").then((m) => ({ default: m.AuditView })),
);
const SettingsView = lazy(() =>
  import("@turq/wallet-ui/views/settings-view").then((m) => ({ default: m.SettingsView })),
);
const AgentPairView = lazy(() =>
  import("@turq/wallet-ui/views/agent-pair-view").then((m) => ({ default: m.AgentPairView })),
);
const ApproveDetailView = lazy(() =>
  import("@turq/wallet-ui/views/approve-detail-view").then((m) => ({
    default: m.ApproveDetailView,
  })),
);

export const ROUTE_TITLES: Record<RoutePath, string> = {
  "/": "Portfolio",
  "/send": "Send",
  "/explore": "Explore",
  "/agents": "AI Assistants",
  "/audit": "Upgrade Audit",
  "/settings": "Settings",
  "/pair": "Pair Assistant",
  "/approve": "Approve Request",
};

export function getExtensionDocumentTitle(pathname: RoutePath): string {
  const viewTitle = ROUTE_TITLES[pathname] ?? ROUTE_TITLES["/"];
  return `${viewTitle} | Turq Wallet`;
}

function DocumentTitleSync() {
  const { pathname } = useExtensionRouter();

  useEffect(() => {
    document.title = getExtensionDocumentTitle(pathname);
  }, [pathname]);

  return null;
}

function RouteViewFallback() {
  return (
    <div role="status" className="py-12 text-center text-sm text-muted">
      Loading…
    </div>
  );
}

function ActiveRouteView() {
  const { pathname } = useExtensionRouter();

  switch (pathname) {
    case "/send":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <SendSignView />
        </Suspense>
      );
    case "/explore":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <ExploreView />
        </Suspense>
      );
    case "/agents":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <AgentsView />
        </Suspense>
      );
    case "/audit":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <AuditView />
        </Suspense>
      );
    case "/settings":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <SettingsView />
        </Suspense>
      );
    case "/pair":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <AgentPairView />
        </Suspense>
      );
    case "/approve":
      return (
        <Suspense fallback={<RouteViewFallback />}>
          <ApproveDetailView />
        </Suspense>
      );
    case "/":
    default:
      return <PortfolioView />;
  }
}

export function WalletApp({ surface }: { surface: ExtensionSurface }) {
  return (
    <ExtensionRouterProvider>
      <DocumentTitleSync />
      <ExtensionPlatformProvider surface={surface}>
        <WalletProvider>
          <ExtensionShell>
            <ActiveRouteView />
          </ExtensionShell>
        </WalletProvider>
      </ExtensionPlatformProvider>
    </ExtensionRouterProvider>
  );
}
