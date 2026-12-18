"use client";

import { AlertOctagon, Bot, Compass, Home, Send, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AccountMenu } from "@/components/account-menu";
import { AddressPill } from "@/components/address-pill";
import { ApprovalModal } from "@/components/approval-modal";
import { BrandLogo } from "@/components/brand-logo";
import { FreezeModal } from "@/components/freeze-modal";
import { OnboardingStudio } from "@/components/onboarding-studio";
import { ReceiveModal } from "@/components/receive-modal";
import { ThemeToggle } from "@/components/theme-toggle";
import { UnlockScreen } from "@/components/unlock-screen";
import { WalletTour } from "@/components/wallet-tour";
import { useWallet } from "@/context/wallet-context";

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
    onboardingCompletePending,
    bannerNotice,
    clearNotice,
    openFreezeModal,
  } = useWallet();

  const isStandaloneConnector =
    pathname.startsWith("/connect") || pathname.startsWith("/sign");

  if (isStandaloneConnector) {
    return (
      <div className="ambient-canvas flex min-h-screen flex-col bg-surface text-ink">
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface/85 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-[1040px] min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
            <Link href="/" className="shrink-0">
              <BrandLogo size={28} subtitle="Connect" />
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
          className="mx-auto flex w-full min-w-0 max-w-[1040px] flex-1 items-center justify-center px-4 py-10 sm:px-6"
        >
          <div className="w-full min-w-0">{children}</div>
        </main>
        <ApprovalModal />
        <FreezeModal />
      </div>
    );
  }

  if (status === "loading") {
    return (
      <>
        <div className="ambient-canvas flex min-h-screen items-center justify-center bg-surface text-ink">
          <div className="surface-sheet px-6 py-4 text-sm text-muted">Loading your wallet…</div>
        </div>
        <div hidden aria-hidden="true">
          {children}
        </div>
      </>
    );
  }

  if (status === "no_vault" || onboardingCompletePending) {
    return (
      <>
        <OnboardingStudio />
        <div hidden aria-hidden="true">
          {children}
        </div>
      </>
    );
  }

  if (status === "locked") {
    return (
      <>
        <UnlockScreen />
        <div hidden aria-hidden="true">
          {children}
        </div>
      </>
    );
  }

  const isFrozen = accountInfo?.is_frozen ?? false;

  return (
    <div className="ambient-canvas flex min-h-screen flex-col bg-surface text-ink">
      {/* Sticky Minimal Header */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1040px] min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
          <Link href="/" className="shrink-0">
            <BrandLogo size={28} />
          </Link>

          <nav
            aria-label="Primary wallet navigation"
            className="hidden items-center gap-0.5 rounded-full border border-hairline bg-well/90 p-1 lg:flex"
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
                      ? "bg-tab-active font-semibold text-ink shadow-2xs"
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

      {/* Main Workspace */}
      <main
        id="main-workspace"
        className="mx-auto flex w-full min-w-0 max-w-[960px] flex-1 flex-col gap-6 px-4 pb-24 pt-7 sm:px-6 lg:pb-14"
      >
        {isFrozen && (
          <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-danger/30 bg-danger-container px-5 py-3.5 text-xs text-on-danger-container sm:flex-row sm:items-center sm:justify-between">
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
          </div>
        )}

        {pendingCount > 0 && (
          <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-caution/30 bg-card px-5 py-3.5 text-xs shadow-xs sm:flex-row sm:items-center sm:justify-between">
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
          </div>
        )}

        {bannerNotice && (
          <div
            role="status"
            aria-live="polite"
            className={`flex min-w-0 items-center justify-between gap-3 rounded-2xl border px-5 py-3.5 text-xs ${
              bannerNotice.kind === "error"
                ? "border-danger/30 bg-danger-container text-on-danger-container"
                : bannerNotice.kind === "success"
                  ? "border-primary/25 bg-secondary-container text-on-secondary-container"
                  : "border-caution/30 bg-card text-caution"
            }`}
          >
            <span className="min-w-0 flex-1 font-medium break-words [overflow-wrap:anywhere]">
              {bannerNotice.text}
            </span>
            <button
              type="button"
              onClick={clearNotice}
              aria-label="Dismiss notification"
              className="shrink-0 rounded-full p-1 transition-colors hover:bg-well"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="w-full min-w-0">{children}</div>
      </main>

      {/* Mobile & Tablet Fixed Bottom Dock (matches desktop 5 routes) */}
      <nav
        aria-label="Mobile wallet navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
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

      <ReceiveModal />
      <ApprovalModal />
      <FreezeModal />
      <WalletTour />
    </div>
  );
}
