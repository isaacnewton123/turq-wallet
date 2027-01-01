"use client";

import {
  AlertOctagon,
  ChevronDown,
  ExternalLink,
  Globe,
  HelpCircle,
  Lock,
  Maximize2,
  QrCode,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../context/wallet-context";
import { bindPopoverFallbackPositioning, hideNativePopover } from "../lib/popover-position";
import { CopyButton } from "./copy-button";
import { SegmentedControl } from "./segmented-control";
import { TestnetBadge } from "./testnet-badge";
import { THEME_OPTIONS, useTurqTheme } from "./theme-toggle";

export function AccountMenu() {
  const navigation = usePlatformNavigation();
  const { extension, services } = usePlatformServices();
  const { pathname, fullPath, push, Link } = navigation;
  const { surface, isCompact, identity } = useWalletAuth();
  const { accountInfo } = useWalletData();
  const { openReceiveModal, openFreezeModal, startTour, lock, announceNotice } = useWalletActions();
  const { theme, preference, systemTheme, setTheme } = useTurqTheme();
  const { stroops } = services;

  const popoverBaseId = useId();
  const themeGroupName = useId();
  const triggerId = `${popoverBaseId}-trigger`;
  const popoverId = `${popoverBaseId}-popover`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const hasIdentity = Boolean(identity);

  useEffect(() => {
    if (!hasIdentity) return;
    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (!popover || !trigger) return;
    return bindPopoverFallbackPositioning({
      popover,
      trigger,
      onOpenChange: setOpen,
    });
  }, [hasIdentity]);

  const close = useCallback((options?: { restoreFocus?: boolean }) => {
    hideNativePopover(popoverRef.current, options?.restoreFocus ? triggerRef.current : null);
  }, []);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const isDark = theme === "dark";
  const avatarInitials = identity.c_address.slice(-2);

  const handleOpenTour = () => {
    close({ restoreFocus: true });
    if (pathname !== "/") {
      push("/");
    }
    startTour();
  };

  return (
    <div>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        popoverTarget={popoverId}
        aria-controls={popoverId}
        aria-expanded={open}
        data-testid="account-menu-trigger"
        className={`turq-account-menu-trigger inline-flex min-w-0 items-center rounded-full border border-hairline bg-well text-xs font-medium leading-snug text-ink transition-colors duration-150 hover:border-primary/40 hover:bg-container-high ${
          isCompact
            ? "min-h-8 gap-1.5 py-0.5 pl-1 pr-2"
            : "min-h-10 max-w-[calc(100dvw-8.5rem)] gap-2 py-1 pl-1.5 pr-3"
        }`}
      >
        <span
          aria-hidden="true"
          className={`relative flex shrink-0 items-center justify-center rounded-full bg-secondary-container font-semibold tracking-tight text-on-secondary-container ${
            isCompact ? "h-6 w-6 text-2xs" : "h-7 w-7 text-caption"
          }`}
        >
          <span translate="no">{avatarInitials}</span>
          <span
            aria-hidden="true"
            className={`turq-status-dot-overlay absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--surface-well)] ${
              isCompact ? "h-2 w-2" : "h-2.5 w-2.5"
            } ${isFrozen ? "turq-status-dot-accent bg-danger" : "turq-status-dot bg-success"}`}
          />
        </span>
        <span
          className={`min-w-0 truncate font-medium text-ink ${isCompact ? "text-caption" : "text-xs"}`}
        >
          Main Wallet
        </span>
        <span className="sr-only">{` ${stroops.ACCOUNT_MENU_SR_LABEL}`}</span>
        <ChevronDown
          className={`shrink-0 text-muted motion-safe:transition-transform motion-safe:duration-150 ${
            isCompact ? "h-3 w-3" : "h-3.5 w-3.5"
          } ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role="region"
        aria-labelledby={triggerId}
        data-testid="account-menu-dropdown"
        className={`turq-disclosure-popover turq-account-menu-popover turq-scroll surface-sheet max-h-[calc(100dvh-4.5rem)] overflow-y-auto p-2 text-ink ${
          isCompact
            ? "w-64 max-w-[calc(100dvw-1.5rem)] shadow-none"
            : "w-72 max-w-[calc(100dvw-2rem)]"
        }`}
      >
        <div className="mb-1 rounded-2xl bg-well p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">Main Wallet</span>
            {isFrozen ? (
              <span className="turq-pill-badge inline-flex items-center gap-1 rounded-full bg-danger-container px-2 py-0.5 text-2xs font-semibold text-on-danger-container">
                <span
                  aria-hidden="true"
                  className="turq-status-dot-accent h-1.5 w-1.5 rounded-full bg-danger"
                />
                Paused
              </span>
            ) : (
              <TestnetBadge
                tone="accent"
                data-testid="account-menu-testnet-badge"
                className="px-2 py-0.5 text-2xs"
              />
            )}
          </div>

          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-muted" translate="no">
              {stroops.truncateStrKey(identity.c_address, isCompact ? 5 : 6, isCompact ? 4 : 6)}
            </span>
            <div className="flex items-center gap-1.5">
              <a
                href={stroops.stellarExpertContractUrl(identity.c_address)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => close({ restoreFocus: true })}
                className="inline-flex items-center gap-1 rounded-full bg-card px-2 py-1 text-caption font-semibold text-primary transition-colors duration-150 hover:bg-container-high"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span>Explorer</span>
                <span className="sr-only">{" for smart account on StellarExpert"}</span>
              </a>
              <CopyButton
                text={identity.c_address}
                data-testid="account-menu-copy"
                label="Copy"
                copiedLabel="Copied"
                errorLabel="Copy failed"
                srOnlyLabel={` wallet address ${identity.c_address}`}
                iconClassName="h-3 w-3"
                idleIconClassName="text-muted"
                copiedIconClassName="text-success"
                errorIconClassName="text-danger"
                errorClassName="text-danger"
                onCopySuccess={() =>
                  announceNotice("success", "Wallet address copied.", { durationMs: 2400 })
                }
                onCopyError={() =>
                  announceNotice(
                    "error",
                    "Could not copy wallet address. Select and copy it manually.",
                  )
                }
                className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              />
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="menu-receive-qr"
          onClick={() => {
            close({ restoreFocus: true });
            openReceiveModal();
          }}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
        >
          <QrCode className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Receive QR code</span>
        </button>

        {extension?.openFullTab && surface !== "tab" && (
          <button
            type="button"
            data-testid="menu-open-full-tab"
            onClick={() => {
              close({ restoreFocus: true });
              void extension.openFullTab?.(fullPath);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
          >
            <Maximize2 className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Open full view</span>
          </button>
        )}

        {extension?.connectedSites && (
          <button
            type="button"
            data-testid="menu-connected-sites"
            onClick={() => {
              close({ restoreFocus: true });
              push("/settings?section=sites");
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
          >
            <Globe className="h-4 w-4 text-muted" aria-hidden="true" />
            <span>Connected websites</span>
          </button>
        )}

        <div className="space-y-1.5 rounded-xl px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink">
            <span>Appearance</span>
            <span className="text-caption text-muted">
              {preference === "system" ? `Auto (${systemTheme})` : isDark ? "Dark" : "Light"}
            </span>
          </div>
          <SegmentedControl
            variant="radio"
            name={themeGroupName}
            legend="Appearance theme"
            className="grid w-full grid-cols-3 gap-0.5 rounded-full p-0.5"
            itemClassName="flex items-center justify-center px-2 py-1 text-caption font-semibold"
            items={THEME_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
              checked: preference === opt.value,
              dataTestId: `menu-theme-option-${opt.value}`,
              inputAriaLabel:
                opt.value === "system" ? `System (Currently ${systemTheme})` : opt.label,
              onChange: () => setTheme(opt.value),
            }))}
          />
        </div>

        <Link
          href="/audit"
          data-testid="menu-upgrade-link"
          onClick={() => close({ restoreFocus: true })}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
        >
          <ShieldCheck className="h-4 w-4 text-muted" aria-hidden="true" />
          <span>Safety Check &amp; Upgrade</span>
        </Link>

        <button
          type="button"
          data-testid="menu-wallet-tour"
          onClick={handleOpenTour}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
        >
          <HelpCircle className="h-4 w-4 text-muted" aria-hidden="true" />
          <span>Wallet tour</span>
        </button>

        <Link
          href="/settings"
          data-testid="menu-settings-link"
          onClick={() => close({ restoreFocus: true })}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
        >
          <Settings className="h-4 w-4 text-muted" aria-hidden="true" />
          <span>Settings</span>
        </Link>

        <div className="my-1 border-t border-hairline" />

        <button
          type="button"
          data-testid="menu-emergency-pause"
          onClick={() => {
            close({ restoreFocus: true });
            openFreezeModal();
          }}
          className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition-colors duration-150 hover:bg-well ${
            isFrozen ? "text-primary" : "text-danger"
          }`}
        >
          <AlertOctagon className="h-4 w-4" aria-hidden="true" />
          <span>{isFrozen ? "Unpause wallet" : "Emergency pause"}</span>
        </button>

        <button
          type="button"
          data-testid="menu-lock-wallet"
          onClick={() => {
            close({ restoreFocus: true });
            void lock();
          }}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-muted transition-colors duration-150 hover:bg-well hover:text-ink"
        >
          <Lock className="h-4 w-4" aria-hidden="true" />
          <span>Lock wallet</span>
        </button>
      </div>
    </div>
  );
}
