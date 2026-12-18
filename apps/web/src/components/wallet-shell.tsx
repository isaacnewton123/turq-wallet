"use client";

import {
  AlertOctagon,
  Bot,
  Compass,
  HelpCircle,
  Home,
  Lock,
  QrCode,
  Send,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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

const PRIMARY_NAV_ITEMS = [
  { href: "/", label: "Portfolio", icon: Home, tourId: undefined },
  { href: "/send", label: "Send", icon: Send, tourId: undefined },
  { href: "/agents", label: "AI Assistants", icon: Bot, tourId: "nav-agents" },
  { href: "/explore", label: "Explore Apps", icon: Compass, tourId: "nav-explore" },
  { href: "/audit", label: "Safety Check", icon: ShieldCheck, tourId: undefined },
  { href: "/settings", label: "Settings", icon: Settings, tourId: undefined },
];

const MOBILE_NAV_ITEMS = [
  { href: "/", label: "Wallet", icon: Home },
  { href: "/send", label: "Send", icon: Send },
  { href: "/agents", label: "AI", icon: Bot },
  { href: "/explore", label: "Apps", icon: Compass },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function WalletShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    status,
    identity,
    accountInfo,
    pendingCount,
    onboardingCompletePending,
    bannerNotice,
    clearNotice,
    lock,
    openFreezeModal,
    openReceiveModal,
    startTour,
  } = useWallet();

  const isStandaloneConnector =
    pathname.startsWith("/connect") || pathname.startsWith("/sign");

  if (isStandaloneConnector) {
    return (
      <div className="flex min-h-screen flex-col bg-surface text-ink">
        <header className="border-b border-hairline bg-card px-4 sm:px-6">
          <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-4">
            <Link href="/" className="flex items-center gap-2.5">
              <BrandLogo size={28} subtitle="CONNECT" />
            </Link>
            <div className="flex items-center gap-2">
              <span
                role="status"
                className="hidden items-center gap-1.5 rounded-full border border-hairline bg-container px-2.5 py-1 text-xs font-medium text-success sm:inline-flex"
              >
                <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
                Testnet
              </span>
              {identity?.c_address && (
                <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
              )}
              <ThemeToggle />
            </div>
          </div>
        </header>
        <main
          id="main-workspace"
          className="mx-auto flex w-full max-w-[1280px] flex-1 items-center justify-center px-4 py-8 sm:px-6"
        >
          {children}
        </main>
        <ApprovalModal />
        <FreezeModal />
      </div>
    );
  }

  if (status === "loading") {
    return (
      <>
        <div className="flex min-h-screen items-center justify-center bg-surface text-ink">
          <div className="rounded-xl border border-hairline bg-card px-6 py-4 text-sm text-muted">
            Loading your wallet…
          </div>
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

  const handleOpenTour = () => {
    if (pathname !== "/") {
      router.push("/");
    }
    startTour();
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      {/* Top Horizontal Navigation (Desktop & Tablet) + Brand Header (Mobile) */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-card">
        <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
          <div className="flex shrink-0 items-center gap-3 2xl:gap-5">
            <Link href="/" className="shrink-0">
              <BrandLogo size={28} />
            </Link>

            <nav
              aria-label="Primary wallet navigation"
              className="hidden items-center gap-0.5 lg:flex 2xl:gap-1"
            >
              {PRIMARY_NAV_ITEMS.map((item) => {
                const active =
                  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-tour={item.tourId}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-semibold transition-colors duration-100 ease-out 2xl:px-3 2xl:py-2 2xl:text-sm ${
                      active
                        ? "bg-secondary-container text-on-secondary-container"
                        : "text-muted hover:bg-container hover:text-ink"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.href === "/agents" && pendingCount > 0 && (
                      <span
                        data-testid="nav-pending-badge"
                        className="ml-0.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary px-1.5 font-mono text-[11px] font-bold tabular-nums text-on-primary"
                      >
                        {pendingCount}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 2xl:gap-2">
            <span
              role="status"
              className="hidden items-center gap-1.5 rounded-full border border-hairline bg-container px-2.5 py-1 text-xs font-medium text-success 2xl:inline-flex"
            >
              <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
              Testnet
            </span>

            {identity?.c_address && (
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            )}

            <button
              type="button"
              onClick={openReceiveModal}
              aria-label="Show wallet QR code to receive tokens"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-hairline bg-well px-2.5 text-xs font-semibold text-ink transition-colors duration-100 ease-out hover:bg-container-high"
            >
              <QrCode className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="hidden xl:inline">Receive</span>
            </button>

            <button
              type="button"
              onClick={handleOpenTour}
              aria-label="Start wallet tour"
              title="Wallet tour"
              className="hidden h-9 w-9 items-center justify-center rounded-lg border border-hairline bg-well text-muted transition-colors duration-100 ease-out hover:bg-container-high hover:text-ink sm:inline-flex"
            >
              <HelpCircle className="h-4 w-4" aria-hidden="true" />
            </button>

            <ThemeToggle />

            <button
              type="button"
              onClick={() => void lock()}
              aria-label="Lock wallet"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-hairline bg-well px-2.5 text-xs font-semibold text-muted transition-colors duration-100 ease-out hover:bg-container-high hover:text-ink"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden 2xl:inline">Lock</span>
            </button>
          </div>
        </div>

        {/* Tablet Navigation Strip */}
        <nav
          aria-label="Tablet wallet navigation"
          className="mx-auto hidden max-w-[1280px] items-center gap-1.5 overflow-x-auto border-t border-hairline px-6 py-2 md:flex lg:hidden"
        >
          {PRIMARY_NAV_ITEMS.map((item) => {
            const active =
              item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors duration-100 ease-out ${
                  active
                    ? "bg-secondary-container text-on-secondary-container"
                    : "text-muted hover:bg-container hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{item.label}</span>
                {item.href === "/agents" && pendingCount > 0 && (
                  <span className="ml-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-bold tabular-nums text-on-primary">
                    {pendingCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </header>

      {/* Main Workspace */}
      <main
        id="main-workspace"
        className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-24 pt-6 sm:px-6 md:pb-10"
      >
        {isFrozen && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/50 bg-danger-container px-4 py-3 text-xs text-on-danger-container">
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="font-semibold">
                Your wallet is currently paused. Outgoing transfers and AI assistants are disabled.
              </span>
            </div>
            <button
              type="button"
              onClick={openFreezeModal}
              className="rounded-lg bg-danger px-3 py-1.5 font-semibold text-on-danger transition-opacity duration-100 hover:opacity-90"
            >
              Unpause wallet
            </button>
          </div>
        )}

        {pendingCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-caution/50 bg-card px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-caution">
              <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="font-semibold">
                {pendingCount} AI assistant request{pendingCount === 1 ? "" : "s"} waiting for your
                confirmation
              </span>
            </div>
            <Link
              href="/agents"
              className="rounded-lg bg-primary px-3 py-1.5 font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
            >
              Review
            </Link>
          </div>
        )}

        {bannerNotice && (
          <div
            role="status"
            aria-live="polite"
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
              bannerNotice.kind === "error"
                ? "border-danger/50 bg-danger-container text-on-danger-container"
                : bannerNotice.kind === "success"
                  ? "border-primary/40 bg-secondary-container text-on-secondary-container"
                  : "border-caution/40 bg-container text-caution"
            }`}
          >
            <span className="font-medium">{bannerNotice.text}</span>
            <button
              type="button"
              onClick={clearNotice}
              aria-label="Dismiss notification"
              className="rounded-md p-1 transition-colors hover:bg-well"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {children}
      </main>

      {/* Mobile Fixed Bottom Navigation */}
      <nav
        aria-label="Mobile wallet navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid h-16 grid-cols-5 items-center border-t border-hairline bg-card px-1 md:hidden"
      >
        {MOBILE_NAV_ITEMS.map((item) => {
          const active =
            item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`relative flex flex-col items-center justify-center gap-1 py-1 text-[11px] font-medium ${
                active ? "text-primary" : "text-muted"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
              {item.href === "/agents" && pendingCount > 0 && (
                <span className="absolute right-2.5 top-1 rounded-full bg-primary px-1.5 font-mono text-[9px] font-bold text-on-primary">
                  {pendingCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <ReceiveModal />
      <ApprovalModal />
      <FreezeModal />
      <WalletTour />
    </div>
  );
}
