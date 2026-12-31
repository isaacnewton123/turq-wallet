import { WalletProvider } from "@turq/wallet-ui/context/wallet-context";
import { StatusMessage } from "@turq/wallet-ui/status-message";
import { PortfolioView } from "@turq/wallet-ui/views/portfolio-view";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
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
  "/audit": "Safety Check & Upgrade",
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

function RouteViewFallback({ onLoadingChange }: { onLoadingChange: (loading: boolean) => void }) {
  useEffect(() => {
    onLoadingChange(true);
    return () => {
      onLoadingChange(false);
    };
  }, [onLoadingChange]);

  return (
    <div aria-hidden="true" className="py-12 text-center text-sm text-muted">
      Loading…
    </div>
  );
}

export function ActiveRouteView() {
  const { pathname } = useExtensionRouter();
  const [routeLoading, setRouteLoading] = useState(false);
  const handleLoadingChange = useCallback((loading: boolean) => {
    setRouteLoading(loading);
  }, []);

  let routeView: ReactNode;
  switch (pathname) {
    case "/send":
      routeView = <SendSignView />;
      break;
    case "/explore":
      routeView = <ExploreView />;
      break;
    case "/agents":
      routeView = <AgentsView />;
      break;
    case "/audit":
      routeView = <AuditView />;
      break;
    case "/settings":
      routeView = <SettingsView />;
      break;
    case "/pair":
      routeView = <AgentPairView />;
      break;
    case "/approve":
      routeView = <ApproveDetailView />;
      break;
    case "/":
    default:
      routeView = <PortfolioView />;
      break;
  }

  return (
    <>
      <StatusMessage className="sr-only">{routeLoading ? "Loading…" : null}</StatusMessage>
      {pathname === "/" ? (
        routeView
      ) : (
        <Suspense fallback={<RouteViewFallback onLoadingChange={handleLoadingChange} />}>
          {routeView}
        </Suspense>
      )}
    </>
  );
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
