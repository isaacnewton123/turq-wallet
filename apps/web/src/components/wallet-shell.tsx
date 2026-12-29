"use client";

import { AlertOctagon, Bot, Compass, Home, Send, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AccountMenu } from "@/components/account-menu";
import { AddressPill } from "@/components/address-pill";
import { BrandLogo } from "@/components/brand-logo";
import { StatusBanner } from "@/components/status-banner";
import { ThemeToggle } from "@/components/theme-toggle";
import { UnlockScreen } from "@/components/unlock-screen";
import { useWallet } from "@/context/wallet-context";

const FullPauseApprovalView = dynamic(
  () => import("@/components/full-approval-screen").then((m) => m.FullPauseApprovalView),
  { ssr: false },
);
const FullTxApprovalView = dynamic(
  () => import("@/components/full-approval-screen").then((m) => m.FullTxApprovalView),
  { ssr: false },
);
const OnboardingStudio = dynamic(
  () => import("@/components/onboarding-studio").then((m) => m.OnboardingStudio),
  { ssr: false },
);
const ReceiveModal = dynamic(
  () => import("@/components/receive-modal").then((m) => m.ReceiveModal),
  { ssr: false },
);
const WalletTour = dynamic(
  () => import("@/components/wallet-tour").then((m) => m.WalletTour),
  { ssr: false },
);

const NAV_ITEMS = [
  { href: "/", label: "Wallet", icon: Home, tourId: undefined },
  { href: "/send", label: "Send", icon: Send, tourId: undefined },
  { href: "/explore", label: "Explore", icon: Compass, tourId: "nav-explore" },
  { href: "/agents", label: "Assistants", icon: Bot, tourId: "nav-agents" },
  { href: "/audit", label: "Upgrade", icon: ShieldCheck, tourId: undefined },
];

export function WalletShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    status,
    identity,
    accountInfo,
    pendingCount,
    modalTarget,
    freezeModalOpen,
    receiveModalOpen,
    onboardingCompletePending,
    tourOpen,
    openFreezeModal,
  } = useWallet();

  const isFullScreenReviewRoute =
    pathname.startsWith("/connect") ||
    pathname.startsWith("/sign") ||
    pathname.startsWith("/approve/") ||
    pathname.startsWith("/pair/");

  const showingFullAction = modalTarget?.mode === "user" || freezeModalOpen;

  if (isFullScreenReviewRoute) {
    return (
      <>
        {modalTarget?.mode === "user" && <FullTxApprovalView />}
        {freezeModalOpen && <FullPauseApprovalView />}
        <div hidden={showingFullAction} aria-hidden={showingFullAction || undefined}>
          {children}
        </div>
      </>
    );
  }

  if (pathname.startsWith("/agent-setup")) {
    return (
      <div className="flex min-h-screen flex-col bg-surface text-ink">
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
          <div className="mx-auto flex h-16 max-w-[1040px] min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
            <Link href="/" className="shrink-0">
              <BrandLogo size={28} subtitle="Agent Setup" />
            </Link>
            <div className="flex min-w-0 items-center gap-2">
              {identity?.c_address && (
                <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
              )}
              <ThemeToggle />
            </div>
          </div>
        </header>
        <main
          id="main-workspace"
          tabIndex={-1}
          className="mx-auto flex w-full min-w-0 max-w-[1040px] flex-1 items-center justify-center px-4 py-8 sm:px-6 sm:py-10"
        >
          <div className="w-full min-w-0">{children}</div>
        </main>
      </div>
    );
  }

  if (status === "loading") {
    return (
      <main
        id="main-workspace"
        tabIndex={-1}
        className="flex min-h-screen items-center justify-center bg-surface text-ink"
      >
        <div className="surface-sheet px-6 py-4 text-sm text-muted">Loading your wallet…</div>
      </main>
    );
  }

  if (status === "no_vault" || onboardingCompletePending) {
    return <OnboardingStudio />;
  }

  if (status === "locked") {
    return <UnlockScreen />;
  }

  const isFrozen = accountInfo?.is_frozen ?? false;

  return (
    <>
      {modalTarget?.mode === "user" && <FullTxApprovalView />}
      {freezeModalOpen && <FullPauseApprovalView />}

      <div
        hidden={showingFullAction}
        aria-hidden={showingFullAction || undefined}
        className="flex min-h-screen flex-col bg-surface text-ink"
      >
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
          <div className="mx-auto flex h-16 max-w-[1040px] min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
            <Link href="/" className="shrink-0">
              <BrandLogo size={28} />
            </Link>

            <nav
              aria-label="Primary wallet navigation"
              className="hidden items-center gap-0.5 rounded-full border border-hairline bg-well p-1 lg:flex"
            >
              {NAV_ITEMS.map((item) => {
                const active =
                  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <Link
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
                  </Link>
                );
              })}
            </nav>

            <AccountMenu />
          </div>
        </header>

        <main
          id={showingFullAction ? undefined : "main-workspace"}
          tabIndex={-1}
          className="mx-auto flex w-full min-w-0 max-w-[960px] flex-1 flex-col gap-6 px-4 pb-24 pt-7 sm:px-6 lg:pb-14"
        >
          {isFrozen && (
            <StatusBanner
              tone="alert"
              className="flex min-w-0 flex-col gap-3 rounded-2xl border border-danger/30 bg-danger-container px-5 py-3.5 text-xs text-on-danger-container sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 font-semibold break-words [overflow-wrap:anywhere]">
                  Wallet paused. Outgoing transfers and AI assistants are disabled.
                </span>
              </div>
              <button
                type="button"
                onClick={openFreezeModal}
                className="shrink-0 self-start rounded-full bg-danger px-4 py-1.5 font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 sm:self-auto"
              >
                Unpause wallet
              </button>
            </StatusBanner>
          )}

          {pendingCount > 0 && (
            <StatusBanner
              tone="status"
              className="flex min-w-0 flex-col gap-3 rounded-2xl border border-caution/30 bg-card px-5 py-3.5 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5 text-caution">
                <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 font-semibold break-words [overflow-wrap:anywhere]">
                  {pendingCount} AI assistant request{pendingCount === 1 ? "" : "s"} waiting for your
                  confirmation
                </span>
              </div>
              <Link
                href="/agents"
                className="shrink-0 self-start rounded-full bg-primary px-4 py-1.5 font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 sm:self-auto"
              >
                Review
              </Link>
            </StatusBanner>
          )}

          <div className="w-full min-w-0">{children}</div>
        </main>

        <nav
          aria-label="Mobile wallet navigation"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-card pb-[env(safe-area-inset-bottom)] lg:hidden"
        >
          <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-2">
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-tour={item.tourId}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center justify-center gap-1 rounded-2xl py-1.5 text-[11px] font-medium transition-colors duration-150 ${
                    active ? "text-primary" : "text-muted hover:text-ink"
                  }`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                  {item.href === "/agents" && pendingCount > 0 && (
                    <span className="absolute right-3 top-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[9px] font-bold text-on-primary">
                      {pendingCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </nav>

        {receiveModalOpen && <ReceiveModal />}
        {tourOpen && <WalletTour />}
      </div>
    </>
  );
}
