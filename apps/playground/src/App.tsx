import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  LogOut,
  Moon,
  Send,
  Sun,
  Terminal,
  Trash2,
  Wallet,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  DOCS_URL,
  EXTENSION_DOWNLOAD_URL,
  LANDING_URL,
  PULSE_URL,
  STELLAR_TESTNET_PASSPHRASE,
  SUPPORT_EMAIL,
  broadcastSignedTx,
  buildSimulatedXlmTransferXdr,
  fetchRelayerInfo,
  isValidRecipient,
  parseUnits7ToStroops,
  stellarExpertContractUrl,
  truncateAddress,
  type SponsorBroadcastResult,
} from "./lib/playground-chain";
import type {
  TurqAccount,
  TurqNetwork,
  TurqSignedMessage,
  TurqSignedTransaction,
} from "./vite-env";

interface LogEntry {
  id: string;
  time: string;
  level: "event" | "rpc" | "error";
  label: string;
  detail?: string;
}

const SNIPPET_CONNECT = `const account = await window.turq.connect({
  appName: "Turq Playground",
});
const network = await window.turq.getNetwork();`;

const SNIPPET_SIGN_MSG = `const proof = await window.turq.signMessage(
  "Verify ownership on Turq Playground",
  { appName: "Turq Playground" },
);`;

const SNIPPET_SIGN_TX = `const signed = await window.turq.signTransaction(unsignedXdr, {
  appName: "Turq Playground",
  networkPassphrase: "Test SDF Network ; September 2015",
  summary: "Send 0.1 XLM on Stellar Testnet",
});`;

function readInitialTheme(): "dark" | "light" {
  try {
    return localStorage.getItem("turq_playground_theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function nowTime(): string {
  return new Date().toLocaleTimeString([], { hour12: false });
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {});
      }}
      className="inline-flex items-center gap-1 rounded-full bg-well px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:text-ink"
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(readInitialTheme);
  const [providerReady, setProviderReady] = useState(() => Boolean(window.turq?.isTurq));
  const [providerVersion, setProviderVersion] = useState<string | null>(
    () => window.turq?.version ?? null,
  );
  const [account, setAccount] = useState<TurqAccount | null>(null);
  const [network, setNetwork] = useState<TurqNetwork | null>(null);
  const [latestLedger, setLatestLedger] = useState<number | null>(null);

  const [messageInput, setMessageInput] = useState("Verify Smart Account ownership on Turq Playground.");
  const [msgResult, setMsgResult] = useState<TurqSignedMessage | null>(null);

  const [recipientInput, setRecipientInput] = useState("");
  const [amountInput, setAmountInput] = useState("0.1");
  const [signedTx, setSignedTx] = useState<TurqSignedTransaction | null>(null);
  const [broadcastResult, setBroadcastResult] = useState<SponsorBroadcastResult | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const pushLog = useCallback((level: LogEntry["level"], label: string, detail?: string) => {
    setLogs((prev) => [
      { id: `${Date.now()}_${Math.random()}`, time: nowTime(), level, label, detail },
      ...prev.slice(0, 29),
    ]);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem("turq_playground_theme", theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    void fetchRelayerInfo()
      .then((info) => setLatestLedger(info.latestLedger))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const syncProvider = () => {
      if (window.turq?.isTurq) {
        setProviderReady(true);
        setProviderVersion(window.turq.version);
        pushLog("event", "turq#initialized", `window.turq v${window.turq.version} detected`);
        void window.turq
          .getAccount()
          .then((existing) => {
            if (existing?.cAddress) {
              setAccount(existing);
              setRecipientInput((cur) => cur || existing.cAddress);
            }
          })
          .catch(() => {});
      }
    };

    const onAccountsChanged = (payload: unknown) => {
      pushLog("event", "accountsChanged", JSON.stringify(payload));
      const obj = payload as { cAddress?: string } | null;
      if (!obj?.cAddress) {
        setAccount(null);
      } else {
        setAccount((prev) => (prev ? { ...prev, cAddress: obj.cAddress! } : prev));
      }
    };

    const onDisconnect = (payload: unknown) => {
      pushLog("event", "disconnect", JSON.stringify(payload));
      setAccount(null);
      setNetwork(null);
    };

    if (window.turq?.isTurq) {
      syncProvider();
      window.turq.on("accountsChanged", onAccountsChanged);
      window.turq.on("disconnect", onDisconnect);
    }

    const onInit = () => {
      syncProvider();
      window.turq?.on("accountsChanged", onAccountsChanged);
      window.turq?.on("disconnect", onDisconnect);
    };

    window.addEventListener("turq#initialized", onInit);
    const timer = setTimeout(() => {
      if (window.turq?.isTurq && !providerReady) {
        syncProvider();
      }
    }, 1200);

    return () => {
      clearTimeout(timer);
      window.removeEventListener("turq#initialized", onInit);
      window.turq?.off("accountsChanged", onAccountsChanged);
      window.turq?.off("disconnect", onDisconnect);
    };
  }, [providerReady, pushLog]);

  const handleConnect = async () => {
    if (!window.turq?.isTurq) {
      setErrorMsg("Turq Wallet browser extension was not detected in this browser.");
      return;
    }
    setBusy("connect");
    setErrorMsg(null);
    try {
      const acct = await window.turq.connect({ appName: "Turq Playground" });
      const net = await window.turq.getNetwork();
      setAccount(acct);
      setNetwork(net);
      setRecipientInput((cur) => cur || acct.cAddress);
      pushLog("rpc", "connect()", JSON.stringify(acct));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Connection failed.";
      setErrorMsg(msg);
      pushLog("error", "connect()", msg);
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    if (!window.turq?.isTurq) return;
    setBusy("disconnect");
    setErrorMsg(null);
    try {
      const res = await window.turq.disconnect();
      setAccount(null);
      setNetwork(null);
      setSignedTx(null);
      setBroadcastResult(null);
      pushLog("rpc", "disconnect()", JSON.stringify(res));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Disconnect failed.";
      setErrorMsg(msg);
      pushLog("error", "disconnect()", msg);
    } finally {
      setBusy(null);
    }
  };

  const handleSignMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.turq?.isTurq) return;
    setBusy("sign_message");
    setErrorMsg(null);
    setMsgResult(null);
    try {
      const proof = await window.turq.signMessage(messageInput, {
        appName: "Turq Playground",
        summary: "Sign test message with ML-DSA-65",
      });
      setMsgResult(proof);
      pushLog(
        "rpc",
        "signMessage()",
        `sig=${proof.signatureHex.length / 2} B, context=${proof.context}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Message signing declined.";
      setErrorMsg(msg);
      pushLog("error", "signMessage()", msg);
    } finally {
      setBusy(null);
    }
  };

  const handleSignTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.turq?.isTurq || !account) return;
    setBusy("sign_tx");
    setErrorMsg(null);
    setSignedTx(null);
    setBroadcastResult(null);
    try {
      const to = recipientInput.trim();
      if (!isValidRecipient(to)) {
        throw new Error("Enter a valid Stellar G… or C… recipient address.");
      }
      const amountStroops = parseUnits7ToStroops(amountInput);
      const info = await fetchRelayerInfo();
      const unsignedXdr = await buildSimulatedXlmTransferXdr({
        relayerAddress: info.relayerAddress,
        fromCAddress: account.cAddress,
        toAddress: to,
        amountStroops,
      });
      const res = await window.turq.signTransaction(unsignedXdr, {
        appName: "Turq Playground",
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        summary: `Send ${amountInput.trim()} XLM to ${truncateAddress(to, 5, 4)}`,
      });
      setSignedTx(res);
      pushLog(
        "rpc",
        "signTransaction()",
        `signedXdr=${res.signedXdr.length} chars, minResourceFee=${res.minResourceFeeStroops}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Transaction signing failed.";
      setErrorMsg(msg);
      pushLog("error", "signTransaction()", msg);
    } finally {
      setBusy(null);
    }
  };

  const handleBroadcast = async () => {
    if (!signedTx) return;
    setBusy("broadcast");
    setErrorMsg(null);
    try {
      const res = await broadcastSignedTx(signedTx.signedXdr);
      setBroadcastResult(res);
      pushLog("rpc", "POST /api/v1/tx/sponsor", `tx_hash=${res.txHash} ledger=${res.ledger}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Broadcast failed.";
      setErrorMsg(msg);
      pushLog("error", "POST /api/v1/tx/sponsor", msg);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
        <div className="mx-auto flex h-16 max-w-[960px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src={theme === "dark" ? "/brand/dark-mode-logo.png" : "/brand/light-mode-logo.png"}
              alt="Turq Playground"
              className="h-7 w-7 shrink-0 object-contain"
            />
            <span className="truncate text-sm font-semibold text-ink">Turq Playground</span>
            <span className="hidden rounded-full bg-well px-2.5 py-0.5 font-mono text-[11px] text-muted sm:inline-flex">
              window.turq
            </span>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden rounded-full border border-hairline bg-well px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:text-ink sm:inline-flex sm:items-center sm:gap-1"
            >
              Docs <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:text-ink"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[960px] flex-1 space-y-6 px-4 py-8 sm:px-6 sm:py-10">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-[32px]">
            Interactive Extension Playground
          </h1>
          <p className="max-w-[60ch] text-sm text-muted">
            Exercise live <code className="font-mono text-ink">window.turq</code> browser extension
            calls on Stellar Protocol 30 Testnet with real ML-DSA-65 approvals.
          </p>
        </div>

        {/* Provider Status */}
        <section className="pg-sheet flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span
              data-testid="playground-provider-status"
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold ${
                providerReady
                  ? "bg-secondary-container text-on-secondary-container"
                  : "bg-danger-container text-on-danger-container"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${providerReady ? "bg-accent" : "bg-danger"}`}
                aria-hidden="true"
              />
              {providerReady
                ? `Extension detected (v${providerVersion ?? "?"})`
                : "Extension not detected"}
            </span>
            {account && (
              <a
                href={stellarExpertContractUrl(account.cAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-primary hover:underline"
              >
                {truncateAddress(account.cAddress, 6, 5)}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {network && <span className="font-mono text-muted">{network.network}</span>}
          </div>

          {!providerReady ? (
            <a
              href={EXTENSION_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary"
            >
              Install Extension <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : account ? (
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              disabled={busy === "disconnect"}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              data-testid="playground-connect-btn"
              onClick={() => void handleConnect()}
              disabled={busy === "connect"}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
            >
              <Wallet className="h-3.5 w-3.5" />
              {busy === "connect" ? "Connecting…" : "Connect Extension"}
            </button>
          )}
        </section>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="break-words">{errorMsg}</span>
            </div>
            <button type="button" onClick={() => setErrorMsg(null)} className="shrink-0 font-semibold underline">
              Dismiss
            </button>
          </div>
        )}

        {/* 1. Connect & Session */}
        <section className="pg-sheet grid grid-cols-1 gap-5 p-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-6">
            <h2 className="text-base font-semibold text-ink">1. Connect &amp; Session</h2>
            <p className="text-xs leading-relaxed text-muted">
              Opens the extension&apos;s full-view connection screen and returns your Smart Account
              address and ML-DSA-65 public key.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!providerReady || busy === "connect"}
                onClick={() => void handleConnect()}
                className="h-9 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary disabled:opacity-45"
              >
                connect()
              </button>
              <button
                type="button"
                disabled={!providerReady || !account || busy === "disconnect"}
                onClick={() => void handleDisconnect()}
                className="h-9 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high disabled:opacity-45"
              >
                disconnect()
              </button>
            </div>
          </div>
          <div className="space-y-2 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-muted">TypeScript</span>
              <CopyButton text={SNIPPET_CONNECT} />
            </div>
            <pre className="overflow-x-auto rounded-2xl border border-hairline bg-well p-3.5 font-mono text-[11px] text-ink">
              {SNIPPET_CONNECT}
            </pre>
          </div>
        </section>

        {/* 2. Sign Off-Chain Message */}
        <section className="pg-sheet grid grid-cols-1 gap-5 p-6 lg:grid-cols-12">
          <form onSubmit={(e) => void handleSignMessage(e)} className="space-y-3 lg:col-span-6">
            <h2 className="text-base font-semibold text-ink">2. Sign Off-Chain Message</h2>
            <p className="text-xs text-muted">
              Produces a 3,309-byte ML-DSA-65 signature bound to <code className="font-mono text-ink">turq:message:v1</code>.
            </p>
            <textarea
              rows={2}
              value={messageInput}
              onChange={(e) => setMessageInput(e.target.value)}
              className="w-full rounded-2xl border border-hairline bg-well p-3 text-xs text-ink"
            />
            <button
              type="submit"
              disabled={!providerReady || !account || !messageInput.trim() || busy === "sign_message"}
              className="h-9 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary disabled:opacity-45"
            >
              {busy === "sign_message" ? "Awaiting approval…" : "Sign Message"}
            </button>
            {msgResult && (
              <div className="space-y-1.5 rounded-2xl border border-success/30 bg-secondary-container/35 p-3 text-xs">
                <p className="font-semibold text-ink">
                  Signed ({msgResult.signatureHex.length / 2} bytes · {msgResult.context})
                </p>
                <pre className="max-h-32 overflow-auto break-all whitespace-pre-wrap font-mono text-[10px] text-ink">
                  {JSON.stringify(msgResult, null, 2)}
                </pre>
              </div>
            )}
          </form>
          <div className="space-y-2 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-muted">TypeScript</span>
              <CopyButton text={SNIPPET_SIGN_MSG} />
            </div>
            <pre className="overflow-x-auto rounded-2xl border border-hairline bg-well p-3.5 font-mono text-[11px] text-ink">
              {SNIPPET_SIGN_MSG}
            </pre>
          </div>
        </section>

        {/* 3. Sign & Broadcast Soroban Transaction */}
        <section className="pg-sheet grid grid-cols-1 gap-5 p-6 lg:grid-cols-12">
          <form onSubmit={(e) => void handleSignTransaction(e)} className="space-y-3 lg:col-span-6">
            <h2 className="text-base font-semibold text-ink">3. Sign &amp; Broadcast Transaction</h2>
            <p className="text-xs text-muted">
              Simulates a real Native XLM SAC transfer on Stellar Testnet, signs it inside the
              extension, and broadcasts via the sponsored relayer.
            </p>
            <div className="space-y-2">
              <input
                type="text"
                value={recipientInput}
                onChange={(e) => setRecipientInput(e.target.value)}
                placeholder="Recipient C… or G… address"
                spellCheck={false}
                className="w-full rounded-2xl border border-hairline bg-well px-3.5 py-2.5 font-mono text-xs text-ink"
              />
              <input
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.1"
                className="w-full rounded-2xl border border-hairline bg-well px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={!providerReady || !account || busy === "sign_tx"}
                className="h-9 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary disabled:opacity-45"
              >
                {busy === "sign_tx" ? "Preparing & signing…" : "Sign Transaction"}
              </button>
              {signedTx && (
                <button
                  type="button"
                  disabled={busy === "broadcast"}
                  onClick={() => void handleBroadcast()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high disabled:opacity-45"
                >
                  <Send className="h-3.5 w-3.5 text-primary" />
                  {busy === "broadcast" ? "Broadcasting…" : "Broadcast on Testnet"}
                </button>
              )}
            </div>
            {signedTx && !broadcastResult && (
              <div className="rounded-2xl bg-well p-3 text-xs">
                <p className="font-semibold text-ink">
                  Signed XDR ready ({signedTx.minResourceFeeStroops} stroops min fee)
                </p>
              </div>
            )}
            {broadcastResult && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-success/30 bg-secondary-container/40 p-3 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                  <CheckCircle2 className="h-4 w-4 text-success" />
                  Confirmed (ledger #{broadcastResult.ledger})
                </span>
                <a
                  href={broadcastResult.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                >
                  StellarExpert <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </form>
          <div className="space-y-2 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-muted">TypeScript</span>
              <CopyButton text={SNIPPET_SIGN_TX} />
            </div>
            <pre className="overflow-x-auto rounded-2xl border border-hairline bg-well p-3.5 font-mono text-[11px] text-ink">
              {SNIPPET_SIGN_TX}
            </pre>
          </div>
        </section>

        {/* Live Event & RPC Console */}
        <section className="pg-sheet space-y-3 p-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-ink">Live event &amp; RPC log</h2>
            </div>
            <button
              type="button"
              onClick={() => setLogs([])}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1 text-[11px] font-medium text-muted hover:text-ink disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" /> Clear
            </button>
          </div>

          {logs.length === 0 ? (
            <p className="rounded-2xl bg-well p-4 text-xs text-muted">
              Events and RPC results from <code className="font-mono text-ink">window.turq</code>{" "}
              will appear here.
            </p>
          ) : (
            <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-2xl bg-well p-3 font-mono text-[11px]">
              {logs.map((entry) => (
                <div key={entry.id} className="break-all">
                  <span className="text-muted">[{entry.time}]</span>{" "}
                  <span
                    className={
                      entry.level === "error"
                        ? "text-danger"
                        : entry.level === "event"
                          ? "text-accent"
                          : "text-primary"
                    }
                  >
                    {entry.label}
                  </span>
                  {entry.detail ? <span className="text-ink"> · {entry.detail}</span> : null}
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-hairline bg-surface">
        <div className="mx-auto flex max-w-[960px] flex-col gap-2 px-4 py-5 text-xs text-muted sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Turq Developer Playground · Stellar Testnet</span>
            {latestLedger && <span className="font-mono tabular-nums">Ledger #{latestLedger}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a href={LANDING_URL} target="_blank" rel="noopener noreferrer" className="hover:text-ink">
              turqwallet.xyz
            </a>
            <a href={PULSE_URL} target="_blank" rel="noopener noreferrer" className="hover:text-ink">
              TurqPulse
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
