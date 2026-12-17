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
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AddressPill } from "@/components/address-pill";
import { ApprovalModal } from "@/components/approval-modal";
import { FreezeModal } from "@/components/freeze-modal";
import { OnboardingStudio } from "@/components/onboarding-studio";
import { ReceiveModal } from "@/components/receive-modal";
import { UnlockScreen } from "@/components/unlock-screen";
import { WalletTour } from "@/components/wallet-tour";
import { useWallet } from "@/context/wallet-context";

const DESKTOP_NAV_ITEMS = [
  { href: "/", label: "Home", icon: Home, tourId: undefined },
  { href: "/send", label: "Send", icon: Send, tourId: undefined },
  { href: "/explore", label: "Explore", icon: Compass, tourId: "nav-explore" },
  { href: "/agents", label: "AI Agents", icon: Bot, tourId: "nav-agents" },
  { href: "/audit", label: "Classic Upgrade", icon: ShieldCheck, tourId: undefined },
  { href: "/settings", label: "Settings", icon: Settings, tourId: undefined },
];

const MOBILE_NAV_ITEMS = [
  { href: "/", label: "Home", icon: Home },
  { href: "/send", label: "Send", icon: Send },
  { href: "/explore", label: "Explore", icon: Compass },
  { href: "/agents", label: "Agents", icon: Bot },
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
      <div className="min-h-screen bg-obsidian text-ink">
        <header className="border-b border-hairline bg-slate-panel/90 px-4 py-3">
          <div className="mx-auto flex max-w-3xl items-center justify-between">
            <Link href="/" className="flex items-center gap-2.5">
              <Image
                src="/brand/dark-mode-logo.png"
                alt="Turq Wallet"
                width={26}
                height={26}
                className="rounded-md"
              />
              <span className="text-sm font-bold tracking-wide text-ink">Turq Connect</span>
            </Link>
            <div className="flex items-center gap-2">
              <span className="rounded-full border border-turq/40 bg-turq/10 px-2.5 py-0.5 text-[11px] font-medium text-turq">
                Testnet
              </span>
              {identity?.c_address && <AddressPill address={identity.c_address} />}
            </div>
          </div>
        </header>
        <main id="main-workspace" className="mx-auto max-w-3xl px-4 py-8">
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
        <div className="flex min-h-screen items-center justify-center bg-obsidian text-ink">
          <div className="rounded-xl border border-hairline bg-slate-panel px-6 py-4 text-sm text-muted">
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
    <div className="flex min-h-screen flex-col bg-obsidian text-ink">
      <header className="sticky top-0 z-30 border-b border-hairline bg-slate-panel/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Link href="/" className="flex items-center gap-2.5">
              <Image
                src="/brand/dark-mode-logo.png"
                alt="Turq Wallet"
                width={28}
                height={28}
                className="rounded-lg border border-turq/30"
              />
              <span className="text-base font-bold tracking-tight text-ink">Turq</span>
            </Link>
            <span className="hidden rounded-full border border-hairline bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-muted sm:inline-block">
              Testnet
            </span>
          </div>

          <div className="flex items-center gap-2">
            {identity?.c_address && (
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            )}
            <button
              type="button"
              onClick={openReceiveModal}
              aria-label="Show wallet QR code to receive tokens"
              className="inline-flex items-center gap-1.5 rounded-lg border border-turq/40 bg-turq/10 px-2.5 py-1.5 text-xs font-medium text-turq transition-colors hover:bg-turq/20"
            >
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Receive</span>
            </button>
            <button
              type="button"
              onClick={handleOpenTour}
              aria-label="Start wallet tour"
              title="Wallet tour"
              className="inline-flex items-center justify-center rounded-lg border border-hairline bg-elevated p-1.5 text-muted transition-colors hover:border-turq/50 hover:text-ink"
            >
              <HelpCircle className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => void lock()}
              aria-label="Lock wallet"
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 gap-6 px-4 pb-24 pt-6 sm:px-6 lg:pb-10">
        <aside
          aria-label="Primary wallet navigation"
          className="hidden w-52 shrink-0 flex-col gap-1 lg:flex"
        >
          {DESKTOP_NAV_ITEMS.map((item) => {
            const active =
              item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                data-tour={item.tourId}
                className={`flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "border border-turq/30 bg-slate-panel text-turq"
                    : "border border-transparent text-muted hover:bg-slate-panel/70 hover:text-ink"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {item.label}
                </span>
                {item.href === "/agents" && pendingCount > 0 && (
                  <span
                    data-testid="nav-pending-badge"
                    className="rounded-full bg-caution px-2 py-0.5 font-mono text-[11px] font-bold text-obsidian"
                  >
                    {pendingCount}
                  </span>
                )}
              </Link>
            );
          })}
        </aside>

        <main id="main-workspace" className="min-w-0 flex-1 space-y-5">
          {isFrozen && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/50 bg-danger/10 px-4 py-3 text-xs">
              <div className="flex items-center gap-2 text-danger">
                <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="font-semibold">
                  Your wallet is currently paused. Outgoing transfers and AI assistants are disabled.
                </span>
              </div>
              <button
                type="button"
                onClick={openFreezeModal}
                className="rounded-lg bg-danger px-3 py-1 font-semibold text-obsidian transition-opacity hover:opacity-90"
              >
                Unpause wallet
              </button>
            </div>
          )}

          {pendingCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-caution/50 bg-caution/10 px-4 py-3 text-xs">
              <div className="flex items-center gap-2 text-caution">
                <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="font-semibold">
                  {pendingCount} AI assistant request{pendingCount === 1 ? "" : "s"} waiting for your confirmation
                </span>
              </div>
              <Link
                href="/agents"
                className="rounded-lg bg-caution px-3 py-1 font-semibold text-obsidian transition-opacity hover:opacity-90"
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
                  ? "border-danger/50 bg-danger/10 text-danger"
                  : bannerNotice.kind === "success"
                    ? "border-turq/40 bg-turq/10 text-turq"
                    : "border-caution/40 bg-caution/10 text-caution"
              }`}
            >
              <span>{bannerNotice.text}</span>
              <button
                type="button"
                onClick={clearNotice}
                aria-label="Dismiss notification"
                className="rounded p-1 hover:bg-obsidian/40"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {children}
        </main>
      </div>

      <nav
        aria-label="Mobile wallet navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-hairline bg-slate-panel/95 py-1.5 backdrop-blur-xs lg:hidden"
      >
        {MOBILE_NAV_ITEMS.map((item) => {
          const active =
            item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`relative flex flex-col items-center gap-0.5 py-1 text-[10px] font-medium ${
                active ? "text-turq" : "text-muted"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
              {item.href === "/agents" && pendingCount > 0 && (
                <span className="absolute right-3 top-0.5 rounded-full bg-caution px-1.5 font-mono text-[9px] font-bold text-obsidian">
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
