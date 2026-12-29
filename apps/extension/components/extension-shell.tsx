import {
  AlertOctagon,
  Bot,
  Compass,
  Home,
  Maximize2,
  PanelRightOpen,
  Send,
  ShieldCheck,
} from "lucide-react";
import { AccountMenu } from "@/components/account-menu";
import { BrandLogo } from "@/components/brand-logo";
import {
  FullPauseApprovalView,
  FullTxApprovalView,
} from "@/components/full-approval-screen";
import { OnboardingStudio } from "@/components/onboarding-studio";
import { ReceiveModal } from "@/components/receive-modal";
import { SkipLink } from "@/components/skip-link";
import { StatusBanner } from "@/components/status-banner";
import { UnlockScreen } from "@/components/unlock-screen";
import { WalletTour } from "@/components/wallet-tour";
import { ExtLink, useExtensionRouter, type RoutePath } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import {
  canOpenSidePanel,
  openExtensionSidePanel,
  openWalletInFullTab,
} from "@/lib/extension-bridge";

const NAV_ITEMS: Array<{
  href: RoutePath;
  label: string;
  icon: typeof Home;
  tourId?: string;
}> = [
  { href: "/", label: "Wallet", icon: Home },
  { href: "/send", label: "Send", icon: Send },
  { href: "/explore", label: "Explore", icon: Compass, tourId: "nav-explore" },
  { href: "/agents", label: "Assistants", icon: Bot, tourId: "nav-agents" },
  { href: "/audit", label: "Upgrade", icon: ShieldCheck },
];

export function ExtensionShell({ children }: { children: React.ReactNode }) {
  const { pathname, fullPath } = useExtensionRouter();
  const {
    surface,
    isCompact,
    status,
    accountInfo,
    pendingCount,
    modalTarget,
    freezeModalOpen,
    onboardingCompletePending,
    openFreezeModal,
  } = useWallet();

  if (status === "loading") {
    return (
      <>
        <SkipLink />
        <main
          id="main-workspace"
          tabIndex={-1}
          className={`flex items-center justify-center bg-surface text-ink ${
            surface === "popup" ? "h-[600px]" : "min-h-screen"
          }`}
        >
          <div className="surface-sheet px-5 py-3.5 text-xs text-muted">Loading your wallet…</div>
        </main>
      </>
    );
  }

  if (status === "no_vault" || onboardingCompletePending) {
    return (
      <>
        <SkipLink />
        <OnboardingStudio />
      </>
    );
  }

  if (status === "locked") {
    return (
      <>
        <SkipLink />
        <UnlockScreen />
      </>
    );
  }

  const isFullScreenRoute = pathname === "/approve" || pathname === "/pair";
  const showingFullAction = modalTarget?.mode === "user" || freezeModalOpen;

  if (isFullScreenRoute) {
    return (
      <>
        <SkipLink />
        {modalTarget?.mode === "user" && <FullTxApprovalView />}
        {freezeModalOpen && <FullPauseApprovalView />}
        <div hidden={showingFullAction} aria-hidden={showingFullAction || undefined}>
          {children}
        </div>
      </>
    );
  }

  const isFrozen = accountInfo?.is_frozen ?? false;
  const showSidePanelBtn = surface === "popup" && canOpenSidePanel();
  const showExpandBtn = surface !== "tab";

  return (
    <>
      <SkipLink />
      {modalTarget?.mode === "user" && <FullTxApprovalView />}
      {freezeModalOpen && <FullPauseApprovalView />}

      <div
        hidden={showingFullAction}
        aria-hidden={showingFullAction || undefined}
        className={`flex flex-col bg-surface text-ink ${
          surface === "popup" ? "h-[600px] overflow-hidden" : "min-h-screen"
        }`}
      >
        <header className="sticky top-0 z-30 shrink-0 border-b border-hairline bg-surface">
          <div
            className={`mx-auto flex h-14 w-full min-w-0 items-center justify-between gap-2 ${
              isCompact ? "px-3.5" : "max-w-[1040px] px-4 sm:px-6"
            }`}
          >
            <ExtLink href="/" className="shrink-0">
              <BrandLogo size={24} />
            </ExtLink>

            {!isCompact && (
              <nav
                aria-label="Primary wallet navigation"
                className="hidden items-center gap-0.5 rounded-full border border-hairline bg-well p-1 lg:flex"
              >
                {NAV_ITEMS.map((item) => {
                  const active =
                    item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                  return (
                    <ExtLink
                      key={item.href}
                      href={item.href}
                      data-tour={item.tourId}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-1.5 text-[13px] font-medium transition-colors duration-150 ease-out ${
                        active
                          ? "bg-tab-active font-semibold text-ink"
                          : "text-muted hover:text-ink"
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.href === "/agents" && pendingCount > 0 && (
                        <span
                          data-testid="nav-pending-badge"
                          className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-semibold tabular-nums text-on-primary"
                        >
                          {pendingCount}
                        </span>
                      )}
                    </ExtLink>
                  );
                })}
              </nav>
            )}

            <div className="flex min-w-0 items-center gap-1.5">
              {showSidePanelBtn && (
                <button
                  type="button"
                  onClick={() => void openExtensionSidePanel()}
                  aria-label="Open side panel"
                  title="Open side panel"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink"
                >
                  <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              {showExpandBtn && (
                <button
                  type="button"
                  data-testid="header-open-full-tab"
                  onClick={() => void openWalletInFullTab(fullPath)}
                  aria-label="Open full view"
                  title="Open full view"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink"
                >
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <AccountMenu />
            </div>
          </div>
        </header>

        <main
          id={showingFullAction ? undefined : "main-workspace"}
          tabIndex={-1}
          className={`mx-auto flex w-full min-w-0 flex-1 flex-col gap-4 ${
            surface === "popup"
              ? "turq-scroll overflow-y-auto px-3.5 pb-4 pt-4"
              : isCompact
                ? "px-3.5 pb-20 pt-4"
                : "max-w-[960px] gap-6 px-4 pb-24 pt-7 sm:px-6 lg:pb-14"
          }`}
        >
          {isFrozen && (
            <StatusBanner
              tone="alert"
              className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-danger/30 bg-danger-container px-4 py-3 text-xs text-on-danger-container sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 font-semibold break-words [overflow-wrap:anywhere]">
                  Wallet paused. Outgoing transfers and AI assistants are disabled.
                </span>
              </div>
              <button
                type="button"
                onClick={openFreezeModal}
                className="shrink-0 self-start rounded-full bg-danger px-3.5 py-1.5 font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 sm:self-auto"
              >
                Unpause wallet
              </button>
            </StatusBanner>
          )}

          {pendingCount > 0 && (
            <StatusBanner
              tone="status"
              className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-caution/30 bg-card px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 text-caution">
                <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 font-semibold break-words [overflow-wrap:anywhere]">
                  {pendingCount} AI assistant request{pendingCount === 1 ? "" : "s"} waiting for review
                </span>
              </div>
              <ExtLink
                href="/agents"
                className="shrink-0 self-start rounded-full bg-primary px-3.5 py-1.5 font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 sm:self-auto"
              >
                Review
              </ExtLink>
            </StatusBanner>
          )}

          <div className="w-full min-w-0">{children}</div>
        </main>

        <nav
          aria-label="Wallet navigation"
          className={`z-30 shrink-0 border-t border-hairline bg-card ${
            surface === "popup" ? "" : "fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]"
          } ${isCompact ? "" : "lg:hidden"}`}
        >
          <div className="mx-auto grid h-14 max-w-md grid-cols-5 items-center px-1.5 sm:h-16">
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <ExtLink
                  key={item.href}
                  href={item.href}
                  data-tour={item.tourId}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center justify-center gap-0.5 rounded-2xl py-1 text-[10px] font-medium transition-colors duration-150 sm:text-[11px] ${
                    active ? "text-primary" : "text-muted hover:text-ink"
                  }`}
                >
                  <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                  {item.href === "/agents" && pendingCount > 0 && (
                    <span className="absolute right-2.5 top-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[9px] font-bold text-on-primary">
                      {pendingCount}
                    </span>
                  )}
                </ExtLink>
              );
            })}
          </div>
        </nav>

        <ReceiveModal />
        <WalletTour />
      </div>
    </>
  );
}
