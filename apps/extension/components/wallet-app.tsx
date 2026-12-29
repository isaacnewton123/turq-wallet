import {
  AgentPairView,
  AgentsView,
  ApproveDetailView,
  AuditView,
  ExploreView,
  PortfolioView,
  SendSignView,
  SettingsView,
  WalletProvider,
} from "@turq/wallet-ui";
import { useEffect } from "react";
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ExtensionShell } from "@/components/extension-shell";
import {
  ExtensionRouterProvider,
  type RoutePath,
  useExtensionRouter,
} from "@/context/router-context";
import type { ExtensionSurface } from "@/lib/extension-types";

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

function ActiveRouteView() {
  const { pathname } = useExtensionRouter();

  switch (pathname) {
    case "/send":
      return <SendSignView />;
    case "/explore":
      return <ExploreView />;
    case "/agents":
      return <AgentsView />;
    case "/audit":
      return <AuditView />;
    case "/settings":
      return <SettingsView />;
    case "/pair":
      return <AgentPairView />;
    case "/approve":
      return <ApproveDetailView />;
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
