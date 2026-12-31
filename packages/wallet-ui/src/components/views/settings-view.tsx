"use client";

import {
  AlertOctagon,
  ChevronDown,
  Eye,
  EyeOff,
  Globe,
  HelpCircle,
  KeyRound,
  Lock,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { restoreFocus } from "../../lib/dialog-focus";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useFocusTransition } from "../../lib/use-focus-transition";
import type { ConnectedSiteRecord } from "../../types";
import { AddressPill } from "../address-pill";
import { CompactCheckbox } from "../compact-target";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors } from "../form-field";
import { PasswordInput } from "../password-input";
import { ScrollableRegion } from "../scrollable-region";
import { SegmentedControl } from "../segmented-control";
import { TechDetails } from "../tech-details";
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
  const maxPerTxInput =
    maxPerTxDraft && maxPerTxDraft.source === formattedLiveLimit
      ? maxPerTxDraft.value
      : formattedLiveLimit;

  // Key rotation (advanced)
  const [rotatePkHex, setRotatePkHex] = useState("");
  const [rotateAck, setRotateAck] = useState(false);

  // Reset wallet confirmation
  const [confirmWipe, setConfirmWipe] = useState(false);

  type SettingsField = "maxPerTx" | "rotatePkHex" | "rotateAck";
  type RevealField = "revealPassphrase";
  type EndpointField = "apiUrl" | "rpcUrl";
  const { errors, setError, setErrors, clearError } = useFormErrors<SettingsField>();
  const revealForm = useFormErrors<RevealField>();
  const endpointsForm = useFormErrors<EndpointField>();
  const maxPerTxRef = useRef<HTMLInputElement>(null);
  const rotatePkHexRef = useRef<HTMLInputElement>(null);
  const rotateAckRef = useRef<HTMLInputElement>(null);
  const revealPassphraseRef = useRef<HTMLInputElement>(null);
  const hideMnemonicBtnRef = useRef<HTMLButtonElement>(null);
  const removeWalletBtnRef = useRef<HTMLButtonElement>(null);
  const cancelWipeBtnRef = useRef<HTMLButtonElement>(null);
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
    resolveTarget: (revealed) =>
      revealed ? hideMnemonicBtnRef.current : revealPassphraseRef.current,
  });

  const { arm: armWipeFocus } = useFocusTransition({
    transitionKey: confirmWipe,
    requireArmed: true,
    resolveTarget: (confirming) =>
      confirming ? cancelWipeBtnRef.current : removeWalletBtnRef.current,
  });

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
      armMnemonicFocus();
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
    const stellarXdr = await services.loadStellarXdr();
    let scArg;
    let summary: string;
    if (clear) {
      clearError("maxPerTx");
      scArg = stellarXdr.encodeTypedScVal("option_i128", "none");
      summary = "Remove per-transaction spending limit";
    } else {
      try {
        const stroops = services.stroops.parseUserAmountToStroops(maxPerTxInput);
        clearError("maxPerTx");
        scArg = stellarXdr.encodeTypedScVal("option_i128", stroops.toString());
        summary = `Set per-transaction spending limit to ${services.stroops.formatFriendlyAmount(stroops)} XLM`;
      } catch (err) {
        const msg = services.formatActionableError(err);
        setError("maxPerTx", msg);
        focusFirstInvalidField(["maxPerTx"], { maxPerTx: msg }, { maxPerTx: maxPerTxRef });
        return;
      }
    }

    await requestTxApproval({
      originLabel: "Spending limit",
      contractId: identity.c_address,
      method: "set_max_per_tx",
      args: [scArg],
      summary,
      balanceDeltaLabel: "Wallet safety rule",
    });
  };

  const handleRotateSigner = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanHex = rotatePkHex.trim().replace(/^0x/i, "");
    const nextErrors: Partial<Record<SettingsField, string>> = {};
    if (!/^[0-9a-fA-F]{3904}$/.test(cleanHex)) {
      nextErrors.rotatePkHex = "Replacement public key must be 3,904 hex characters (1,952 bytes).";
    }
    if (!rotateAck) {
      nextErrors.rotateAck = "Confirm that you hold the recovery phrase for the replacement key.";
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors({
        ...(errors.maxPerTx ? { maxPerTx: errors.maxPerTx } : {}),
        ...nextErrors,
      });
      focusFirstInvalidField(["rotatePkHex", "rotateAck"], nextErrors, {
        rotatePkHex: rotatePkHexRef,
        rotateAck: rotateAckRef,
      });
      return;
    }
    clearError("rotatePkHex");
    clearError("rotateAck");

    const stellarXdr = await services.loadStellarXdr();
    const receipt = await requestTxApproval({
      originLabel: "Key rotation",
      contractId: identity.c_address,
      method: "rotate_signer",
      args: [stellarXdr.encodeTypedScVal("bytes", cleanHex)],
      summary: "Rotate account signing key",
      balanceDeltaLabel: "Signing key update",
      riskFlags: ["LARGE_AMOUNT"],
    });
    if (receipt) {
      setRotatePkHex("");
      setRotateAck(false);
      announceNotice("success", "Account signing key updated.");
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
                  ? "Deep slate dark"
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
            <div className="divide-y divide-hairline rounded-2xl bg-well px-3.5">
              {sites.map((site) => (
                <div
                  key={site.origin}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">{site.appName || site.origin}</p>
                    <p className="truncate font-mono text-caption text-muted">{site.origin}</p>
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
                    Disconnect
                  </button>
                </div>
              ))}
            </div>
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
          <span className="rounded-full bg-secondary-container px-3 py-0.5 text-caption font-semibold tabular-nums text-on-secondary-container @sm/wallet:px-3.5 @sm/wallet:py-1 @sm/wallet:text-xs">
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
          className="flex flex-col gap-2 @sm/wallet:flex-row @sm/wallet:flex-wrap @sm/wallet:items-start @sm/wallet:gap-2.5"
        >
          <FormField
            id="max-pertx-input"
            label="Spending limit in XLM"
            srOnlyLabel
            error={errors.maxPerTx}
            className="min-w-0 w-full @sm/wallet:flex-1"
          >
            {(props) => (
              <input
                {...props}
                {...NON_PROSE_INPUT_PROPS}
                ref={maxPerTxRef}
                name="maxPerTx"
                type="text"
                inputMode="decimal"
                enterKeyHint="done"
                placeholder="e.g. 250 XLM"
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
                className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2 font-mono text-xs tabular-nums text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-2.5 ${
                  errors.maxPerTx ? "border-danger" : "border-input-border"
                }`}
              />
            )}
          </FormField>
          <button
            type="submit"
            className="rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/wallet:px-5"
          >
            Set limit
          </button>
          {hasActiveSpendingLimit && (
            <button
              type="button"
              onClick={() => void handleSetMaxPerTx(true)}
              className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            >
              Remove limit
            </button>
          )}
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

        {revealedMnemonic ? (
          <div className="min-w-0 space-y-3 rounded-2xl border border-caution/40 bg-well p-3.5 @sm/wallet:p-4">
            <p className="break-words font-mono text-xs leading-relaxed text-ink" translate="no">
              {revealedMnemonic}
            </p>
            <button
              ref={hideMnemonicBtnRef}
              type="button"
              onClick={() => {
                armMnemonicFocus();
                setRevealedMnemonic(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-card px-4 py-1.5 text-xs font-semibold text-ink"
            >
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              Hide recovery phrase
            </button>
          </div>
        ) : (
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
                    className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2 text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-2.5 ${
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
        )}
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
                <p id="settings-network-endpoints-heading" className="font-semibold text-ink">
                  Network endpoints
                </p>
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
                  Stellar Testnet (api.turqwallet.xyz)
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
                  Local (127.0.0.1:4000)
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
                <code className="break-all font-mono">verify_sig_ml_dsa_65</code>).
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted">Smart Account (C…)</span>
              <AddressPill address={identity.c_address} />
            </div>
            {factoryContractId && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted">TurqFactory</span>
                <AddressPill address={factoryContractId} labelPrefix="TurqFactory" />
              </div>
            )}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <span className="shrink-0 text-muted">ML-DSA-65 PK SHA-256</span>
              <code className="min-w-0 break-all font-mono text-ink" translate="no">
                {identity.public_key_sha256_hex}
              </code>
            </div>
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

          <form
            aria-labelledby="settings-rotate-signer-heading"
            noValidate
            onSubmit={(e) => void handleRotateSigner(e)}
            className="space-y-3 rounded-2xl bg-card p-3.5 @sm/wallet:p-4"
          >
            <p id="settings-rotate-signer-heading" className="font-semibold text-ink">
              Rotate ML-DSA-65 signing key
            </p>
            <p className="text-xs leading-relaxed text-muted">
              Replacing your signing key changes which key can approve transactions for this
              account. Once rotated, your old signing key immediately stops working. Pasting a raw
              3,904-character hex public key is intended for advanced recovery workflows where you
              have already generated and backed up a replacement key.
            </p>
            <FormField
              id="rotate-pk-hex"
              label="Replacement 1952-byte ML-DSA-65 public key hex"
              srOnlyLabel
              error={errors.rotatePkHex}
            >
              {(props) => (
                <input
                  {...props}
                  {...NON_PROSE_INPUT_PROPS}
                  ref={rotatePkHexRef}
                  name="rotatePkHex"
                  type="text"
                  value={rotatePkHex}
                  onChange={(e) => {
                    setRotatePkHex(e.target.value);
                    clearError("rotatePkHex");
                  }}
                  placeholder="3,904 hex chars (1,952 bytes)"
                  enterKeyHint="done"
                  className={`w-full rounded-xl border bg-well px-3 py-2 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:px-3.5 ${
                    errors.rotatePkHex ? "border-danger" : "border-input-border"
                  }`}
                />
              )}
            </FormField>
            <div className="space-y-1">
              <CompactCheckbox
                ref={rotateAckRef}
                id="rotate-ack"
                checked={rotateAck}
                aria-invalid={Boolean(errors.rotateAck)}
                aria-describedby={errors.rotateAck ? "rotate-ack-error" : undefined}
                onChange={(e) => {
                  setRotateAck(e.target.checked);
                  clearError("rotateAck");
                }}
                labelClassName="text-caption text-muted"
              >
                I hold the recovery phrase for this replacement key.
              </CompactCheckbox>
              {errors.rotateAck && (
                <p id="rotate-ack-error" className="text-xs font-medium text-danger">
                  {errors.rotateAck}
                </p>
              )}
            </div>
            <button
              type="submit"
              className="rounded-full border border-caution/40 bg-well px-4 py-2 text-xs font-semibold text-caution transition-colors duration-150 hover:bg-container-high"
            >
              Rotate signing key
            </button>
          </form>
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
            href="https://turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            turqwallet.xyz
          </a>
          {surface === "web" && (
            <a
              href="https://turqwallet.xyz/#extension"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full bg-well px-4 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            >
              Browser extension
            </a>
          )}
          <a
            href="https://docs.turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            Documentation
          </a>
          <a
            href="mailto:support@turqwallet.xyz"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-primary transition-colors duration-150 hover:bg-container-high @sm/wallet:px-4"
          >
            support@turqwallet.xyz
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
          {!confirmWipe ? (
            <button
              ref={removeWalletBtnRef}
              type="button"
              onClick={() => {
                armWipeFocus();
                setConfirmWipe(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-danger-container px-4 py-2 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove wallet
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="confirm-wipe-vault-btn"
                onClick={() => void wipeVault()}
                className="rounded-full bg-danger px-4 py-2 text-xs font-semibold text-on-danger"
              >
                Confirm removal
              </button>
              <button
                ref={cancelWipeBtnRef}
                type="button"
                onClick={() => {
                  armWipeFocus();
                  setConfirmWipe(false);
                }}
                className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink hover:bg-container-high"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
