"use client";

import {
  AlertOctagon,
  ChevronDown,
  Eye,
  Globe,
  HelpCircle,
  KeyRound,
  Lock,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  TURQ_DOCS_URL,
  TURQ_EXTENSION_DOWNLOAD_URL,
  TURQ_LANDING_URL,
  TURQ_SUPPORT_EMAIL,
} from "@turq/wallet-core/stroops-format";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { restoreFocus } from "../../lib/dialog-focus";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useFocusTransition } from "../../lib/use-focus-transition";
import type { ConnectedSiteRecord } from "../../types";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors } from "../form-field";
import { InspectableAddress } from "../inspectable-address";
import { KeyRotationModal } from "../key-rotation-modal";
import { PasswordInput } from "../password-input";
import { RecoveryPhraseModal } from "../recovery-phrase-modal";
import { ResetWalletModal } from "../reset-wallet-modal";
import { ScrollableRegion } from "../scrollable-region";
import { SegmentedControl } from "../segmented-control";
import { TechDetails, TechDetailsList, TechDetailsRow } from "../tech-details";
import { THEME_OPTIONS, useTurqTheme } from "../theme-toggle";

const AUTO_LOCK_OPTIONS = [
  { minutes: 5, label: "5m" },
  { minutes: 15, label: "15m" },
  { minutes: 30, label: "30m" },
  { minutes: 60, label: "60m" },
] as const;

function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function SettingsView() {
  const navigation = usePlatformNavigation();
  const { Link } = navigation;
  const { extension, services } = usePlatformServices();
  const autoLockGroupName = useId();
  const themeGroupName = useId();
  const { surface, identity, autoLockMinutes, wasmVersion, factoryContractId, relayerGAddress } =
    useWalletAuth();
  const { accountInfo } = useWalletData();
  const {
    setAutoLockMinutes,
    lock,
    wipeVault,
    openFreezeModal,
    requestTxApproval,
    refreshEndpoints,
    refreshHealth,
    startTour,
    announceNotice,
  } = useWalletActions();

  const connectedSitesApi = extension?.connectedSites;
  const endpointsApi = extension?.endpoints;

  // Recovery phrase reveal
  const [revealPassphrase, setRevealPassphrase] = useState("");
  const [revealPassphraseDirty, setRevealPassphraseDirty] = useState(false);
  const [revealedMnemonic, setRevealedMnemonic] = useState<string | null>(null);

  // Per-transaction cap
  const formatEditableLimit = useCallback(
    (stroops: string | null | undefined): string => {
      if (!stroops) return "";
      try {
        if (BigInt(stroops.trim() || "0") <= 0n) return "";
        return services.stroops.formatStroopsExact(stroops);
      } catch {
        return "";
      }
    },
    [services.stroops],
  );
  const liveMaxPerTxStroops = accountInfo?.max_per_tx_stroops ?? null;
  const formattedLiveLimit = formatEditableLimit(liveMaxPerTxStroops);
  const hasActiveSpendingLimit = Boolean(formattedLiveLimit);
  const [maxPerTxDraft, setMaxPerTxDraft] = useState<{
    source: string;
    value: string;
  } | null>(null);
  const [maxPerTxDirty, setMaxPerTxDirty] = useState(false);
  const [limitBusy, setLimitBusy] = useState(false);
  const maxPerTxInput =
    maxPerTxDraft && maxPerTxDraft.source === formattedLiveLimit
      ? maxPerTxDraft.value
      : formattedLiveLimit;

  // Key rotation modal
  const [keyRotationOpen, setKeyRotationOpen] = useState(false);

  // Reset wallet confirmation
  const [confirmWipe, setConfirmWipe] = useState(false);

  type SettingsField = "maxPerTx";
  type RevealField = "revealPassphrase";
  type EndpointField = "apiUrl" | "rpcUrl";
  const { errors, setError, clearError } = useFormErrors<SettingsField>();
  const revealForm = useFormErrors<RevealField>();
  const endpointsForm = useFormErrors<EndpointField>();
  const maxPerTxRef = useRef<HTMLInputElement>(null);
  const revealPassphraseRef = useRef<HTMLInputElement>(null);
  const pendingRecoveryJumpRef = useRef(false);
  const connectedSitesHeadingRef = useRef<HTMLHeadingElement>(null);
  const disconnectSiteBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingSiteDisconnectFocusRef = useRef<
    | { mode: "single"; origin: string; index: number; triggerEl: HTMLButtonElement | null }
    | { mode: "all"; triggerEl: HTMLButtonElement | null }
    | null
  >(null);
  const apiUrlRef = useRef<HTMLInputElement>(null);
  const rpcUrlRef = useRef<HTMLInputElement>(null);

  // Extension-only connected sites & endpoint overrides
  const [sites, setSites] = useState<ConnectedSiteRecord[]>([]);
  const [apiUrlInput, setApiUrlInput] = useState(() => endpointsApi?.getCached().apiUrl ?? "");
  const [rpcUrlInput, setRpcUrlInput] = useState(() => endpointsApi?.getCached().rpcUrl ?? "");
  const [endpointBusy, setEndpointBusy] = useState(false);

  const { preference, systemTheme, setTheme } = useTurqTheme();

  useEffect(() => {
    if (!connectedSitesApi) return;
    let active = true;
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    void connectedSitesApi.list().then((list) => {
      if (active) setSites(list);
    });
    if (navigation.searchParams.get("section") === "sites") {
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        const prefersReducedMotion =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        document.getElementById("connected-sites")?.scrollIntoView({
          behavior: prefersReducedMotion ? "instant" : "smooth",
          block: "start",
        });
      }, 60);
    }
    return () => {
      active = false;
      if (scrollTimer !== null) {
        clearTimeout(scrollTimer);
      }
    };
  }, [connectedSitesApi, navigation.searchParams]);

  const isMnemonicRevealed = Boolean(revealedMnemonic);
  const { arm: armMnemonicFocus } = useFocusTransition({
    transitionKey: isMnemonicRevealed,
    requireArmed: true,
    resolveTarget: (revealed) => (revealed ? null : revealPassphraseRef.current),
  });

  const handleCloseRecoveryPhrase = useCallback(() => {
    armMnemonicFocus();
    setRevealedMnemonic(null);
  }, [armMnemonicFocus]);

  const handleViewRecoveryPhraseFromReset = useCallback(() => {
    pendingRecoveryJumpRef.current = true;
    setConfirmWipe(false);
  }, []);

  useEffect(() => {
    if (confirmWipe || !pendingRecoveryJumpRef.current) return;
    pendingRecoveryJumpRef.current = false;
    if (typeof document === "undefined") return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const heading = document.getElementById("settings-recovery-phrase-heading");
    if (heading && typeof heading.scrollIntoView === "function") {
      heading.scrollIntoView({
        behavior: prefersReducedMotion ? "instant" : "smooth",
        block: "start",
      });
    }
    restoreFocus(revealPassphraseRef.current, document);
  }, [confirmWipe]);

  useEffect(() => {
    const pending = pendingSiteDisconnectFocusRef.current;
    if (!pending || typeof document === "undefined") {
      return;
    }
    if (pending.mode === "single" && sites.some((s) => s.origin === pending.origin)) {
      return;
    }
    if (pending.mode === "all" && sites.length > 0) {
      return;
    }
    pendingSiteDisconnectFocusRef.current = null;
    const active = document.activeElement;
    const focusWasLostOrInTrigger =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      !active.isConnected ||
      (pending.triggerEl !== null && pending.triggerEl.contains(active));
    if (!focusWasLostOrInTrigger) {
      return;
    }
    let target: HTMLElement | null = connectedSitesHeadingRef.current;
    if (pending.mode === "single") {
      const nextSite = sites[pending.index] ?? sites[pending.index - 1];
      target =
        (nextSite ? (disconnectSiteBtnRefs.current.get(nextSite.origin) ?? null) : null) ??
        connectedSitesHeadingRef.current;
    }
    restoreFocus(target, document);
  }, [sites]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;

  const handleReplayTour = () => {
    startTour();
    navigation.push("/");
  };

  const handleExportMnemonic = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!revealPassphrase) {
      const msg = "Enter your password to view your recovery phrase.";
      revealForm.setError("revealPassphrase", msg);
      focusFirstInvalidField(
        ["revealPassphrase"],
        { revealPassphrase: msg },
        { revealPassphrase: revealPassphraseRef },
      );
      return;
    }
    revealForm.clearError("revealPassphrase");
    try {
      const phrase = await services.cryptoWorker.exportMnemonic(revealPassphrase);
      setRevealedMnemonic(phrase);
      setRevealPassphrase("");
    } catch (err) {
      const msg = services.formatActionableError(err);
      revealForm.setError("revealPassphrase", msg);
      focusFirstInvalidField(
        ["revealPassphrase"],
        { revealPassphrase: msg },
        { revealPassphrase: revealPassphraseRef },
      );
    }
  };

  const handleSetMaxPerTx = async (clear: boolean) => {
    if (limitBusy) return;
    let parsedStroops: bigint | null = null;
    if (clear) {
      clearError("maxPerTx");
    } else {
      try {
        parsedStroops = services.stroops.parseUserAmountToStroops(maxPerTxInput);
        clearError("maxPerTx");
      } catch (err) {
        const msg = services.formatActionableError(err);
        setError("maxPerTx", msg);
        focusFirstInvalidField(["maxPerTx"], { maxPerTx: msg }, { maxPerTx: maxPerTxRef });
        return;
      }
    }

    setLimitBusy(true);
    try {
      const stellarXdr = await services.loadStellarXdr();
      const scArg =
        parsedStroops === null
          ? stellarXdr.encodeTypedScVal("option_i128", "none")
          : stellarXdr.encodeTypedScVal("option_i128", parsedStroops.toString());
      const summary =
        parsedStroops === null
          ? "Remove per-transaction spending limit"
          : `Set per-transaction spending limit to ${services.stroops.formatFriendlyAmount(parsedStroops)} XLM`;

      await requestTxApproval({
        originLabel: "Spending limit",
        contractId: identity.c_address,
        method: "set_max_per_tx",
        args: [scArg],
        summary,
        balanceDeltaLabel: "Wallet safety rule",
      });
    } catch (err) {
      const msg = services.formatActionableError(err);
      setError("maxPerTx", msg);
      announceNotice("error", msg);
    } finally {
      setLimitBusy(false);
    }
  };

  const handleDisconnectSite = async (origin: string, triggerEl: HTMLButtonElement | null) => {
    if (!connectedSitesApi) return;
    const index = sites.findIndex((s) => s.origin === origin);
    pendingSiteDisconnectFocusRef.current = {
      mode: "single",
      origin,
      index: index >= 0 ? index : 0,
      triggerEl,
    };
    try {
      const next = await connectedSitesApi.disconnect(origin);
      setSites(next);
      announceNotice("info", `Disconnected ${origin}.`);
    } catch (err) {
      pendingSiteDisconnectFocusRef.current = null;
      throw err;
    }
  };

  const handleDisconnectAllSites = async (triggerEl: HTMLButtonElement | null) => {
    if (!connectedSitesApi) return;
    pendingSiteDisconnectFocusRef.current = {
      mode: "all",
      triggerEl,
    };
    try {
      await connectedSitesApi.disconnectAll();
      setSites([]);
      announceNotice("info", "Disconnected all websites.");
    } catch (err) {
      pendingSiteDisconnectFocusRef.current = null;
      throw err;
    }
  };

  const handleSaveEndpoints = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!endpointsApi || endpointBusy) return;

    const trimmedApiUrl = apiUrlInput.trim();
    const trimmedRpcUrl = rpcUrlInput.trim();
    const nextErrors: Partial<Record<EndpointField, string>> = {};

    if (!trimmedApiUrl) {
      nextErrors.apiUrl = "Enter a Turq Server API URL.";
    } else if (!isValidHttpUrl(trimmedApiUrl)) {
      nextErrors.apiUrl = "Turq Server API URL must start with http:// or https://.";
    }

    if (!trimmedRpcUrl) {
      nextErrors.rpcUrl = "Enter a Stellar network URL.";
    } else if (!isValidHttpUrl(trimmedRpcUrl)) {
      nextErrors.rpcUrl = "Stellar network URL must start with http:// or https://.";
    }

    if (Object.keys(nextErrors).length > 0) {
      endpointsForm.setErrors(nextErrors);
      focusFirstInvalidField(["apiUrl", "rpcUrl"], nextErrors, {
        apiUrl: apiUrlRef,
        rpcUrl: rpcUrlRef,
      });
      return;
    }

    endpointsForm.clearAllErrors();
    setEndpointBusy(true);
    try {
      const saved = await endpointsApi.save({
        apiUrl: trimmedApiUrl,
        rpcUrl: trimmedRpcUrl,
      });
      const [health] = await Promise.all([
        refreshHealth(saved.apiUrl, { throwOnError: true }),
        refreshEndpoints(),
      ]);
      announceNotice(
        "success",
        `Connected to ${saved.apiUrl} (Protocol ${health?.protocol_version ?? 30}).`,
      );
    } catch (err) {
      const rawMsg = services.formatActionableError(err);
      const field: EndpointField = /\brpc\b/i.test(rawMsg) ? "rpcUrl" : "apiUrl";
      const msg = `Endpoint check failed: ${rawMsg}`;
      const nextErr: Partial<Record<EndpointField, string>> = { [field]: msg };
      endpointsForm.setErrors(nextErr);
      focusFirstInvalidField(["apiUrl", "rpcUrl"], nextErr, {
        apiUrl: apiUrlRef,
        rpcUrl: rpcUrlRef,
      });
      announceNotice("error", msg);
    } finally {
      setEndpointBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[580px] space-y-4 @sm/wallet:space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-ink @sm/wallet:text-display-sm">
          Settings &amp; Security
        </h1>
        <p className="mt-1 text-xs text-muted @sm/wallet:text-sm">
          {connectedSitesApi
            ? "Preferences, connected sites, spending limits, and recovery backup."
            : "Preferences, spending limits, recovery backup, and device controls."}
        </p>
      </div>

      {/* Preferences & Session */}
      <section className="surface-sheet space-y-3.5 p-4 @sm/wallet:space-y-4 @sm/wallet:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Appearance</h2>
            <p className="text-xs text-muted">
              {preference === "system"
                ? `System (Currently ${systemTheme})`
                : preference === "dark"
                  ? "Pure black dark"
                  : "Porcelain light"}
            </p>
          </div>
          <SegmentedControl
            variant="radio"
            name={themeGroupName}
            legend="Appearance theme"
            itemClassName="px-2.5 py-1 text-xs font-semibold @sm/wallet:px-3"
            items={THEME_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
              checked: preference === opt.value,
              dataTestId: `theme-option-${opt.value}`,
              inputAriaLabel:
                opt.value === "system" ? `System (Currently ${systemTheme})` : opt.label,
              onChange: () => setTheme(opt.value),
            }))}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5 @sm/wallet:pt-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Welcome tour</h2>
            <p className="text-xs text-muted">Replay the guided walkthrough.</p>
          </div>
          <button
            type="button"
            onClick={handleReplayTour}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-secondary-container px-3.5 py-1.5 text-xs font-semibold text-on-secondary-container transition-opacity duration-150 hover:opacity-90"
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Replay tour
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5 @sm/wallet:pt-4">
          <div>
            <h2 className="text-sm font-semibold text-ink">Auto-lock</h2>
            <p className="text-xs text-muted">Lock automatically when inactive.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              variant="radio"
              name={autoLockGroupName}
              legend="Auto-lock timer"
              itemClassName="px-2.5 py-1 text-xs font-semibold @sm/wallet:px-3"
              items={AUTO_LOCK_OPTIONS.map((opt) => ({
                value: opt.minutes,
                label: opt.label,
                checked: autoLockMinutes === opt.minutes,
                onChange: () => void setAutoLockMinutes(opt.minutes),
              }))}
            />
            <button
              type="button"
              onClick={() => void lock()}
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5 @sm/wallet:pt-4">
          <div className="flex items-center gap-2.5">
            <AlertOctagon className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {isFrozen ? "Wallet is paused" : "Emergency pause"}
              </h2>
              <p className="text-xs text-muted">
                Block outgoing transfers and AI assistant requests.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openFreezeModal}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-opacity duration-150 hover:opacity-90 ${
              isFrozen
                ? "bg-primary text-on-primary"
                : "bg-danger-container text-on-danger-container"
            }`}
          >
            {isFrozen ? "Unpause wallet" : "Pause wallet"}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5 @sm/wallet:pt-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink">Safety Check &amp; Upgrade</h2>
              <p className="text-xs text-muted">
                Check an older Stellar account and move funds into your Turq wallet.
              </p>
            </div>
          </div>
          <Link
            href="/audit"
            data-testid="settings-upgrade-link"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-secondary-container px-3.5 py-1.5 text-xs font-semibold text-on-secondary-container transition-opacity duration-150 hover:opacity-90"
          >
            Check account
          </Link>
        </div>
      </section>

      {/* Connected Websites (Extension only) */}
      {connectedSitesApi && (
        <section id="connected-sites" className="surface-sheet space-y-3.5 p-4 @sm/wallet:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2
                ref={connectedSitesHeadingRef}
                tabIndex={-1}
                className="text-sm font-semibold text-ink @sm/wallet:text-base"
              >
                Connected websites
              </h2>
            </div>
            {sites.length > 0 && (
              <button
                type="button"
                onClick={(e) => void handleDisconnectAllSites(e.currentTarget)}
                className="rounded-full bg-danger-container px-3 py-1 text-caption font-semibold text-on-danger-container hover:opacity-90"
              >
                Disconnect all
              </button>
            )}
          </div>

          {sites.length === 0 ? (
            <p className="rounded-2xl bg-well p-3.5 text-xs text-muted">
              No websites connected yet. When you connect Turq to a website or app, it will appear
              here.
            </p>
          ) : (
            <ul
              role="list"
              className="m-0 list-none divide-y divide-hairline rounded-2xl bg-well p-0 px-3.5"
            >
              {sites.map((site) => (
                <li
                  key={site.origin}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate font-semibold text-ink"
                      translate={!site.appName ? "no" : undefined}
                    >
                      {site.appName || site.origin}
                    </p>
                    <p className="truncate font-mono text-caption text-muted" translate="no">
                      {site.origin}
                    </p>
                  </div>
                  <button
                    ref={(el) => {
                      if (el) {
                        disconnectSiteBtnRefs.current.set(site.origin, el);
                      } else {
                        disconnectSiteBtnRefs.current.delete(site.origin);
                      }
                    }}
                    type="button"
                    onClick={(e) => void handleDisconnectSite(site.origin, e.currentTarget)}
                    className="shrink-0 rounded-full bg-card px-3 py-1 text-caption font-semibold text-ink hover:bg-container-high"
                  >
                    Disconnect<span className="sr-only">{` ${site.appName || site.origin}`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* On-Chain Spending Limit */}
      <section className="surface-sheet space-y-3.5 p-4 @sm/wallet:space-y-4 @sm/wallet:p-6 @md/wallet:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2
              id="settings-spending-limit-heading"
              className="text-sm font-semibold text-ink @sm/wallet:text-base"
            >
              Per-transaction spending limit
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Cap the maximum XLM allowed in a single transaction directly on Stellar.
            </p>
          </div>
          <span className="turq-pill-badge rounded-full bg-secondary-container px-3 py-0.5 text-caption font-semibold tabular-nums text-on-secondary-container @sm/wallet:px-3.5 @sm/wallet:py-1 @sm/wallet:text-xs">
            {accountInfo?.max_per_tx_stroops
              ? `${services.stroops.formatFriendlyAmount(accountInfo.max_per_tx_stroops)} XLM limit`
              : "No limit set"}
          </span>
        </div>

        <form
          aria-labelledby="settings-spending-limit-heading"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void handleSetMaxPerTx(false);
          }}
        >
          <FormField
            id="max-pertx-input"
            label="Spending limit in XLM"
            error={errors.maxPerTx}
            required
            className="min-w-0 w-full"
          >
            {(props) => (
              <div className="mt-1.5 flex flex-col gap-2 @sm/wallet:flex-row @sm/wallet:flex-wrap @sm/wallet:items-center @sm/wallet:gap-2.5">
                <input
                  {...props}
                  {...NON_PROSE_INPUT_PROPS}
                  ref={maxPerTxRef}
                  name="maxPerTx"
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="done"
                  placeholder="250"
                  value={maxPerTxInput}
                  onChange={(e) => {
                    setMaxPerTxDraft({ source: formattedLiveLimit, value: e.target.value });
                    setMaxPerTxDirty(true);
                    clearError("maxPerTx");
                  }}
                  onBlur={() => {
                    if (!maxPerTxDirty) return;
                    try {
                      services.stroops.parseUserAmountToStroops(maxPerTxInput);
                      clearError("maxPerTx");
                    } catch (err) {
                      setError("maxPerTx", services.formatActionableError(err));
                    }
                  }}
                  className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2 font-mono text-xs tabular-nums text-ink placeholder:text-muted @sm/wallet:flex-1 @sm/wallet:px-4 @sm/wallet:py-2.5 ${
                    errors.maxPerTx ? "border-danger" : "border-input-border"
                  }`}
                />
                <button
                  type="submit"
                  disabled={limitBusy}
                  className="shrink-0 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 @sm/wallet:px-5 @sm/wallet:py-2.5"
                >
                  Set limit
                </button>
                {hasActiveSpendingLimit && (
                  <button
                    type="button"
                    disabled={limitBusy}
                    onClick={() => void handleSetMaxPerTx(true)}
                    className="shrink-0 rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50 @sm/wallet:py-2.5"
                  >
                    Remove limit
                  </button>
                )}
              </div>
            )}
          </FormField>
        </form>
      </section>

      {/* Recovery Phrase Backup */}
      <section className="surface-sheet space-y-3.5 p-4 @sm/wallet:space-y-4 @sm/wallet:p-6 @md/wallet:p-7">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2
            id="settings-recovery-phrase-heading"
            className="text-sm font-semibold text-ink @sm/wallet:text-base"
          >
            View recovery phrase
          </h2>
        </div>

        <form
          aria-labelledby="settings-recovery-phrase-heading"
          noValidate
          onSubmit={(e) => void handleExportMnemonic(e)}
        >
          <FormField
            id="reveal-passphrase"
            label="Wallet password"
            error={revealForm.errors.revealPassphrase}
            className="min-w-0 w-full"
          >
            {(props) => (
              <div className="mt-1.5 flex flex-col gap-2.5 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:gap-3">
                <PasswordInput
                  {...props}
                  ref={revealPassphraseRef}
                  name="current-password"
                  autoComplete="current-password"
                  enterKeyHint="done"
                  value={revealPassphrase}
                  onChange={(e) => {
                    setRevealPassphrase(e.target.value);
                    setRevealPassphraseDirty(true);
                    revealForm.clearError("revealPassphrase");
                  }}
                  onBlur={() => {
                    if (revealPassphraseDirty && !revealPassphrase) {
                      revealForm.setError(
                        "revealPassphrase",
                        "Enter your wallet password to view your recovery phrase.",
                      );
                    }
                  }}
                  placeholder="Enter password to view your 24 words"
                  required
                  wrapperClassName="min-w-0 w-full @sm/wallet:flex-1"
                  className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2 text-xs text-ink placeholder:text-muted @sm/wallet:pl-4 @sm/wallet:py-2.5 ${
                    revealForm.errors.revealPassphrase ? "border-danger" : "border-input-border"
                  }`}
                />
                <button
                  type="submit"
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:py-2.5"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  Show recovery phrase
                </button>
              </div>
            )}
          </FormField>
        </form>

        <RecoveryPhraseModal
          mnemonic={revealedMnemonic}
          onClose={handleCloseRecoveryPhrase}
          announceNotice={announceNotice}
        />
      </section>

      {/* Collapsible Advanced Cryptography & Key Rotation */}
      <TechDetails
        label={
          endpointsApi ? "Advanced network & key settings" : "Advanced cryptography & key settings"
        }
      >
        <div className="min-w-0 space-y-4 @sm/wallet:space-y-5">
          {endpointsApi && (
            <div className="space-y-3 rounded-2xl bg-card p-3.5">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 id="settings-network-endpoints-heading" className="font-semibold text-ink">
                  Network endpoints
                </h3>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setApiUrlInput(endpointsApi.defaults.prodApiUrl);
                    setRpcUrlInput(endpointsApi.defaults.testnetRpcUrl);
                    endpointsForm.clearAllErrors();
                  }}
                  className="rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink hover:bg-container-high"
                >
                  Stellar Testnet (<span translate="no">api.turqwallet.xyz</span>)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setApiUrlInput(endpointsApi.defaults.localApiUrl);
                    setRpcUrlInput(endpointsApi.defaults.testnetRpcUrl);
                    endpointsForm.clearAllErrors();
                  }}
                  className="rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink hover:bg-container-high"
                >
                  Local (<span translate="no">127.0.0.1:4000</span>)
                </button>
              </div>
              <form
                aria-labelledby="settings-network-endpoints-heading"
                noValidate
                onSubmit={(e) => void handleSaveEndpoints(e)}
                className="space-y-2.5"
              >
                <FormField
                  id="settings-api-url"
                  label="Turq Server API URL"
                  labelClassName="block text-caption font-medium text-muted"
                  error={endpointsForm.errors.apiUrl}
                >
                  {(props) => (
                    <input
                      {...props}
                      {...NON_PROSE_INPUT_PROPS}
                      ref={apiUrlRef}
                      name="apiUrl"
                      type="url"
                      inputMode="url"
                      value={apiUrlInput}
                      onChange={(e) => {
                        setApiUrlInput(e.target.value);
                        endpointsForm.clearError("apiUrl");
                      }}
                      enterKeyHint="next"
                      required
                      className={`mt-1 w-full rounded-xl border bg-well px-3 py-2 font-mono text-xs text-ink ${
                        endpointsForm.errors.apiUrl ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>
                <FormField
                  id="settings-rpc-url"
                  label="Soroban RPC URL"
                  labelClassName="block text-caption font-medium text-muted"
                  error={endpointsForm.errors.rpcUrl}
                >
                  {(props) => (
                    <input
                      {...props}
                      {...NON_PROSE_INPUT_PROPS}
                      ref={rpcUrlRef}
                      name="rpcUrl"
                      type="url"
                      inputMode="url"
                      value={rpcUrlInput}
                      onChange={(e) => {
                        setRpcUrlInput(e.target.value);
                        endpointsForm.clearError("rpcUrl");
                      }}
                      enterKeyHint="done"
                      required
                      className={`mt-1 w-full rounded-xl border bg-well px-3 py-2 font-mono text-xs text-ink ${
                        endpointsForm.errors.rpcUrl ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>
                <button
                  type="submit"
                  disabled={endpointBusy}
                  className={fluidButtonClassName(
                    "sm",
                    "rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
                  )}
                >
                  {endpointBusy ? "Checking…" : "Save & test"}
                </button>
              </form>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-semibold text-ink">
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              Two-stage post-quantum architecture
            </span>
            <span className="font-mono">WASM v{wasmVersion}</span>
          </div>

          <div className="grid grid-cols-1 gap-3 @md/wallet:grid-cols-2">
            <div className="min-w-0 space-y-1 rounded-2xl bg-card p-3.5 @sm/wallet:p-4">
              <p className="font-semibold text-primary">Stage 1: Your Account Signature</p>
              <p className="wrap-anywhere">
                Every transaction and approval is signed locally with FIPS 204 ML-DSA-65 and
                verified on-chain through Protocol 30 CAP-0087 (
                <code className="break-all font-mono" translate="no">
                  verify_sig_ml_dsa_65
                </code>
                ).
              </p>
            </div>
            <div className="min-w-0 space-y-1 rounded-2xl bg-card p-3.5 @sm/wallet:p-4">
              <p className="font-semibold text-ink">Stage 2: Sponsored Fee Relayer</p>
              <p className="wrap-anywhere">
                Outer Testnet fee sponsorship is paid by relayer{" "}
                <code className="break-all font-mono" translate="no">
                  {relayerGAddress ?? "relayer"}
                </code>
                , which holds zero authority over your wallet funds.
              </p>
            </div>
          </div>

          <div className="min-w-0 space-y-2 rounded-2xl bg-card p-3.5 @sm/wallet:p-4">
            <TechDetailsList layout="inline">
              <TechDetailsRow
                label="Smart Account (C…)"
                value={
                  <InspectableAddress
                    value={identity.c_address}
                    label="Smart Account address"
                    align="end"
                  />
                }
              />
              {factoryContractId && (
                <TechDetailsRow
                  label="TurqFactory"
                  value={
                    <InspectableAddress
                      value={factoryContractId}
                      label="TurqFactory contract address"
                      align="end"
                    />
                  }
                />
              )}
              <TechDetailsRow
                label="ML-DSA-65 PK SHA-256"
                value={identity.public_key_sha256_hex}
                code
                breakAll
              />
            </TechDetailsList>
            <details className="group/full-pk">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 touch-target-24 font-semibold text-primary hover:underline [&::-webkit-details-marker]:hidden">
                <span>View full 1,952-byte public key hex</span>
                <ChevronDown
                  className="h-3.5 w-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-150 group-open/full-pk:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ScrollableRegion
                as="pre"
                code
                id="full-public-key-hex"
                label="Full ML-DSA-65 public key hex"
                className="mt-2 max-h-32 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-well p-2.5 font-mono text-2xs text-muted"
              >
                {identity.public_key_hex}
              </ScrollableRegion>
            </details>
          </div>

          <div className="space-y-3 rounded-2xl bg-card p-3.5 @sm/wallet:p-4">
            <h3 id="settings-rotate-signer-heading" className="font-semibold text-ink">
              Rotate signing key
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              Create a new 24-word recovery phrase and automatically switch this browser to the new
              key after you confirm. Advanced raw public key rotation is also available inside.
            </p>
            <button
              type="button"
              data-testid="open-key-rotation-btn"
              onClick={() => setKeyRotationOpen(true)}
              className="rounded-full border border-caution/40 bg-well px-4 py-2 text-xs font-semibold text-caution transition-colors duration-150 hover:bg-container-high"
            >
              Rotate signing key
            </button>
          </div>
          <KeyRotationModal open={keyRotationOpen} onClose={() => setKeyRotationOpen(false)} />
        </div>
      </TechDetails>

      {/* Help & Support */}
      <section className="surface-sheet space-y-3 p-4 @sm/wallet:p-6 @md/wallet:p-7">
        <div>
          <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
            Help &amp; support
          </h2>
          {surface === "web" && (
            <p className="mt-0.5 text-xs text-muted">
              Get the browser extension, read documentation, or reach the Turq support team.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={TURQ_LANDING_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            turqwallet.xyz
          </a>
          {surface === "web" && (
            <a
              href={TURQ_EXTENSION_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full bg-well px-4 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            >
              Browser extension
            </a>
          )}
          <a
            href={TURQ_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            Documentation
          </a>
          <a
            href={`mailto:${TURQ_SUPPORT_EMAIL}`}
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-primary transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            {TURQ_SUPPORT_EMAIL}
          </a>
        </div>
      </section>

      {/* Remove Wallet from This Browser */}
      <section className="surface-sheet border-danger/30 p-4 @sm/wallet:p-6 @md/wallet:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-danger">Remove wallet from this browser</h2>
            <p className="mt-0.5 text-xs text-muted">
              Clears your encrypted wallet on this device. Make sure you saved your 24 recovery
              words first.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setConfirmWipe(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-danger-container px-4 py-2 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Remove wallet
          </button>
        </div>
        <ResetWalletModal
          open={confirmWipe}
          onClose={() => setConfirmWipe(false)}
          onConfirm={wipeVault}
          onViewRecoveryPhrase={handleViewRecoveryPhraseFromReset}
          title="Remove wallet from this browser?"
          confirmLabel="Confirm removal"
          busyLabel="Removing…"
          testId="settings-reset-modal"
          confirmTestId="confirm-wipe-vault-btn"
        />
      </section>
    </div>
  );
}
