import { useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import { SkipLink } from "@turq/wallet-ui/skip-link";
import { WalletShell } from "@turq/wallet-ui/wallet-shell";
import { PanelRightOpen } from "lucide-react";
import { useExtensionRouter } from "@/context/router-context";
import { canOpenSidePanel, openExtensionSidePanel } from "@/lib/extension-bridge";

export function ExtensionShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useExtensionRouter();
  const { surface } = useWalletAuth();

  const isFullScreenRoute = pathname === "/approve" || pathname === "/pair";
  const showSidePanelBtn = surface === "popup" && canOpenSidePanel();

  const headerActions = showSidePanelBtn ? (
    <button
      type="button"
      onClick={() => void openExtensionSidePanel()}
      aria-label="Open side panel"
      title="Open side panel"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink"
    >
      <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  ) : null;

  return (
    <>
      <SkipLink />
      <WalletShell isFullScreenRoute={isFullScreenRoute} headerActions={headerActions}>
        {children}
      </WalletShell>
    </>
  );
}
