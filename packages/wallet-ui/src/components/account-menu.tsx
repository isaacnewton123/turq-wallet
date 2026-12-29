"use client";

import {
  AlertOctagon,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Globe,
  HelpCircle,
  Lock,
  Maximize2,
  Moon,
  QrCode,
  Settings,
  Sun,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePlatformAdapter } from "../context/platform-adapter";
import { useWallet } from "../context/wallet-context";
import { useTurqTheme } from "./theme-toggle";

export function AccountMenu() {
  const { navigation, extension, services } = usePlatformAdapter();
  const { pathname, fullPath, push, Link } = navigation;
  const {
    surface,
    isCompact,
    identity,
    accountInfo,
    openReceiveModal,
    openFreezeModal,
    startTour,
    lock,
    announceNotice,
  } = useWallet();
  const { theme, toggleTheme } = useTurqTheme();
  const { stroops } = services;

  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const isDark = theme === "dark";
  const avatarInitials = identity.c_address.slice(-2);

  const handleCopyAddress = async () => {
    try {
      await navigator.clipboard.writeText(identity.c_address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      announceNotice("success", "Wallet address copied.", { durationMs: 2400 });
    } catch {
      // Clipboard API can fail in restricted browser contexts.
    }
  };

  const handleOpenTour = () => {
    setOpen(false);
    if (pathname !== "/") {
      push("/");
    }
    startTour();
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        data-testid="account-menu-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex min-w-0 items-center rounded-full border border-hairline bg-well text-xs font-medium text-ink transition-colors duration-150 hover:border-primary/40 hover:bg-container-high ${
          isCompact
            ? "h-8 gap-1.5 pl-1 pr-2"
            : "h-10 max-w-[calc(100vw-8.5rem)] gap-2 pl-1.5 pr-3"
        }`}
      >
        <span
          aria-hidden="true"
          className={`relative flex shrink-0 items-center justify-center rounded-full bg-secondary-container font-semibold tracking-tight text-on-secondary-container ${
            isCompact ? "h-6 w-6 text-[10px]" : "h-7 w-7 text-[11px]"
          }`}
        >
          <span translate="no">{avatarInitials}</span>
          <span
            aria-hidden="true"
            className={`absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--surface-well)] ${
              isCompact ? "h-2 w-2" : "h-2.5 w-2.5"
            } ${isFrozen ? "bg-danger" : "bg-success"}`}
          />
        </span>
        <span
          className={`min-w-0 truncate font-mono text-ink ${isCompact ? "text-[11px]" : "text-xs"}`}
          translate="no"
        >
          {stroops.formatAccountMenuLabel(identity.c_address)}
        </span>
        <span className="sr-only">{` ${stroops.ACCOUNT_MENU_SR_LABEL}`}</span>
        <ChevronDown
          className={`shrink-0 text-muted transition-transform duration-150 ${
            isCompact ? "h-3 w-3" : "h-3.5 w-3.5"
          } ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="account-menu-dropdown"
          className={`surface-sheet absolute right-0 z-50 p-2 ${
            isCompact
              ? "top-10 w-64 max-w-[calc(100vw-1.5rem)] shadow-none"
              : "top-12 w-72 max-w-[calc(100vw-2rem)]"
          }`}
        >
          <div className="mb-1 rounded-2xl bg-well p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Main Wallet</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  isFrozen
                    ? "bg-danger-container text-on-danger-container"
                    : "bg-secondary-container text-on-secondary-container"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${isFrozen ? "bg-danger" : "bg-success"}`}
                />
                {isFrozen ? "Paused" : "Testnet"}
              </span>
            </div>

            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="font-mono text-xs text-muted" translate="no">
                {stroops.truncateStrKey(
                  identity.c_address,
                  isCompact ? 5 : 6,
                  isCompact ? 4 : 6,
                )}
              </span>
              <div className="flex items-center gap-1.5">
                <a
                  href={stroops.stellarExpertContractUrl(identity.c_address)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpen(false)}
                  aria-label="View smart account on StellarExpert"
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2 py-1 text-[11px] font-semibold text-primary transition-colors duration-150 hover:bg-container-high"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  <span>Explorer</span>
                </a>
                <button
                  type="button"
                  data-testid="account-menu-copy"
                  onClick={() => void handleCopyAddress()}
                  aria-label={`Copy Wallet address ${identity.c_address}`}
                  className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-[11px] font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3 text-muted" aria-hidden="true" />
                  )}
                  <span>{copied ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            role="menuitem"
            data-testid="menu-receive-qr"
            onClick={() => {
              setOpen(false);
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
              role="menuitem"
              data-testid="menu-open-full-tab"
              onClick={() => {
                setOpen(false);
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
              role="menuitem"
              data-testid="menu-connected-sites"
              onClick={() => {
                setOpen(false);
                push("/settings?section=sites");
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
            >
              <Globe className="h-4 w-4 text-muted" aria-hidden="true" />
              <span>Connected websites</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            data-testid="menu-theme-toggle"
            onClick={toggleTheme}
            className="flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
          >
            <span className="inline-flex items-center gap-2.5">
              {isDark ? (
                <Sun className="h-4 w-4 text-primary" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 text-primary" aria-hidden="true" />
              )}
              <span>Appearance</span>
            </span>
            <span className="rounded-full bg-well px-2 py-0.5 text-[11px] text-muted">
              {isDark ? "Dark" : "Light"}
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-testid="menu-wallet-tour"
            onClick={handleOpenTour}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
          >
            <HelpCircle className="h-4 w-4 text-muted" aria-hidden="true" />
            <span>Wallet tour</span>
          </button>

          <Link
            href="/settings"
            role="menuitem"
            data-testid="menu-settings-link"
            onClick={() => setOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors duration-150 hover:bg-well"
          >
            <Settings className="h-4 w-4 text-muted" aria-hidden="true" />
            <span>Settings</span>
          </Link>

          <div className="my-1 border-t border-hairline" />

          <button
            type="button"
            role="menuitem"
            data-testid="menu-emergency-pause"
            onClick={() => {
              setOpen(false);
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
            role="menuitem"
            data-testid="menu-lock-wallet"
            onClick={() => {
              setOpen(false);
              void lock();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-muted transition-colors duration-150 hover:bg-well hover:text-ink"
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>Lock wallet</span>
          </button>
        </div>
      )}
    </div>
  );
}
