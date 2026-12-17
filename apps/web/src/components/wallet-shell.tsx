"use client";

import {
  AlertOctagon,
  Bot,
  Compass,
  LayoutGrid,
  Lock,
  Send,
  Settings,
  ShieldAlert,
  X,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AddressPill } from "@/components/address-pill";
import { ApprovalModal } from "@/components/approval-modal";
import { FreezeModal } from "@/components/freeze-modal";
import { OnboardingStudio } from "@/components/onboarding-studio";
import { UnlockScreen } from "@/components/unlock-screen";
import { useWallet } from "@/context/wallet-context";

const NAV_ITEMS = [
  { href: "/", label: "Portfolio", icon: LayoutGrid },
  { href: "/send", label: "Send & Sign", icon: Send },
  { href: "/explore", label: "Explore dApps", icon: Compass },
  { href: "/audit", label: "Quantum Audit", icon: ShieldAlert },
  { href: "/agents", label: "AI Agents", icon: Bot },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function WalletShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    status,
    identity,
    accountInfo,
    pendingCount,
    bannerNotice,
    clearNotice,
    lock,
    openFreezeModal,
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
                alt="Turq Wallet logo"
                width={26}
                height={26}
                className="rounded-md"
              />
              <span className="text-sm font-bold tracking-wide text-ink">TURQ CONNECT</span>
            </Link>
            <div className="flex items-center gap-2">
              <span className="rounded-full border border-turq/40 bg-turq/10 px-2.5 py-0.5 font-mono text-[11px] text-turq">
                Testnet · ML-DSA-65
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
      <div className="flex min-h-screen items-center justify-center bg-obsidian text-ink">
        <div className="rounded-xl border border-hairline bg-slate-panel px-6 py-4 text-sm text-muted">
          Initializing post-quantum WASM worker…
        </div>
      </div>
    );
  }

  if (status === "no_vault") {
    return <OnboardingStudio />;
  }

  if (status === "locked") {
    return <UnlockScreen />;
  }

  const isFrozen = accountInfo?.is_frozen ?? false;

  return (
    <div className="flex min-h-screen flex-col bg-obsidian text-ink">
      <header className="sticky top-0 z-30 border-b border-hairline bg-slate-panel/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/" className="flex items-center gap-2.5">
              <Image
                src="/brand/dark-mode-logo.png"
                alt="Turq Wallet logo"
                width={28}
                height={28}
                className="rounded-md border border-turq/30"
              />
              <span className="text-sm font-bold tracking-wider text-ink">TURQ WALLET</span>
            </Link>
            <span className="hidden rounded-full border border-turq/40 bg-turq/10 px-2.5 py-0.5 font-mono text-[11px] text-turq sm:inline-block">
              Stellar Testnet · P30
            </span>
          </div>

          <div className="flex items-center gap-2">
            {identity?.c_address && (
              <AddressPill address={identity.c_address} labelPrefix="Smart Account" />
            )}
            <button
              type="button"
              onClick={openFreezeModal}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                isFrozen
                  ? "border-danger bg-danger text-obsidian"
                  : "border-danger/40 bg-danger/10 text-danger hover:bg-danger/20"
              }`}
            >
              <AlertOctagon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">
                {isFrozen ? "Wallet Frozen" : "Emergency Freeze"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void lock()}
              aria-label="Lock quantum vault"
              className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-6 px-4 pb-20 pt-6 sm:px-6 lg:pb-10">
        <aside
          aria-label="Primary wallet navigation"
          className="hidden w-56 shrink-0 flex-col gap-1 lg:flex"
        >
          {NAV_ITEMS.map((item) => {
            const active =
              item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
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
          {pendingCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-caution/50 bg-caution/10 px-4 py-3 text-xs">
              <div className="flex items-center gap-2 text-caution">
                <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="font-semibold">
                  {pendingCount} AI Agent approval request{pendingCount === 1 ? "" : "s"} awaiting your ML-DSA-65 signature
                </span>
              </div>
              <Link
                href="/agents"
                className="rounded-md bg-caution px-3 py-1 font-semibold text-obsidian transition-opacity hover:opacity-90"
              >
                Review Queue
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
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-hairline bg-slate-panel/95 py-1.5 backdrop-blur-xs lg:hidden"
      >
        {NAV_ITEMS.map((item) => {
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
              <span className="truncate">{item.label.split(" ")[0]}</span>
              {item.href === "/agents" && pendingCount > 0 && (
                <span className="absolute right-2 top-0.5 rounded-full bg-caution px-1.5 font-mono text-[9px] font-bold text-obsidian">
                  {pendingCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <ApprovalModal />
      <FreezeModal />
    </div>
  );
}
