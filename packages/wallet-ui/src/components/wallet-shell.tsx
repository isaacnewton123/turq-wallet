"use client";

import { AlertOctagon, Bot, Compass, Home, QrCode, Send } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { usePlatformNavigation } from "../context/platform-adapter";
import {
  useWalletActions,
  useWalletAuth,
  useWalletData,
  useWalletUi,
} from "../context/wallet-context";
import { restoreFocus } from "../lib/dialog-focus";
import { AccountMenu } from "./account-menu";
import { BrandLogo } from "./brand-logo";
import { SegmentedControl } from "./segmented-control";
import { StatusBanner } from "./status-banner";
import { UnlockScreen } from "./unlock-screen";

const DefaultFullPauseApprovalView = lazy(() =>
  import("./full-approval-screen").then((m) => ({ default: m.FullPauseApprovalView })),
);
const DefaultFullTxApprovalView = lazy(() =>
  import("./full-approval-screen").then((m) => ({ default: m.FullTxApprovalView })),
);
const DefaultOnboardingStudio = lazy(() =>
  import("./onboarding-studio").then((m) => ({ default: m.OnboardingStudio })),
);
const DefaultReceiveModal = lazy(() =>
  import("./receive-modal").then((m) => ({ default: m.ReceiveModal })),
);
const DefaultWalletTour = lazy(() =>
  import("./wallet-tour").then((m) => ({ default: m.WalletTour })),
);

export interface WalletShellLazyComponents {
  FullPauseApprovalView: ComponentType;
  FullTxApprovalView: ComponentType;
  OnboardingStudio: ComponentType;
  ReceiveModal: ComponentType;
  WalletTour: ComponentType;
}

const NAV_ITEMS = [
  { href: "/", label: "Wallet", icon: Home, tourId: undefined },
  { href: "/send", label: "Send", icon: Send, tourId: undefined },
  { href: "/explore", label: "Apps", icon: Compass, tourId: "nav-explore" },
  { href: "/agents", label: "Assistants", icon: Bot, tourId: "nav-agents" },
];

export interface WalletShellProps {
  children: ReactNode;
  isFullScreenRoute?: boolean;
  headerActions?: ReactNode;
  components?: Partial<WalletShellLazyComponents>;
}

function FullActionModalHost({
  FullTxApprovalView,
  FullPauseApprovalView,
}: {
  FullTxApprovalView: ComponentType;
  FullPauseApprovalView: ComponentType;
}) {
  const { modalTarget, freezeModalOpen } = useWalletUi();
  return (
    <Suspense fallback={null}>
      {modalTarget?.mode === "user" && <FullTxApprovalView />}
      {freezeModalOpen && <FullPauseApprovalView />}
    </Suspense>
  );
}

function FullActionHidingContainer({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const { modalTarget, freezeModalOpen } = useWalletUi();
  const { consumeFullActionTrigger } = useWalletActions();
  const showingFullAction = modalTarget?.mode === "user" || freezeModalOpen;
  const wasShowingFullActionRef = useRef(showingFullAction);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wasShowing = wasShowingFullActionRef.current;
    wasShowingFullActionRef.current = showingFullAction;
    if (!wasShowing || showingFullAction) return;

    const doc =
      containerRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const trigger = consumeFullActionTrigger?.() ?? null;
    if (!doc) return;

    restoreFocus(trigger, doc);
  }, [consumeFullActionTrigger, showingFullAction]);

  return (
    <div
      ref={containerRef}
      hidden={showingFullAction}
      aria-hidden={showingFullAction || undefined}
      className={className}
    >
      {children}
    </div>
  );
}

function ShellMain({ className, children }: { className: string; children: ReactNode }) {
  const { modalTarget, freezeModalOpen } = useWalletUi();
  const showingFullAction = modalTarget?.mode === "user" || freezeModalOpen;
  return (
    <main id={showingFullAction ? undefined : "main-workspace"} tabIndex={-1} className={className}>
      {children}
    </main>
  );
}

function OverlayModalHost({
  ReceiveModal,
  WalletTour,
}: {
  ReceiveModal: ComponentType;
  WalletTour: ComponentType;
}) {
  const { receiveModalOpen, tourOpen } = useWalletUi();
  return (
    <Suspense fallback={null}>
      {receiveModalOpen && <ReceiveModal />}
      {tourOpen && <WalletTour />}
    </Suspense>
  );
}

function NavPendingBadge({ variant }: { variant: "desktop" | "mobile" }) {
  const { pendingCount } = useWalletData();
  if (pendingCount <= 0) return null;
  if (variant === "desktop") {
    return (
      <span
        data-testid="nav-pending-badge"
        className="inline-flex min-h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-2xs font-semibold tabular-nums text-on-primary"
      >
        {pendingCount}
      </span>
    );
  }
  return (
    <span className="absolute right-2.5 top-0.5 inline-flex min-h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-3xs font-bold text-on-primary sm:right-3 sm:top-1">
      {pendingCount}
    </span>
  );
}

function ShellReceiveButton() {
  const { isCompact } = useWalletAuth();
  const { openReceiveModal } = useWalletActions();

  return (
    <button
      type="button"
      data-testid="shell-receive-btn"
      onClick={openReceiveModal}
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-secondary-container font-semibold text-on-secondary-container transition-opacity duration-150 hover:opacity-90 ${
        isCompact
          ? "min-h-8 gap-1 px-2.5 py-1 text-caption"
          : "min-h-10 gap-1.5 px-3.5 py-1.5 text-xs"
      }`}
    >
      <QrCode
        className={isCompact ? "h-3.5 w-3.5 shrink-0" : "h-4 w-4 shrink-0"}
        aria-hidden="true"
      />
      <span>Receive</span>
      <span className="sr-only"> QR code</span>
    </button>
  );
}

function ShellStatusBanners() {
  const { Link } = usePlatformNavigation();
  const { accountInfo, pendingCount } = useWalletData();
  const { openFreezeModal } = useWalletActions();
  const isFrozen = accountInfo?.is_frozen ?? false;

  return (
    <>
      <StatusBanner
        tone="alert"
        className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-danger/30 bg-danger-container px-4 py-3 text-xs text-on-danger-container @md/wallet:flex-row @md/wallet:items-center @md/wallet:justify-between @md/wallet:gap-3 @md/wallet:px-5 @md/wallet:py-3.5"
      >
        {isFrozen ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2 @md/wallet:gap-2.5">
              <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 font-semibold wrap-anywhere">
                Wallet paused. Outgoing transfers and AI assistants are disabled.
              </span>
            </div>
            <button
              type="button"
              onClick={openFreezeModal}
              className="shrink-0 self-start rounded-full bg-danger px-3.5 py-1.5 font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 @md/wallet:self-auto @md/wallet:px-4"
            >
              Unpause wallet
            </button>
          </>
        ) : null}
      </StatusBanner>

      <StatusBanner
        tone="status"
        className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-caution/30 bg-card px-4 py-3 text-xs @md/wallet:flex-row @md/wallet:items-center @md/wallet:justify-between @md/wallet:gap-3 @md/wallet:px-5 @md/wallet:py-3.5"
      >
        {pendingCount > 0 ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2 text-caution @md/wallet:gap-2.5">
              <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 font-semibold wrap-anywhere">
                {pendingCount} AI assistant request{pendingCount === 1 ? "" : "s"} waiting for your
                confirmation
              </span>
            </div>
            <Link
              href="/agents"
              className="shrink-0 self-start rounded-full bg-primary px-3.5 py-1.5 font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @md/wallet:self-auto @md/wallet:px-4"
            >
              Review
            </Link>
          </>
        ) : null}
      </StatusBanner>
    </>
  );
}

export function WalletShell({
  children,
  isFullScreenRoute = false,
  headerActions,
  components,
}: WalletShellProps) {
  const navigation = usePlatformNavigation();
  const { surface, isCompact, status, onboardingCompletePending } = useWalletAuth();

  const FullPauseApprovalView = components?.FullPauseApprovalView ?? DefaultFullPauseApprovalView;
  const FullTxApprovalView = components?.FullTxApprovalView ?? DefaultFullTxApprovalView;
  const OnboardingStudio = components?.OnboardingStudio ?? DefaultOnboardingStudio;
  const ReceiveModal = components?.ReceiveModal ?? DefaultReceiveModal;
  const WalletTour = components?.WalletTour ?? DefaultWalletTour;

  const Link = navigation.Link;
  const pathname = navigation.pathname;

  if (isFullScreenRoute) {
    return (
      <>
        <FullActionModalHost
          FullTxApprovalView={FullTxApprovalView}
          FullPauseApprovalView={FullPauseApprovalView}
        />
        <FullActionHidingContainer>{children}</FullActionHidingContainer>
      </>
    );
  }

  if (status === "loading") {
    return (
      <main
        id="main-workspace"
        tabIndex={-1}
        className={`flex items-center justify-center bg-surface text-ink ${
          surface === "popup" ? "h-[600px]" : "min-h-dvh"
        }`}
      >
        <div className="surface-sheet px-6 py-4 text-sm text-muted">Loading your wallet…</div>
      </main>
    );
  }

  if (status === "no_vault" || onboardingCompletePending) {
    return (
      <Suspense fallback={null}>
        <OnboardingStudio />
      </Suspense>
    );
  }

  if (status === "locked") {
    return <UnlockScreen />;
  }

  return (
    <>
      <FullActionModalHost
        FullTxApprovalView={FullTxApprovalView}
        FullPauseApprovalView={FullPauseApprovalView}
      />

      <FullActionHidingContainer
        className={`flex flex-col bg-surface text-ink ${
          surface === "popup" ? "h-[600px] overflow-hidden" : "min-h-dvh"
        }`}
      >
        <header className="sticky top-0 z-30 shrink-0 border-b border-hairline bg-surface">
          <div
            className={`mx-auto flex w-full min-w-0 items-center justify-between gap-2 sm:gap-3 ${
              isCompact ? "min-h-14 px-3.5 py-1.5" : "min-h-16 max-w-[1040px] px-4 py-2 sm:px-6"
            }`}
          >
            <Link href="/" className="shrink-0">
              <BrandLogo size={isCompact ? 24 : 28} />
            </Link>

            {!isCompact && (
              <SegmentedControl
                variant="nav"
                ariaLabel="Primary wallet navigation"
                LinkComponent={Link}
                className="hidden gap-0.5 rounded-full p-1 md:flex"
                itemClassName="inline-flex items-center gap-1.5 whitespace-nowrap px-4 py-1.5 text-[0.8125rem] font-semibold ease-out"
                items={NAV_ITEMS.map((item) => {
                  const active =
                    item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                  return {
                    key: item.href,
                    href: item.href,
                    dataTour: item.tourId,
                    active,
                    label: (
                      <>
                        <span>{item.label}</span>
                        {item.href === "/agents" && <NavPendingBadge variant="desktop" />}
                      </>
                    ),
                  };
                })}
              />
            )}

            <div className="flex min-w-0 items-center gap-1.5">
              <ShellReceiveButton />
              {headerActions}
              <AccountMenu />
            </div>
          </div>
        </header>

        <ShellMain
          className={`@container/wallet mx-auto flex w-full min-w-0 flex-1 flex-col ${
            surface === "popup"
              ? "turq-scroll gap-4 overflow-y-auto px-3.5 pb-4 pt-4"
              : isCompact
                ? "gap-4 px-3.5 pb-20 pt-4"
                : "max-w-[960px] gap-6 px-4 pb-24 pt-7 sm:px-6 md:pb-14"
          }`}
        >
          <ShellStatusBanners />
          <div className="w-full min-w-0">{children}</div>
        </ShellMain>

        <nav
          aria-label={isCompact ? "Wallet navigation" : "Mobile wallet navigation"}
          className={`z-30 shrink-0 border-t border-hairline bg-card ${
            surface === "popup" ? "" : "fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]"
          } ${isCompact ? "" : "md:hidden"}`}
        >
          <div className="mx-auto grid min-h-14 max-w-md grid-cols-4 items-center px-1.5 py-1.5 sm:min-h-16 sm:px-2">
            {NAV_ITEMS.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-tour={item.tourId}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center justify-center gap-0.5 rounded-2xl py-1 text-2xs font-medium transition-colors duration-150 sm:gap-1 sm:py-1.5 sm:text-caption ${
                    active ? "text-primary" : "text-muted hover:text-ink"
                  }`}
                >
                  <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                  {item.href === "/agents" && <NavPendingBadge variant="mobile" />}
                </Link>
              );
            })}
          </div>
        </nav>

        <OverlayModalHost ReceiveModal={ReceiveModal} WalletTour={WalletTour} />
      </FullActionHidingContainer>
    </>
  );
}
