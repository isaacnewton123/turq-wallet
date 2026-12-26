import { ExtensionShell } from "@/components/extension-shell";
import { AgentPairView } from "@/components/views/agent-pair-view";
import { AgentsView } from "@/components/views/agents-view";
import { ApproveDetailView } from "@/components/views/approve-detail-view";
import { AuditView } from "@/components/views/audit-view";
import { ExploreView } from "@/components/views/explore-view";
import { PortfolioView } from "@/components/views/portfolio-view";
import { SendSignView } from "@/components/views/send-sign-view";
import { SettingsView } from "@/components/views/settings-view";
import { TurqConnectPreview } from "@/components/views/turq-connect-preview";
import { ExtensionRouterProvider, useExtensionRouter } from "@/context/router-context";
import { WalletProvider } from "@/context/wallet-context";
import type { ExtensionSurface } from "@/lib/types";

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
    case "/connect-preview":
      return <TurqConnectPreview />;
    case "/":
    default:
      return <PortfolioView />;
  }
}

export function WalletApp({ surface }: { surface: ExtensionSurface }) {
  return (
    <ExtensionRouterProvider>
      <WalletProvider surface={surface}>
        <ExtensionShell>
          <ActiveRouteView />
        </ExtensionShell>
      </WalletProvider>
    </ExtensionRouterProvider>
  );
}
