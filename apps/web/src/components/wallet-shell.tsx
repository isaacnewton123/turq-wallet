"use client";

import {
  AddressPill,
  BrandLogo,
  ThemeToggle,
  WalletShell as SharedWalletShell,
  useWallet,
} from "@turq/wallet-ui";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function WalletShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const { identity } = useWallet();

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

  const isFullScreenReviewRoute =
    pathname.startsWith("/connect") ||
    pathname.startsWith("/sign") ||
    pathname.startsWith("/approve/") ||
    pathname.startsWith("/pair/");

  return (
    <SharedWalletShell isFullScreenRoute={isFullScreenReviewRoute} keepChildrenMounted>
      {children}
    </SharedWalletShell>
  );
}
