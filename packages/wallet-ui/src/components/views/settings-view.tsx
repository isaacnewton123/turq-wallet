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
import { useEffect, useId, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import type { ConnectedSiteRecord } from "../../types";
import { AddressPill } from "../address-pill";
import { CompactCheckbox } from "../compact-target";
import { FormField, focusFirstInvalidField, useFormErrors } from "../form-field";
import { PasswordInput } from "../password-input";
import { ScrollableRegion } from "../scrollable-region";
import { TechDetails } from "../tech-details";
import { useTurqTheme, type TurqThemePreference } from "../theme-toggle";

const THEME_OPTIONS: ReadonlyArray<{ value: TurqThemePreference; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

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
  const [revealedMnemonic, setRevealedMnemonic] = useState<string | null>(null);

  // Per-transaction cap
  const [maxPerTxInput, setMaxPerTxInput] = useState("250");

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
    const stellarXdr = await services.loadStellarXdr();
    let scArg;
    let summary: string;
    if (clear) {
      clearError("maxPerTx");
      scArg = stellarXdr.encodeTypedScVal("option_i128", "none");
      summary = "Remove per-transaction spending limit";
    } else {
      try {
        const stroops = services.stroops.parseUnits7ToStroops(maxPerTxInput);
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

  const handleDisconnectSite = async (origin: string) => {
    if (!connectedSitesApi) return;
    const next = await connectedSitesApi.disconnect(origin);
    setSites(next);
    announceNotice("info", `Disconnected ${origin}.`);
  };

  const handleDisconnectAllSites = async () => {
    if (!connectedSitesApi) return;
    await connectedSitesApi.disconnectAll();
    setSites([]);
    announceNotice("info", "Disconnected all websites.");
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
      nextErrors.rpcUrl = "Enter a Soroban RPC URL.";
    } else if (!isValidHttpUrl(trimmedRpcUrl)) {
      nextErrors.rpcUrl = "Soroban RPC URL must start with http:// or https://.";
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
        <h1 className="text-xl font-semibold text-ink @sm/wallet:text-[28px]">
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
          <fieldset className="min-w-0 border-0 p-0">
            <legend className="sr-only">Appearance theme</legend>
            <div className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1">
              {THEME_OPTIONS.map((opt) => {
                const active = preference === opt.value;
                return (
                  <label
                    key={opt.value}
                    data-testid={`theme-option-${opt.value}`}
                    className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary @sm/wallet:px-3 ${
                      active ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                    }`}
                  >
                    <input
                      type="radio"
                      name={themeGroupName}
                      value={opt.value}
                      checked={active}
                      aria-label={
                        opt.value === "system" ? `System (Currently ${systemTheme})` : opt.label
                      }
                      onChange={() => setTheme(opt.value)}
                      className="sr-only"
                    />
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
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
            <fieldset className="min-w-0 border-0 p-0">
              <legend className="sr-only">Auto-lock timer</legend>
              <div className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1">
                {AUTO_LOCK_OPTIONS.map((opt) => {
                  const active = autoLockMinutes === opt.minutes;
                  return (
                    <label
                      key={opt.minutes}
                      className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary @sm/wallet:px-3 ${
                        active ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                      }`}
                    >
                      <input
                        type="radio"
                        name={autoLockGroupName}
                        value={opt.minutes}
                        checked={active}
                        onChange={() => void setAutoLockMinutes(opt.minutes)}
                        className="sr-only"
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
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
      </section>

      {/* Connected Websites (Extension only) */}
      {connectedSitesApi && (
        <section id="connected-sites" className="surface-sheet space-y-3.5 p-4 @sm/wallet:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
                Connected websites
              </h2>
            </div>
            {sites.length > 0 && (
              <button
                type="button"
                onClick={() => void handleDisconnectAllSites()}
                className="rounded-full bg-danger-container px-3 py-1 text-[11px] font-semibold text-on-danger-container hover:opacity-90"
              >
                Disconnect all
              </button>
            )}
          </div>

          {sites.length === 0 ? (
            <p className="rounded-2xl bg-well p-3.5 text-xs text-muted">
              No websites connected yet. When an app connects via{" "}
              <code className="font-mono text-ink">window.turq</code>, it will appear here.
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
                    <p className="truncate font-mono text-[11px] text-muted">{site.origin}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectSite(site.origin)}
                    className="shrink-0 rounded-full bg-card px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high"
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
            <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
              Per-transaction spending limit
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Cap the maximum XLM allowed in a single transaction directly on Stellar.
            </p>
          </div>
          <span className="rounded-full bg-secondary-container px-3 py-0.5 text-[11px] font-semibold tabular-nums text-on-secondary-container @sm/wallet:px-3.5 @sm/wallet:py-1 @sm/wallet:text-xs">
            {accountInfo?.max_per_tx_stroops
              ? `${services.stroops.formatFriendlyAmount(accountInfo.max_per_tx_stroops)} XLM limit`
              : "No limit set"}
          </span>
        </div>

        <form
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
                ref={maxPerTxRef}
                name="maxPerTx"
                type="text"
                inputMode="decimal"
                enterKeyHint="done"
                value={maxPerTxInput}
                onChange={(e) => {
                  setMaxPerTxInput(e.target.value);
                  clearError("maxPerTx");
                }}
                className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2 font-mono text-xs tabular-nums text-ink @sm/wallet:px-4 @sm/wallet:py-2.5 ${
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
          <button
            type="button"
            onClick={() => void handleSetMaxPerTx(true)}
            className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            Remove limit
          </button>
        </form>
      </section>

      {/* Recovery Phrase Backup */}
      <section className="surface-sheet space-y-3.5 p-4 @sm/wallet:space-y-4 @sm/wallet:p-6 @md/wallet:p-7">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
            View recovery phrase
          </h2>
        </div>

        {revealedMnemonic ? (
          <div className="min-w-0 space-y-3 rounded-2xl border border-caution/40 bg-well p-3.5 @sm/wallet:p-4">
            <p className="break-words font-mono text-xs leading-relaxed text-ink" translate="no">
              {revealedMnemonic}
            </p>
            <button
              type="button"
              onClick={() => setRevealedMnemonic(null)}
              className="inline-flex items-center gap-1.5 rounded-full bg-card px-4 py-1.5 text-xs font-semibold text-ink"
            >
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              Hide recovery phrase
            </button>
          </div>
        ) : (
          <form noValidate onSubmit={(e) => void handleExportMnemonic(e)}>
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
                      revealForm.clearError("revealPassphrase");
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
                <p className="font-semibold text-ink">Network endpoints</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setApiUrlInput(endpointsApi.defaults.prodApiUrl);
                    setRpcUrlInput(endpointsApi.defaults.testnetRpcUrl);
                    endpointsForm.clearAllErrors();
                  }}
                  className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high"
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
                  className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high"
                >
                  Local (127.0.0.1:4000)
                </button>
              </div>
              <form
                noValidate
                onSubmit={(e) => void handleSaveEndpoints(e)}
                className="space-y-2.5"
              >
                <FormField
                  id="settings-api-url"
                  label="Turq Server API URL"
                  labelClassName="block text-[11px] font-medium text-muted"
                  error={endpointsForm.errors.apiUrl}
                >
                  {(props) => (
                    <input
                      {...props}
                      ref={apiUrlRef}
                      name="apiUrl"
                      type="url"
                      value={apiUrlInput}
                      onChange={(e) => {
                        setApiUrlInput(e.target.value);
                        endpointsForm.clearError("apiUrl");
                      }}
                      autoCapitalize="none"
                      spellCheck={false}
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
                  labelClassName="block text-[11px] font-medium text-muted"
                  error={endpointsForm.errors.rpcUrl}
                >
                  {(props) => (
                    <input
                      {...props}
                      ref={rpcUrlRef}
                      name="rpcUrl"
                      type="url"
                      value={rpcUrlInput}
                      onChange={(e) => {
                        setRpcUrlInput(e.target.value);
                        endpointsForm.clearError("rpcUrl");
                      }}
                      autoCapitalize="none"
                      spellCheck={false}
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
                  className="h-8 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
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
                  className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-open/full-pk:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ScrollableRegion
                as="pre"
                id="full-public-key-hex"
                label="Full ML-DSA-65 public key hex"
                className="mt-2 max-h-32 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-well p-2.5 font-mono text-[10px] text-muted"
              >
                {identity.public_key_hex}
              </ScrollableRegion>
            </details>
          </div>

          <form
            noValidate
            onSubmit={(e) => void handleRotateSigner(e)}
            className="space-y-3 rounded-2xl bg-card p-3.5 @sm/wallet:p-4"
          >
            <p className="font-semibold text-ink">Rotate ML-DSA-65 signing key</p>
            <FormField
              id="rotate-pk-hex"
              label="Replacement 1952-byte ML-DSA-65 public key hex"
              srOnlyLabel
              error={errors.rotatePkHex}
            >
              {(props) => (
                <input
                  {...props}
                  ref={rotatePkHexRef}
                  name="rotatePkHex"
                  type="text"
                  value={rotatePkHex}
                  onChange={(e) => {
                    setRotatePkHex(e.target.value);
                    clearError("rotatePkHex");
                  }}
                  placeholder="3,904 hex chars (1,952 bytes)"
                  autoCapitalize="none"
                  spellCheck={false}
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
                labelClassName="text-[11px] text-muted"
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
              type="button"
              onClick={() => setConfirmWipe(true)}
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
                type="button"
                onClick={() => setConfirmWipe(false)}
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
