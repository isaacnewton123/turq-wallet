import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileUp,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Vault,
  Wallet,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_PULSE_CONTRACT_ID,
  DOCS_URL,
  EXTENSION_DOWNLOAD_URL,
  LANDING_URL,
  MAX_NOTE_BYTES,
  SUPPORT_EMAIL,
  VAULT_ASSETS,
  getWebWalletUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
  type VaultAssetKey,
} from "./lib/constants";
import {
  formatBalanceDisplay,
  formatStroopsExact,
  formatUtcTimestamp,
  isValidStellarAddress,
  normalizeDigestHex,
  parseUnits7ToStroops,
  sha256HexBytes,
  sha256HexUtf8,
  truncateAddress,
  utf8ByteLength,
} from "./lib/format";
import {
  buildAttestArgs,
  buildSimulatedCallXdr,
  buildVaultArgs,
  fetchAllBalances,
  fetchAttestation,
  fetchPulseHealth,
  submitSponsoredTx,
  type AttestationRecord,
  type PulseBalances,
  type PulseHealthInfo,
} from "./lib/pulse-chain";
import {
  connectWallet,
  isExtensionInstalled,
  signPulseMessage,
  signPulseTransaction,
  waitForExtensionProvider,
  type WalletConnectionMode,
} from "./lib/turq-wallet-client";
import type { TurqAccount, TurqSignedMessage } from "./vite-env";

type ActiveTab = "vault" | "attest";
type VaultAction = "deposit" | "withdraw";
type AttestSource = "text" | "file" | "hex";

interface SessionReceipt {
  id: string;
  label: string;
  txHash: string;
  stellarLabUrl: string;
  timestamp: number;
}

const ZERO_BALANCES: PulseBalances = {
  walletXlmStroops: 0n,
  walletUsdcStroops: 0n,
  vaultXlmStroops: 0n,
  vaultUsdcStroops: 0n,
};

function readInitialTheme(): "dark" | "light" {
  try {
    return localStorage.getItem("turq_pulse_theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(readInitialTheme);
  const [health, setHealth] = useState<PulseHealthInfo | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [extensionReady, setExtensionReady] = useState<boolean>(isExtensionInstalled);
  const [account, setAccount] = useState<TurqAccount | null>(null);
  const [walletMode, setWalletMode] = useState<WalletConnectionMode | null>(null);
  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const [connectBusy, setConnectBusy] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>("vault");
  const [vaultAsset, setVaultAsset] = useState<VaultAssetKey>("xlm");
  const [vaultAction, setVaultAction] = useState<VaultAction>("deposit");
  const [amountInput, setAmountInput] = useState("");

  const [balances, setBalances] = useState<PulseBalances>(ZERO_BALANCES);
  const [myAttestation, setMyAttestation] = useState<AttestationRecord | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [attestSource, setAttestSource] = useState<AttestSource>("text");
  const [attestText, setAttestText] = useState("");
  const [attestFileName, setAttestFileName] = useState<string | null>(null);
  const [attestDigestHex, setAttestDigestHex] = useState("");
  const [attestNote, setAttestNote] = useState("");
  const [signatureProof, setSignatureProof] = useState<TurqSignedMessage | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [verifyAddr, setVerifyAddr] = useState("");
  const [verifyCompareInput, setVerifyCompareInput] = useState("");
  const [verifyResult, setVerifyResult] = useState<AttestationRecord | null | "not_found">(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [txStep, setTxStep] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<SessionReceipt[]>([]);

  const pulseContractId = health?.pulseContractId || DEFAULT_PULSE_CONTRACT_ID;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem("turq_pulse_theme", theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const loadHealth = useCallback(async () => {
    try {
      const info = await fetchPulseHealth();
      setHealth(info);
      setHealthError(null);
      return info;
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : "Could not reach Stellar Testnet.");
      return null;
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    let active = true;
    void waitForExtensionProvider(1600).then(async (found) => {
      if (!active) return;
      setExtensionReady(found);
      if (found && window.turq) {
        try {
          const existing = await window.turq.getAccount();
          if (active && existing?.cAddress) {
            setAccount(existing);
            setWalletMode("extension");
          }
        } catch {
          // Not connected yet
        }
      }
    });

    const onAccountsChanged = (payload: unknown) => {
      const obj = payload as { cAddress?: string } | null;
      if (!obj?.cAddress) {
        setAccount(null);
        setWalletMode(null);
        setBalances(ZERO_BALANCES);
        setMyAttestation(null);
      } else {
        setAccount((prev) => (prev ? { ...prev, cAddress: obj.cAddress! } : prev));
      }
    };
    const onDisconnect = () => {
      setAccount(null);
      setWalletMode(null);
      setBalances(ZERO_BALANCES);
      setMyAttestation(null);
    };

    const attach = () => {
      window.turq?.on("accountsChanged", onAccountsChanged);
      window.turq?.on("disconnect", onDisconnect);
    };
    attach();
    window.addEventListener("turq#initialized", attach);
    return () => {
      active = false;
      window.removeEventListener("turq#initialized", attach);
      window.turq?.off("accountsChanged", onAccountsChanged);
      window.turq?.off("disconnect", onDisconnect);
    };
  }, []);

  const refreshAccountState = useCallback(
    async (cAddress?: string, infoOverride?: PulseHealthInfo | null) => {
      const targetAddr = cAddress ?? account?.cAddress;
      const activeHealth = infoOverride ?? health;
      if (!targetAddr || !activeHealth) return;
      setRefreshing(true);
      try {
        const [nextBalances, nextAttestation] = await Promise.all([
          fetchAllBalances({
            userCAddress: targetAddr,
            pulseContractId: activeHealth.pulseContractId,
            relayerAddress: activeHealth.relayerAddress,
          }),
          fetchAttestation({
            authorAddress: targetAddr,
            pulseContractId: activeHealth.pulseContractId,
            relayerAddress: activeHealth.relayerAddress,
          }).catch(() => null),
        ]);
        setBalances(nextBalances);
        setMyAttestation(nextAttestation);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not refresh on-chain balances.");
      } finally {
        setRefreshing(false);
      }
    },
    [account?.cAddress, health],
  );

  useEffect(() => {
    if (!account?.cAddress || !health) return;
    void refreshAccountState(account.cAddress, health);
  }, [account?.cAddress, health, refreshAccountState]);

  const handleConnect = async (mode: WalletConnectionMode) => {
    setConnectBusy(true);
    setActionError(null);
    try {
      const connected = await connectWallet(mode);
      setAccount(connected);
      setWalletMode(mode);
      setConnectMenuOpen(false);
      const info = health ?? (await loadHealth());
      if (info) {
        await refreshAccountState(connected.cAddress, info);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not connect Turq Wallet.");
    } finally {
      setConnectBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (walletMode === "extension" && window.turq) {
      await window.turq.disconnect().catch(() => {});
    }
    setAccount(null);
    setWalletMode(null);
    setBalances(ZERO_BALANCES);
    setMyAttestation(null);
    setSignatureProof(null);
    setActionError(null);
    setTxStep(null);
  };

  const handleCopyAddress = async () => {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account.cAddress);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const activeAsset = VAULT_ASSETS[vaultAsset];
  const activeWalletStroops =
    vaultAsset === "xlm" ? balances.walletXlmStroops : balances.walletUsdcStroops;
  const activeVaultStroops =
    vaultAsset === "xlm" ? balances.vaultXlmStroops : balances.vaultUsdcStroops;
  const maxForAction = vaultAction === "deposit" ? activeWalletStroops : activeVaultStroops;

  const handlePreset = (pct: number) => {
    if (maxForAction <= 0n) return;
    const part = (maxForAction * BigInt(pct)) / 100n;
    setAmountInput(part > 0n ? formatStroopsExact(part) : "0");
  };

  const runContractAction = async (params: {
    method: "deposit" | "withdraw" | "attest";
    args: ReturnType<typeof buildVaultArgs>;
    summary: string;
    receiptLabel: string;
  }) => {
    if (!account || !walletMode) {
      setConnectMenuOpen(true);
      return;
    }
    setActionError(null);
    try {
      const info = health ?? (await loadHealth());
      if (!info) {
        throw new Error("Turq relayer is unavailable right now.");
      }

      setTxStep("Preparing transaction on Stellar Testnet…");
      const unsignedXdr = await buildSimulatedCallXdr({
        relayerAddress: info.relayerAddress,
        pulseContractId: info.pulseContractId,
        method: params.method,
        args: params.args,
      });

      setTxStep(
        walletMode === "extension"
          ? "Approve and sign in the Turq Wallet extension…"
          : "Approve and sign in the Turq Web Wallet window…",
      );
      const signed = await signPulseTransaction({
        mode: walletMode,
        unsignedXdr,
        summary: params.summary,
      });

      setTxStep("Broadcasting sponsored transaction…");
      const result = await submitSponsoredTx(signed.signedXdr);

      setReceipts((prev) => [
        {
          id: result.txHash,
          label: params.receiptLabel,
          txHash: result.txHash,
          stellarLabUrl: result.stellarLabUrl,
          timestamp: Date.now(),
        },
        ...prev.slice(0, 7),
      ]);
      setTxStep(null);
      await refreshAccountState(account.cAddress, info);
      return result;
    } catch (err) {
      setTxStep(null);
      setActionError(err instanceof Error ? err.message : "Transaction failed.");
      return null;
    }
  };

  const handleVaultSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account) {
      setConnectMenuOpen(true);
      return;
    }
    setActionError(null);
    let stroops: bigint;
    try {
      stroops = parseUnits7ToStroops(amountInput);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Invalid amount.");
      return;
    }
    if (vaultAction === "withdraw" && stroops > activeVaultStroops) {
      setActionError(`Amount exceeds your ${activeAsset.symbol} vault balance.`);
      return;
    }
    if (vaultAction === "deposit" && stroops > activeWalletStroops) {
      setActionError(`Amount exceeds your available wallet ${activeAsset.symbol} balance.`);
      return;
    }

    const args = buildVaultArgs({
      userCAddress: account.cAddress,
      tokenSac: activeAsset.sacAddress,
      amountStroops: stroops,
    });
    const verb = vaultAction === "deposit" ? "Deposit" : "Withdraw";
    const prep = vaultAction === "deposit" ? "into" : "from";
    const summary = `${verb} ${formatBalanceDisplay(stroops)} ${activeAsset.symbol} ${prep} TurqPulse vault`;

    const res = await runContractAction({
      method: vaultAction,
      args,
      summary,
      receiptLabel: summary,
    });
    if (res) {
      setAmountInput("");
    }
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setActionError(null);
    const bytes = await file.arrayBuffer();
    const digest = await sha256HexBytes(bytes);
    setAttestFileName(file.name);
    setAttestDigestHex(digest);
  };

  const noteBytes = utf8ByteLength(attestNote.trim());

  const handleAttestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account) {
      setConnectMenuOpen(true);
      return;
    }
    setActionError(null);
    const cleanNote = attestNote.trim();
    if (utf8ByteLength(cleanNote) > MAX_NOTE_BYTES) {
      setActionError(`Note must be ${MAX_NOTE_BYTES} bytes or fewer.`);
      return;
    }

    let digestHex: string | null = null;
    if (attestSource === "text") {
      if (!attestText.trim()) {
        setActionError("Enter text to hash before committing on-chain.");
        return;
      }
      digestHex = await sha256HexUtf8(attestText);
    } else if (attestSource === "file") {
      digestHex = normalizeDigestHex(attestDigestHex);
      if (!digestHex) {
        setActionError("Select a file to compute its SHA-256 digest.");
        return;
      }
    } else {
      digestHex = normalizeDigestHex(attestDigestHex);
      if (!digestHex) {
        setActionError("Enter a valid 64-character hexadecimal SHA-256 digest.");
        return;
      }
    }

    const res = await runContractAction({
      method: "attest",
      args: buildAttestArgs({
        authorCAddress: account.cAddress,
        digestHex,
        note: cleanNote,
      }),
      summary: `Record SHA-256 attestation on TurqPulse${cleanNote ? `: "${cleanNote}"` : ""}`,
      receiptLabel: cleanNote
        ? `Attested "${cleanNote}" (${digestHex.slice(0, 10)}…)`
        : `Attested ${digestHex.slice(0, 16)}…`,
    });
    if (res) {
      setAttestDigestHex(digestHex);
    }
  };

  const handleSignOwnershipProof = async () => {
    if (!account || !walletMode) {
      setConnectMenuOpen(true);
      return;
    }
    setActionError(null);
    try {
      const targetDigest =
        attestSource === "text" && attestText.trim()
          ? await sha256HexUtf8(attestText)
          : normalizeDigestHex(attestDigestHex) || myAttestation?.digestHex;
      if (!targetDigest) {
        setActionError("Compute or record a SHA-256 digest first.");
        return;
      }
      const message = `TurqPulse attestation proof\nDigest: ${targetDigest}\nContract: ${pulseContractId}`;
      const proof = await signPulseMessage({
        mode: walletMode,
        message,
        summary: "Sign off-chain ML-DSA-65 proof of this attestation digest",
      });
      setSignatureProof(proof);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Message signing declined.");
    }
  };

  const handleVerifyLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyError(null);
    setVerifyResult(null);
    const addr = verifyAddr.trim();
    if (!isValidStellarAddress(addr)) {
      setVerifyError("Enter a valid Stellar C… or G… address.");
      return;
    }
    setVerifyBusy(true);
    try {
      const info = health ?? (await loadHealth());
      if (!info) {
        throw new Error("Could not reach Turq relayer.");
      }
      const record = await fetchAttestation({
        authorAddress: addr,
        pulseContractId: info.pulseContractId,
        relayerAddress: info.relayerAddress,
      });
      setVerifyResult(record ?? "not_found");
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Lookup failed.");
    } finally {
      setVerifyBusy(false);
    }
  };

  const [verifyCompareDigest, setVerifyCompareDigest] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const raw = verifyCompareInput.trim();
    if (!raw) {
      setVerifyCompareDigest(null);
      return;
    }
    const directHex = normalizeDigestHex(raw);
    if (directHex) {
      setVerifyCompareDigest(directHex);
      return;
    }
    void sha256HexUtf8(verifyCompareInput).then((h) => {
      if (active) setVerifyCompareDigest(h);
    });
    return () => {
      active = false;
    };
  }, [verifyCompareInput]);

  const compareMatch = useMemo(() => {
    if (!verifyCompareDigest || !verifyResult || verifyResult === "not_found") return null;
    return verifyResult.digestHex.toLowerCase() === verifyCompareDigest.toLowerCase();
  }, [verifyCompareDigest, verifyResult]);

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
        <div className="mx-auto flex h-16 max-w-[1080px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src={theme === "dark" ? "/brand/dark-mode-logo.png" : "/brand/light-mode-logo.png"}
              alt="TurqPulse"
              className="h-7 w-7 shrink-0 object-contain"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-tight text-ink">TurqPulse</p>
              <p className="hidden text-[11px] leading-tight text-muted sm:block">
                Protocol 30 Vault &amp; Attestations
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={stellarExpertContractUrl(pulseContractId)}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-full border border-hairline bg-well px-3 py-1.5 font-mono text-[11px] text-muted transition-colors hover:text-ink md:inline-flex"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              <span>{truncateAddress(pulseContractId, 5, 4)}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:text-ink"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {account ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyAddress()}
                  data-testid="pulse-connected-address"
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-hairline bg-well px-3.5 font-mono text-xs text-ink transition-colors hover:bg-container-high"
                >
                  <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                  <span>{truncateAddress(account.cAddress, 4, 4)}</span>
                  {copiedAddr ? (
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  aria-label="Disconnect wallet"
                  title="Disconnect wallet"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:bg-danger-container hover:text-on-danger-container"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="relative">
                <button
                  type="button"
                  data-testid="pulse-connect-btn"
                  onClick={() => setConnectMenuOpen((v) => !v)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity hover:opacity-90"
                >
                  <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Connect Wallet</span>
                </button>

                {connectMenuOpen && (
                  <div className="pulse-sheet absolute right-0 top-11 z-40 w-72 space-y-2 p-3">
                    <button
                      type="button"
                      data-testid="pulse-connect-extension-btn"
                      disabled={connectBusy || !extensionReady}
                      onClick={() => void handleConnect("extension")}
                      className="flex w-full items-center justify-between rounded-2xl bg-well px-3.5 py-2.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                    >
                      <span>Browser Extension</span>
                      <span className="text-[11px] font-medium text-muted">
                        {extensionReady ? "Detected" : "Not installed"}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="pulse-connect-web-btn"
                      disabled={connectBusy}
                      onClick={() => void handleConnect("web")}
                      className="flex w-full items-center justify-between rounded-2xl bg-well px-3.5 py-2.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                    >
                      <span>Turq Web Wallet</span>
                      <span className="text-[11px] font-medium text-muted">
                        {new URL(getWebWalletUrl()).host}
                      </span>
                    </button>
                    {!extensionReady && (
                      <a
                        href={EXTENSION_DOWNLOAD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between rounded-xl px-2 py-1.5 text-[11px] font-medium text-primary hover:underline"
                      >
                        <span>Install extension (Chrome, Brave, Edge, Opera, Firefox)</span>
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] flex-1 space-y-7 px-4 py-8 sm:px-6 sm:py-10">
        <section className="flex flex-col gap-5 border-b border-hairline pb-7 md:flex-row md:items-end md:justify-between">
          <div className="max-w-[60ch] space-y-2">
            <p className="font-mono text-xs text-primary">Stellar Testnet · Protocol 30 · ML-DSA-65</p>
            <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-[38px] sm:leading-[1.08]">
              Post-quantum savings vault and attestation registry.
            </h1>
            <p className="text-sm leading-relaxed text-muted">
              Deposit or withdraw XLM and USDC into a Soroban contract secured by{" "}
              <code className="font-mono text-ink">Address::require_auth()</code>, or anchor SHA-256
              digests on-chain with timestamped notes. Fees are sponsored on Testnet.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="TurqPulse sections"
            className="inline-flex w-fit items-center gap-1 rounded-full border border-hairline bg-well p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "vault"}
              data-testid="pulse-tab-vault"
              onClick={() => setActiveTab("vault")}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition-colors ${
                activeTab === "vault" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
              }`}
            >
              <Vault className="h-3.5 w-3.5" aria-hidden="true" />
              Savings Vault
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "attest"}
              data-testid="pulse-tab-attest"
              onClick={() => setActiveTab("attest")}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition-colors ${
                activeTab === "attest" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Attestations
            </button>
          </div>
        </section>

        {healthError && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{healthError}</span>
          </div>
        )}

        {txStep && (
          <div
            role="status"
            className="flex items-center gap-2.5 rounded-2xl border border-primary/35 bg-secondary-container px-4 py-3 text-xs font-semibold text-on-secondary-container"
          >
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            <span>{txStep}</span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="break-words">{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="shrink-0 font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === "vault" ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="pulse-sheet space-y-5 p-6 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">Your vault positions</h2>
                <button
                  type="button"
                  disabled={!account || refreshing}
                  onClick={() => void refreshAccountState()}
                  aria-label="Refresh vault balances"
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-well px-3 text-xs font-medium text-ink hover:bg-container-high disabled:opacity-45"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                  Refresh
                </button>
              </div>

              <div className="space-y-3">
                {(["xlm", "usdc"] as const).map((key) => {
                  const cfg = VAULT_ASSETS[key];
                  const vaultBal = key === "xlm" ? balances.vaultXlmStroops : balances.vaultUsdcStroops;
                  const walletBal = key === "xlm" ? balances.walletXlmStroops : balances.walletUsdcStroops;
                  const selected = vaultAsset === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setVaultAsset(key)}
                      className={`flex w-full items-center justify-between gap-3 rounded-2xl border p-4 text-left transition-colors ${
                        selected
                          ? "border-primary bg-secondary-container/40"
                          : "border-hairline bg-well hover:bg-container-high"
                      }`}
                    >
                      <div>
                        <p className="text-sm font-semibold text-ink">{cfg.name}</p>
                        <p className="mt-0.5 text-xs text-muted">
                          Wallet: {account ? `${formatBalanceDisplay(walletBal)} ${cfg.symbol}` : "—"}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-lg font-semibold tabular-nums text-ink">
                          {account ? formatBalanceDisplay(vaultBal) : "—"}
                        </p>
                        <p className="text-[11px] text-muted">{cfg.symbol} saved</p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl bg-well p-4 text-xs leading-relaxed text-muted">
                Every deposit and withdrawal executes on{" "}
                <a
                  href={stellarExpertContractUrl(pulseContractId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-primary underline-offset-2 hover:underline"
                >
                  {truncateAddress(pulseContractId, 6, 5)}
                </a>
                . Balances remain under your Smart Account authority and can be withdrawn anytime.
              </div>
            </section>

            <section className="pulse-sheet space-y-5 p-6 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1">
                  <button
                    type="button"
                    onClick={() => setVaultAction("deposit")}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
                      vaultAction === "deposit" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                    }`}
                  >
                    Deposit
                  </button>
                  <button
                    type="button"
                    onClick={() => setVaultAction("withdraw")}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
                      vaultAction === "withdraw" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                    }`}
                  >
                    Withdraw
                  </button>
                </div>

                <span className="font-mono text-xs text-muted">
                  Available:{" "}
                  <span className="text-ink">
                    {account ? `${formatBalanceDisplay(maxForAction)} ${activeAsset.symbol}` : "Connect wallet"}
                  </span>
                </span>
              </div>

              <form onSubmit={(e) => void handleVaultSubmit(e)} className="space-y-4">
                <div>
                  <label htmlFor="pulse-vault-amount" className="block text-xs font-medium text-ink">
                    Amount ({activeAsset.symbol})
                  </label>
                  <input
                    id="pulse-vault-amount"
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="0.00"
                    className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-4 py-3.5 font-mono text-2xl font-semibold tabular-nums text-ink placeholder:text-muted/50"
                  />
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        disabled={!account || maxForAction <= 0n}
                        onClick={() => handlePreset(pct)}
                        className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink hover:bg-container-high disabled:opacity-40"
                      >
                        {pct === 100 ? "Max" : `${pct}%`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="divide-y divide-hairline rounded-2xl border border-hairline bg-well px-4 text-xs">
                  <div className="flex items-center justify-between py-3">
                    <span className="text-muted">Contract method</span>
                    <code className="font-mono text-ink">TurqPulse::{vaultAction}</code>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <span className="text-muted">Signature</span>
                    <span className="font-mono text-ink">ML-DSA-65 (CAP-0087)</span>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <span className="text-muted">Testnet network fee</span>
                    <span className="font-semibold text-success">Sponsored</span>
                  </div>
                </div>

                {account ? (
                  <button
                    type="submit"
                    disabled={Boolean(txStep) || !amountInput.trim()}
                    className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-45"
                  >
                    {vaultAction === "deposit"
                      ? `Deposit ${activeAsset.symbol} to vault`
                      : `Withdraw ${activeAsset.symbol} to wallet`}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConnectMenuOpen(true)}
                    className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90"
                  >
                    Connect Turq Wallet
                  </button>
                )}
              </form>
            </section>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="pulse-sheet space-y-5 p-6 lg:col-span-7">
              <div>
                <h2 className="text-base font-semibold text-ink">Anchor a SHA-256 attestation</h2>
                <p className="mt-1 text-xs text-muted">
                  Hash text or a local file right in your browser. Only the 32-byte SHA-256 digest and
                  your short note are written on-chain.
                </p>
              </div>

              <div className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1 text-xs">
                {(
                  [
                    ["text", "Text"],
                    ["file", "Local file"],
                    ["hex", "SHA-256 hex"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAttestSource(id)}
                    className={`rounded-full px-3.5 py-1 font-semibold ${
                      attestSource === id ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <form onSubmit={(e) => void handleAttestSubmit(e)} className="space-y-4">
                {attestSource === "text" && (
                  <div>
                    <label htmlFor="attest-text-input" className="block text-xs font-medium text-ink">
                      Text to hash
                    </label>
                    <textarea
                      id="attest-text-input"
                      rows={3}
                      value={attestText}
                      onChange={(e) => setAttestText(e.target.value)}
                      placeholder="Enter a statement, release checksum manifest, or record ID"
                      className="mt-1.5 w-full rounded-2xl border border-hairline bg-well p-3.5 text-xs text-ink placeholder:text-muted/60"
                    />
                  </div>
                )}

                {attestSource === "file" && (
                  <div className="space-y-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-hairline bg-well px-4 py-6 text-xs text-muted transition-colors hover:border-primary hover:text-ink"
                    >
                      <FileUp className="h-5 w-5 text-primary" aria-hidden="true" />
                      <span className="font-semibold text-ink">
                        {attestFileName ?? "Select a file to hash locally"}
                      </span>
                      <span>File contents never leave your device.</span>
                    </button>
                    {attestDigestHex && (
                      <p className="break-all rounded-xl bg-well p-3 font-mono text-[11px] text-ink">
                        {attestDigestHex}
                      </p>
                    )}
                  </div>
                )}

                {attestSource === "hex" && (
                  <div>
                    <label htmlFor="attest-hex-input" className="block text-xs font-medium text-ink">
                      64-character SHA-256 hex digest
                    </label>
                    <input
                      id="attest-hex-input"
                      type="text"
                      value={attestDigestHex}
                      onChange={(e) => setAttestDigestHex(e.target.value)}
                      placeholder="e3b0c44298fc1c149afbf4c8996fb924…"
                      spellCheck={false}
                      className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2.5 font-mono text-xs text-ink"
                    />
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="attest-note-input" className="text-xs font-medium text-ink">
                      On-chain note
                    </label>
                    <span
                      className={`font-mono text-[11px] ${
                        noteBytes > MAX_NOTE_BYTES ? "text-danger" : "text-muted"
                      }`}
                    >
                      {noteBytes} / {MAX_NOTE_BYTES} bytes
                    </span>
                  </div>
                  <input
                    id="attest-note-input"
                    type="text"
                    value={attestNote}
                    onChange={(e) => setAttestNote(e.target.value)}
                    placeholder="Short label saved alongside the digest"
                    className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs text-ink placeholder:text-muted/60"
                  />
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="submit"
                    disabled={Boolean(txStep) || noteBytes > MAX_NOTE_BYTES}
                    className="h-11 flex-1 rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-45"
                  >
                    {account ? "Record on Stellar" : "Connect Wallet to Record"}
                  </button>
                  {account && (
                    <button
                      type="button"
                      onClick={() => void handleSignOwnershipProof()}
                      className="h-11 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high"
                    >
                      Sign off-chain proof
                    </button>
                  )}
                </div>
              </form>

              {signatureProof && (
                <div className="space-y-2 rounded-2xl border border-success/30 bg-secondary-container/40 p-4 text-xs">
                  <p className="font-semibold text-ink">Signed off-chain ML-DSA-65 proof</p>
                  <pre className="max-h-36 overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[10px] text-ink">
                    {JSON.stringify(signatureProof, null, 2)}
                  </pre>
                </div>
              )}
            </section>

            <div className="space-y-6 lg:col-span-5">
              <section className="pulse-sheet space-y-3 p-6">
                <h2 className="text-base font-semibold text-ink">Your latest attestation</h2>
                {!account ? (
                  <p className="rounded-2xl bg-well p-4 text-xs text-muted">
                    Connect your Turq Wallet to view the latest attestation anchored by your account.
                  </p>
                ) : myAttestation ? (
                  <div className="space-y-2.5 rounded-2xl bg-well p-4 text-xs">
                    <p className="text-sm font-semibold text-ink">
                      {myAttestation.note || "(No note attached)"}
                    </p>
                    <p className="text-muted">{formatUtcTimestamp(myAttestation.timestamp)}</p>
                    <code className="block break-all rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                      {myAttestation.digestHex}
                    </code>
                  </div>
                ) : (
                  <p className="rounded-2xl bg-well p-4 text-xs text-muted">
                    No attestation recorded for {truncateAddress(account.cAddress, 5, 4)} yet.
                  </p>
                )}
              </section>

              <section className="pulse-sheet space-y-4 p-6">
                <div>
                  <h2 className="text-base font-semibold text-ink">Verify any address</h2>
                  <p className="mt-0.5 text-xs text-muted">
                    Look up any Stellar account&apos;s latest on-chain attestation without connecting a wallet.
                  </p>
                </div>

                <form onSubmit={(e) => void handleVerifyLookup(e)} className="space-y-3">
                  <div>
                    <label htmlFor="verify-addr-input" className="sr-only">
                      Stellar author address
                    </label>
                    <input
                      id="verify-addr-input"
                      type="text"
                      value={verifyAddr}
                      onChange={(e) => setVerifyAddr(e.target.value)}
                      placeholder="Paste author C… or G… address"
                      spellCheck={false}
                      className="w-full rounded-2xl border border-hairline bg-well px-3.5 py-2.5 font-mono text-xs text-ink"
                    />
                  </div>
                  <div>
                    <label htmlFor="verify-compare-input" className="sr-only">
                      Optional text or digest to compare
                    </label>
                    <input
                      id="verify-compare-input"
                      type="text"
                      value={verifyCompareInput}
                      onChange={(e) => setVerifyCompareInput(e.target.value)}
                      placeholder="Optional: text or SHA-256 hex to verify match"
                      className="w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 text-xs text-ink"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={verifyBusy}
                    className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high disabled:opacity-45"
                  >
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    {verifyBusy ? "Checking ledger…" : "Look up attestation"}
                  </button>
                </form>

                {verifyError && <p className="text-xs text-danger">{verifyError}</p>}

                {verifyResult === "not_found" && (
                  <p className="rounded-2xl bg-well p-3.5 text-xs text-muted">
                    No attestation found for this address on TurqPulse.
                  </p>
                )}

                {verifyResult && verifyResult !== "not_found" && (
                  <div className="space-y-2 rounded-2xl bg-well p-4 text-xs">
                    <p className="font-semibold text-ink">
                      {verifyResult.note || "(No note attached)"}
                    </p>
                    <p className="text-muted">{formatUtcTimestamp(verifyResult.timestamp)}</p>
                    <code className="block break-all rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                      {verifyResult.digestHex}
                    </code>
                    {compareMatch !== null && (
                      <div
                        className={`flex items-center gap-1.5 font-semibold ${
                          compareMatch ? "text-success" : "text-danger"
                        }`}
                      >
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {compareMatch
                            ? "Digest matches on-chain record."
                            : "Digest does not match on-chain record."}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {receipts.length > 0 && (
          <section className="pulse-sheet space-y-3 p-6">
            <h2 className="text-sm font-semibold text-ink">Confirmed transactions</h2>
            <div className="divide-y divide-hairline">
              {receipts.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                    <span className="truncate font-medium text-ink">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <a
                      href={stellarExpertTxUrl(item.txHash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      StellarExpert <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                    <a
                      href={item.stellarLabUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-muted hover:text-ink"
                    >
                      Stellar Lab <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-hairline bg-surface">
        <div className="mx-auto flex max-w-[1080px] flex-col gap-2 px-4 py-5 text-xs text-muted sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>TurqPulse on Stellar Protocol 30 Testnet</span>
            {health?.latestLedger && (
              <span className="font-mono tabular-nums">Ledger #{health.latestLedger}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a href={LANDING_URL} target="_blank" rel="noopener noreferrer" className="hover:text-ink">
              turqwallet.xyz
            </a>
            <a
              href={getWebWalletUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink"
            >
              Web Wallet
            </a>
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="hover:text-ink">
              Docs
            </a>
            <a href={`mailto:${SUPPORT_EMAIL}`} className="text-primary hover:underline">
              {SUPPORT_EMAIL}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
