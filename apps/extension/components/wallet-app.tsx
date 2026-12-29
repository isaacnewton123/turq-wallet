import { useEffect } from "react";
import { ExtensionShell } from "@/components/extension-shell";
import { AgentPairView } from "@/components/views/agent-pair-view";
import { AgentsView } from "@/components/views/agents-view";
import { ApproveDetailView } from "@/components/views/approve-detail-view";
import { AuditView } from "@/components/views/audit-view";
import { ExploreView } from "@/components/views/explore-view";
import { PortfolioView } from "@/components/views/portfolio-view";
import { SendSignView } from "@/components/views/send-sign-view";
import { SettingsView } from "@/components/views/settings-view";
import {
  ExtensionRouterProvider,
  type RoutePath,
  useExtensionRouter,
} from "@/context/router-context";
import { WalletProvider } from "@/context/wallet-context";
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
      <WalletProvider surface={surface}>
        <ExtensionShell>
          <ActiveRouteView />
        </ExtensionShell>
      </WalletProvider>
    </ExtensionRouterProvider>
  );
}
