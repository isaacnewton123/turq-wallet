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
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ExtensionShell } from "@/components/extension-shell";
import { ExtensionRouterProvider, useExtensionRouter } from "@/context/router-context";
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
    case "/":
    default:
      return <PortfolioView />;
  }
}

export function WalletApp({ surface }: { surface: ExtensionSurface }) {
  return (
    <ExtensionRouterProvider>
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
