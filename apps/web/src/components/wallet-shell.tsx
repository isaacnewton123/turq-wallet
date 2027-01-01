"use client";

import { AddressPill } from "@turq/wallet-ui/address-pill";
import { BrandLogo } from "@turq/wallet-ui/brand-logo";
import { useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import { ThemeToggle } from "@turq/wallet-ui/theme-toggle";
import {
  WalletShell as SharedWalletShell,
  type WalletShellLazyComponents,
} from "@turq/wallet-ui/wallet-shell";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";

const FullPauseApprovalView = dynamic(
  () => import("@turq/wallet-ui/full-approval-screen").then((m) => m.FullPauseApprovalView),
  { ssr: false },
);
const FullTxApprovalView = dynamic(
  () => import("@turq/wallet-ui/full-approval-screen").then((m) => m.FullTxApprovalView),
  { ssr: false },
);
const OnboardingStudio = dynamic(
  () => import("@turq/wallet-ui/onboarding-studio").then((m) => m.OnboardingStudio),
  { ssr: false },
);
const ReceiveModal = dynamic(
  () => import("@turq/wallet-ui/receive-modal").then((m) => m.ReceiveModal),
  { ssr: false },
);
const WalletTour = dynamic(() => import("@turq/wallet-ui/wallet-tour").then((m) => m.WalletTour), {
  ssr: false,
});

const WEB_LAZY_COMPONENTS: WalletShellLazyComponents = {
  FullPauseApprovalView,
  FullTxApprovalView,
  OnboardingStudio,
  ReceiveModal,
  WalletTour,
};

export function WalletShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const { identity } = useWalletAuth();

  if (pathname.startsWith("/agent-setup")) {
    return (
      <div className="flex min-h-dvh flex-col bg-surface text-ink">
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
          <div className="mx-auto flex min-h-16 max-w-[1040px] min-w-0 items-center justify-between gap-1.5 px-2.5 py-2 sm:gap-3 sm:px-6">
            <Link href="/" className="min-w-0 shrink-0">
              <BrandLogo size={28} subtitle="Assistant Setup" alwaysShowSubtitle />
            </Link>
            <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
              {identity?.c_address && (
                <AddressPill
                  address={identity.c_address}
                  labelPrefix="Wallet address"
                  panelPlacement="popover"
                  className="hidden sm:inline-flex"
                />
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
    <SharedWalletShell isFullScreenRoute={isFullScreenReviewRoute} components={WEB_LAZY_COMPONENTS}>
      {children}
    </SharedWalletShell>
  );
}
