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
import { useEffect, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { MessageSignTool } from "@/components/message-sign-tool";
import { TechDetails } from "@/components/tech-details";
import { useTurqTheme } from "@/components/theme-toggle";
import { useExtensionRouter } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  disconnectAllSites,
  disconnectSite,
  getConnectedSites,
} from "@/lib/extension-bridge";
import { getCachedEndpoints, saveStoredEndpoints } from "@/lib/runtime-config";
import { encodeTypedScVal } from "@/lib/stellar-xdr";
import {
  DEFAULT_LOCAL_API_URL,
  DEFAULT_PROD_API_URL,
  DEFAULT_TESTNET_RPC_URL,
  formatFriendlyAmount,
  parseUnits7ToStroops,
} from "@/lib/stroops";
import type { ConnectedSiteRecord } from "@/lib/types";

const AUTO_LOCK_OPTIONS = [
  { minutes: 5, label: "5m" },
  { minutes: 15, label: "15m" },
  { minutes: 30, label: "30m" },
  { minutes: 60, label: "60m" },
] as const;

export function SettingsView() {
  const { push } = useExtensionRouter();
  const {
    isCompact,
    identity,
    accountInfo,
    autoLockMinutes,
    wasmVersion,
    factoryContractId,
    relayerGAddress,
    setAutoLockMinutes,
    lock,
    wipeVault,
    openFreezeModal,
    requestTxApproval,
    refreshEndpoints,
    refreshHealth,
    startTour,
    announceNotice,
  } = useWallet();

  const [revealPassphrase, setRevealPassphrase] = useState("");
  const [revealedMnemonic, setRevealedMnemonic] = useState<string | null>(null);
  const [maxPerTxInput, setMaxPerTxInput] = useState("250");
  const [rotatePkHex, setRotatePkHex] = useState("");
  const [rotateAck, setRotateAck] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [showFullPk, setShowFullPk] = useState(false);

  const [sites, setSites] = useState<ConnectedSiteRecord[]>([]);
  const [apiUrlInput, setApiUrlInput] = useState(() => getCachedEndpoints().apiUrl);
  const [rpcUrlInput, setRpcUrlInput] = useState(() => getCachedEndpoints().rpcUrl);
  const [endpointBusy, setEndpointBusy] = useState(false);
  const { theme, toggleTheme } = useTurqTheme();

  useEffect(() => {
    let active = true;
    void getConnectedSites().then((list) => {
      if (active) setSites(list);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;

  const handleReplayTour = () => {
    startTour();
    push("/");
  };

  const handleExportMnemonic = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const phrase = await cryptoWorker.exportMnemonic(revealPassphrase);
      setRevealedMnemonic(phrase);
      setRevealPassphrase("");
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    }
  };

  const handleSetMaxPerTx = async (clear: boolean) => {
    let scArg;
    let summary: string;
    if (clear) {
      scArg = encodeTypedScVal("option_i128", "none");
      summary = "Remove per-transaction spending limit";
    } else {
      try {
        const stroops = parseUnits7ToStroops(maxPerTxInput);
        scArg = encodeTypedScVal("option_i128", stroops.toString());
        summary = `Set per-transaction spending limit to ${formatFriendlyAmount(stroops)} XLM`;
      } catch (err) {
        announceNotice("error", formatActionableError(err));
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
      activityKind: "policy",
      activityAmountStroops: "0",
    });
  };

  const handleRotateSigner = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanHex = rotatePkHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{3904}$/.test(cleanHex)) {
      announceNotice("error", "Replacement public key must be 3,904 hex characters (1,952 bytes).");
      return;
    }
    if (!rotateAck) {
      announceNotice("error", "Confirm that you hold the recovery phrase for the replacement key.");
      return;
    }

    const receipt = await requestTxApproval({
      originLabel: "Key rotation",
      contractId: identity.c_address,
      method: "rotate_signer",
      args: [encodeTypedScVal("bytes", cleanHex)],
      summary: "Rotate account signing key",
      balanceDeltaLabel: "Signing key update",
      riskFlags: ["LARGE_AMOUNT"],
      activityKind: "policy",
      activityAmountStroops: "0",
    });
    if (receipt) {
      setRotatePkHex("");
      setRotateAck(false);
      announceNotice("success", "Account signing key updated.");
    }
  };

  const handleDisconnectSite = async (origin: string) => {
    const next = await disconnectSite(origin);
    setSites(next);
    announceNotice("info", `Disconnected ${origin}.`);
  };

  const handleDisconnectAllSites = async () => {
    await disconnectAllSites();
    setSites([]);
    announceNotice("info", "Disconnected all websites.");
  };

  const handleSaveEndpoints = async (e: React.FormEvent) => {
    e.preventDefault();
    if (endpointBusy) return;
    setEndpointBusy(true);
    try {
      const saved = await saveStoredEndpoints({
        apiUrl: apiUrlInput,
        rpcUrl: rpcUrlInput,
      });
      await refreshEndpoints();
      const health = await turqApi.getHealth(saved.apiUrl);
      await refreshHealth();
      announceNotice(
        "success",
        `Connected to ${saved.apiUrl} (Protocol ${health.protocol_version ?? 30}).`,
      );
    } catch (err) {
      announceNotice("error", `Endpoint check failed: ${formatActionableError(err)}`);
    } finally {
      setEndpointBusy(false);
    }
  };

  return (
    <div className={`mx-auto w-full min-w-0 max-w-3xl ${isCompact ? "space-y-4" : "space-y-6"}`}>
      <div>
        <h1 className="text-xl font-semibold text-ink sm:text-[26px]">
          Settings &amp; Security
        </h1>
        <p className="mt-1 text-xs text-muted sm:text-sm">
          Manage appearance, connected sites, network endpoints, auto-lock, spending limits, and recovery backup.
        </p>
      </div>

      {/* Quick Actions Grid */}
      <div className={`grid gap-3 ${isCompact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-3"}`}>
        <section className="surface-sheet flex min-w-0 items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Appearance</h2>
            <p className="mt-0.5 text-xs text-muted">
              {theme === "dark" ? "Deep slate dark" : "Porcelain light"}
            </p>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="shrink-0 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
        </section>

        <section className="surface-sheet flex min-w-0 items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Welcome tour</h2>
            <p className="mt-0.5 text-xs text-muted">Quick guided tour.</p>
          </div>
          <button
            type="button"
            onClick={handleReplayTour}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-secondary-container px-3.5 py-1.5 text-xs font-semibold text-on-secondary-container hover:opacity-90"
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Replay tour
          </button>
        </section>

        <section className="surface-sheet flex min-w-0 items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Classic account</h2>
            <p className="mt-0.5 text-xs text-muted">Check &amp; move G… funds.</p>
          </div>
          <button
            type="button"
            onClick={() => push("/audit")}
            className="shrink-0 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Open tool
          </button>
        </section>
      </div>

      {/* Connected Websites */}
      <section className={`surface-sheet space-y-3.5 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink sm:text-base">Connected websites</h2>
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
            No websites connected yet. When an app connects via <code className="font-mono text-ink">window.turq</code>, it will appear here.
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

      {/* Network & Endpoints */}
      <section className={`surface-sheet space-y-3.5 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-ink sm:text-base">Network &amp; endpoints</h2>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setApiUrlInput(DEFAULT_PROD_API_URL);
              setRpcUrlInput(DEFAULT_TESTNET_RPC_URL);
            }}
            className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high"
          >
            Stellar Testnet (api.turqwallet.xyz)
          </button>
          <button
            type="button"
            onClick={() => {
              setApiUrlInput(DEFAULT_LOCAL_API_URL);
              setRpcUrlInput(DEFAULT_TESTNET_RPC_URL);
            }}
            className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high"
          >
            Local (127.0.0.1:4000)
          </button>
        </div>

        <form onSubmit={(e) => void handleSaveEndpoints(e)} className="space-y-3">
          <div>
            <label htmlFor="settings-api-url" className="block text-xs font-medium text-ink">
              Turq Server API URL
            </label>
            <input
              id="settings-api-url"
              type="url"
              value={apiUrlInput}
              onChange={(e) => setApiUrlInput(e.target.value)}
              required
              className="mt-1 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 font-mono text-xs text-ink"
            />
          </div>
          <div>
            <label htmlFor="settings-rpc-url" className="block text-xs font-medium text-ink">
              Soroban RPC URL
            </label>
            <input
              id="settings-rpc-url"
              type="url"
              value={rpcUrlInput}
              onChange={(e) => setRpcUrlInput(e.target.value)}
              required
              className="mt-1 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 font-mono text-xs text-ink"
            />
          </div>
          <button
            type="submit"
            disabled={endpointBusy}
            className="h-9 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
          >
            {endpointBusy ? "Checking connection…" : "Save & test connection"}
          </button>
        </form>
      </section>

      {/* Auto-lock & Emergency Pause */}
      <section className={`surface-sheet space-y-4 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-ink sm:text-base">Auto-lock timer</h2>
            <p className="mt-0.5 text-xs text-muted">
              Locks your wallet automatically after inactivity.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="radiogroup"
              aria-label="Auto-lock timer"
              className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1"
            >
              {AUTO_LOCK_OPTIONS.map((opt) => (
                <button
                  key={opt.minutes}
                  type="button"
                  role="radio"
                  aria-checked={autoLockMinutes === opt.minutes}
                  onClick={() => void setAutoLockMinutes(opt.minutes)}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                    autoLockMinutes === opt.minutes
                      ? "bg-tab-active text-ink"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void lock()}
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock now
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
          <div className="flex items-center gap-2.5">
            <AlertOctagon className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {isFrozen ? "Wallet is paused" : "Emergency wallet pause"}
              </h3>
              <p className="mt-0.5 text-xs text-muted">
                Block outgoing transfers and AI assistant requests.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openFreezeModal}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
              isFrozen
                ? "bg-primary text-on-primary"
                : "bg-danger-container text-on-danger-container"
            }`}
          >
            {isFrozen ? "Unpause wallet" : "Pause wallet"}
          </button>
        </div>
      </section>

      {/* Per-tx Limit */}
      <section className={`surface-sheet space-y-3.5 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink sm:text-base">
              Per-transaction spending limit
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Cap the maximum XLM per transaction directly on Stellar.
            </p>
          </div>
          <span className="rounded-full bg-secondary-container px-3 py-0.5 text-[11px] font-semibold tabular-nums text-on-secondary-container">
            {accountInfo?.max_per_tx_stroops
              ? `${formatFriendlyAmount(accountInfo.max_per_tx_stroops)} XLM limit`
              : "No limit set"}
          </span>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <label htmlFor="max-pertx-input" className="sr-only">
            Spending limit in XLM
          </label>
          <input
            id="max-pertx-input"
            type="text"
            inputMode="decimal"
            value={maxPerTxInput}
            onChange={(e) => setMaxPerTxInput(e.target.value)}
            className="min-w-0 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 font-mono text-xs tabular-nums text-ink sm:flex-1"
          />
          <button
            type="button"
            onClick={() => void handleSetMaxPerTx(false)}
            className="rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-primary"
          >
            Set limit
          </button>
          <button
            type="button"
            onClick={() => void handleSetMaxPerTx(true)}
            className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Remove limit
          </button>
        </div>
      </section>

      {/* Recovery Phrase Backup */}
      <section className={`surface-sheet space-y-3.5 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-ink sm:text-base">View recovery phrase</h2>
        </div>

        {revealedMnemonic ? (
          <div className="min-w-0 space-y-3 rounded-2xl border border-caution/40 bg-well p-3.5">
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
          <form
            onSubmit={(e) => void handleExportMnemonic(e)}
            className="flex flex-col gap-2.5 sm:flex-row"
          >
            <label htmlFor="reveal-passphrase" className="sr-only">
              Enter your password to reveal recovery phrase
            </label>
            <input
              id="reveal-passphrase"
              type="password"
              value={revealPassphrase}
              onChange={(e) => setRevealPassphrase(e.target.value)}
              placeholder="Enter password to view your 24 words"
              required
              className="min-w-0 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 text-xs text-ink sm:flex-1"
            />
            <button
              type="submit"
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Show recovery phrase
            </button>
          </form>
        )}
      </section>

      {/* Message Signing */}
      <details className="surface-sheet group w-full min-w-0 max-w-full">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-4 text-sm font-semibold text-ink sm:p-5 [&::-webkit-details-marker]:hidden">
          <span>Developer &amp; message signing tools</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="min-w-0 border-t border-hairline p-4 sm:p-6">
          <MessageSignTool />
        </div>
      </details>

      {/* Advanced Cryptography */}
      <TechDetails label="Advanced cryptography & key settings">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-semibold text-ink">
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              Post-quantum account architecture
            </span>
            <span className="font-mono">WASM v{wasmVersion}</span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="min-w-0 space-y-1 rounded-2xl bg-card p-3.5">
              <p className="font-semibold text-primary">Account Signature</p>
              <p className="break-words [overflow-wrap:anywhere]">
                Signed locally with FIPS 204 ML-DSA-65 and verified on-chain through Protocol 30 CAP-0087 (<code className="break-all font-mono">verify_sig_ml_dsa_65</code>).
              </p>
            </div>
            <div className="min-w-0 space-y-1 rounded-2xl bg-card p-3.5">
              <p className="font-semibold text-ink">Sponsored Fee Relayer</p>
              <p className="break-words [overflow-wrap:anywhere]">
                Outer Testnet fee sponsorship is paid by{" "}
                <code className="break-all font-mono" translate="no">
                  {relayerGAddress ?? "relayer"}
                </code>
                , which holds zero authority over your funds.
              </p>
            </div>
          </div>

          <div className="min-w-0 space-y-2 rounded-2xl bg-card p-3.5">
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
            <button
              type="button"
              onClick={() => setShowFullPk((v) => !v)}
              className="font-semibold text-primary hover:underline"
            >
              {showFullPk ? "Hide 1,952-byte public key hex" : "View full 1,952-byte public key hex"}
            </button>
            {showFullPk && (
              <pre className="max-h-28 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-well p-2.5 font-mono text-[10px] text-muted">
                {identity.public_key_hex}
              </pre>
            )}
          </div>

          <form onSubmit={(e) => void handleRotateSigner(e)} className="space-y-3 rounded-2xl bg-card p-3.5">
            <p className="font-semibold text-ink">Rotate ML-DSA-65 signing key</p>
            <label htmlFor="rotate-pk-hex" className="sr-only">
              Replacement 1952-byte ML-DSA-65 public key hex
            </label>
            <input
              id="rotate-pk-hex"
              type="text"
              value={rotatePkHex}
              onChange={(e) => setRotatePkHex(e.target.value)}
              placeholder="3,904 hex chars (1,952 bytes)"
              className="w-full rounded-xl border border-hairline bg-well px-3 py-2 font-mono text-xs text-ink"
            />
            <label htmlFor="rotate-ack" className="flex cursor-pointer items-center gap-2 text-[11px] text-muted">
              <input
                id="rotate-ack"
                type="checkbox"
                checked={rotateAck}
                onChange={(e) => setRotateAck(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--primary)]"
              />
              I hold the recovery phrase for this replacement key.
            </label>
            <button
              type="submit"
              className="rounded-full border border-caution/40 bg-well px-4 py-2 text-xs font-semibold text-caution hover:bg-container-high"
            >
              Rotate signing key
            </button>
          </form>
        </div>
      </TechDetails>

      {/* Help & Support */}
      <section className={`surface-sheet space-y-3 ${isCompact ? "p-4" : "p-6"}`}>
        <h2 className="text-sm font-semibold text-ink sm:text-base">Help &amp; support</h2>
        <div className="flex flex-wrap gap-2">
          <a
            href="https://turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            turqwallet.xyz
          </a>
          <a
            href="https://docs.turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Documentation
          </a>
          <a
            href="mailto:support@turqwallet.xyz"
            className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-container-high"
          >
            support@turqwallet.xyz
          </a>
        </div>
      </section>

      {/* Remove Wallet */}
      <section className={`surface-sheet border-danger/30 ${isCompact ? "p-4" : "p-6"}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-danger">Remove wallet from this browser</h2>
            <p className="mt-0.5 text-xs text-muted">
              Clears your encrypted wallet on this device. Save your 24 recovery words first.
            </p>
          </div>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => setConfirmWipe(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-danger-container px-4 py-2 text-xs font-semibold text-on-danger-container hover:opacity-90"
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
