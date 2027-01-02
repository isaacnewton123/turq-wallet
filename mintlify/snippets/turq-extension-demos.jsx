const SEP60_ANNOUNCE_EVENT = "sep0060:announceProvider";
const SEP60_REQUEST_EVENT = "sep0060:requestProvider";
const TURQ_WALLET_RDNS = "xyz.turqwallet";

const turqSep60State = {
  started: false,
  byUuid: new Map(),
  subscribers: new Set(),
};

const isValidSep60Detail = (detail) => {
  if (!detail || typeof detail !== "object") return false;
  const info = detail.info;
  const provider = detail.provider;
  if (!info || typeof info !== "object" || !provider || typeof provider !== "object") {
    return false;
  }
  if (typeof info.uuid !== "string" || !info.uuid.trim()) return false;
  if (typeof info.name !== "string" || !info.name.trim()) return false;
  if (typeof info.rdns !== "string" || !info.rdns.includes(".")) return false;
  if (
    typeof info.icon !== "string" ||
    !/^data:image\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;[^,]*)?,/i.test(info.icon)
  ) {
    return false;
  }
  return (
    typeof provider.getAddress === "function" &&
    typeof provider.getNetwork === "function" &&
    typeof provider.signTransaction === "function" &&
    typeof provider.signAuthEntry === "function" &&
    typeof provider.signMessage === "function"
  );
};

const getTurqSep60Detail = () => {
  for (const detail of turqSep60State.byUuid.values()) {
    if (String(detail.info.rdns).toLowerCase() === TURQ_WALLET_RDNS) {
      return detail;
    }
  }
  return null;
};

const ensureTurqSep60Discovery = () => {
  if (typeof window === "undefined") return;
  if (!turqSep60State.started) {
    turqSep60State.started = true;
    window.addEventListener(SEP60_ANNOUNCE_EVENT, (ev) => {
      const detail = ev && ev.detail;
      if (!isValidSep60Detail(detail)) return;
      if (turqSep60State.byUuid.has(detail.info.uuid)) return;
      turqSep60State.byUuid.set(detail.info.uuid, detail);
      for (const cb of turqSep60State.subscribers) {
        try {
          cb(detail);
        } catch {
          // Ignore subscriber errors
        }
      }
    });
  }
  window.dispatchEvent(new Event(SEP60_REQUEST_EVENT));
};

const subscribeTurqSep60 = (cb) => {
  ensureTurqSep60Discovery();
  turqSep60State.subscribers.add(cb);
  return () => {
    turqSep60State.subscribers.delete(cb);
  };
};

const getBase64ByteLength = (b64) => {
  if (!b64 || typeof b64 !== "string") return 0;
  try {
    return atob(b64).length;
  } catch {
    return 0;
  }
};

export const TurqConnectInline = () => {
  const [providerReady, setProviderReady] = useState(false);
  const [providerVersion, setProviderVersion] = useState(null);
  const [providerTransport, setProviderTransport] = useState(null);
  const [account, setAccount] = useState(null);
  const [network, setNetwork] = useState(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [logs, setLogs] = useState([]);

  const pushLog = useCallback((level, label, detail) => {
    const time = new Date().toLocaleTimeString([], { hour12: false });
    setLogs((prev) => [
      { id: String(Date.now()) + "_" + String(Math.random()), time, level, label, detail },
      ...prev.slice(0, 14),
    ]);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let active = true;

    const syncFromProvider = () => {
      const sep60 = getTurqSep60Detail();
      const hasLegacy = Boolean(window.turq && window.turq.isTurq);
      if (!sep60 && !hasLegacy) return;
      setProviderReady(true);
      setProviderVersion(
        (sep60 && sep60.info.version) || (hasLegacy && window.turq.version) || null,
      );
      setProviderTransport(sep60 ? "SEP-60" : "window.turq");
      if (hasLegacy) {
        window.turq
          .getAccount()
          .then((existing) => {
            if (!active) return;
            if (existing && existing.cAddress) {
              setAccount(existing);
              const netPromise = sep60
                ? sep60.provider.getNetwork()
                : window.turq.getNetwork();
              netPromise
                .then((net) => {
                  if (active && net) setNetwork(net);
                })
                .catch(() => {});
            } else {
              setAccount(null);
              setNetwork(null);
            }
          })
          .catch(() => {});
      }
    };

    const onInit = () => {
      if (window.turq && window.turq.isTurq) {
        pushLog("event", "turq#initialized", "window.turq v" + String(window.turq.version || ""));
      }
      syncFromProvider();
    };

    const onDocsSync = () => syncFromProvider();

    const onAccountsChanged = (payload) => {
      pushLog("event", "accountsChanged", JSON.stringify(payload));
      syncFromProvider();
    };

    const onDisconnect = (payload) => {
      pushLog("event", "disconnect", JSON.stringify(payload));
      setAccount(null);
      setNetwork(null);
    };

    const attachProviderListeners = () => {
      if (!window.turq || !window.turq.isTurq) return;
      window.turq.on("accountsChanged", onAccountsChanged);
      window.turq.on("disconnect", onDisconnect);
    };

    const unsubscribeSep60 = subscribeTurqSep60((detail) => {
      if (String(detail.info.rdns).toLowerCase() === TURQ_WALLET_RDNS) {
        pushLog(
          "event",
          "sep0060:announceProvider",
          String(detail.info.rdns) + " v" + String(detail.info.version || ""),
        );
        syncFromProvider();
      }
    });

    const initialSep60 = getTurqSep60Detail();
    if (initialSep60) {
      pushLog(
        "event",
        "sep0060:announceProvider",
        String(initialSep60.info.rdns) + " v" + String(initialSep60.info.version || ""),
      );
      syncFromProvider();
    }

    if (window.turq && window.turq.isTurq) {
      if (!initialSep60) onInit();
      else syncFromProvider();
      attachProviderListeners();
    }

    const onWindowInit = () => {
      onInit();
      attachProviderListeners();
    };

    window.addEventListener("turq#initialized", onWindowInit);
    window.addEventListener("turq:docs-sync", onDocsSync);
    const timer = window.setTimeout(() => {
      if (active) {
        ensureTurqSep60Discovery();
        syncFromProvider();
        attachProviderListeners();
      }
    }, 1000);

    return () => {
      active = false;
      unsubscribeSep60();
      window.clearTimeout(timer);
      window.removeEventListener("turq#initialized", onWindowInit);
      window.removeEventListener("turq:docs-sync", onDocsSync);
      if (window.turq && window.turq.isTurq) {
        window.turq.off("accountsChanged", onAccountsChanged);
        window.turq.off("disconnect", onDisconnect);
      }
    };
  }, [pushLog]);

  const handleConnect = async () => {
    const sep60 = getTurqSep60Detail();
    const hasLegacy = typeof window !== "undefined" && Boolean(window.turq && window.turq.isTurq);
    if (!sep60 && !hasLegacy) {
      setErrorMsg("Turq Wallet browser extension was not detected in this browser.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      let acct;
      let net;
      if (sep60) {
        const res = await sep60.provider.getAddress();
        acct = {
          cAddress: res.address,
          publicKeyHex: res.publicKeyHex || "",
          network: res.network || "stellar:testnet",
        };
        net = await sep60.provider.getNetwork();
        pushLog("rpc", "sep60.getAddress()", acct.cAddress);
      } else {
        acct = await window.turq.connect({ appName: "Turq Docs" });
        net = await window.turq.getNetwork();
        pushLog("rpc", "connect()", acct.cAddress);
      }
      setAccount(acct);
      setNetwork(net);
      window.dispatchEvent(new CustomEvent("turq:docs-sync"));
    } catch (err) {
      const msg = err && err.message ? err.message : "Connection declined.";
      setErrorMsg(msg);
      pushLog("error", sep60 ? "sep60.getAddress()" : "connect()", msg);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (typeof window === "undefined" || !window.turq || !window.turq.isTurq) {
      setAccount(null);
      setNetwork(null);
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await window.turq.disconnect();
      setAccount(null);
      setNetwork(null);
      pushLog("rpc", "disconnect()", "Session cleared");
      window.dispatchEvent(new CustomEvent("turq:docs-sync"));
    } catch (err) {
      const msg = err && err.message ? err.message : "Disconnect failed.";
      setErrorMsg(msg);
      pushLog("error", "disconnect()", msg);
    } finally {
      setBusy(false);
    }
  };

  const truncateAddr = (addr) =>
    addr && addr.length > 14 ? addr.slice(0, 6) + "..." + addr.slice(-5) : addr || "";

  return (
    <div className="not-prose my-5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-5 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <span className="font-mono text-[11px] font-semibold tracking-wider text-sky-700 dark:text-sky-400">
          LIVE EXTENSION · CONNECT &amp; DISCONNECT
        </span>
        <span
          data-testid="docs-provider-badge"
          className={
            providerReady
              ? "inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
              : "inline-flex items-center gap-1.5 rounded-full bg-zinc-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300"
          }
        >
          <span
            className={
              providerReady
                ? "h-1.5 w-1.5 rounded-full bg-emerald-500"
                : "h-1.5 w-1.5 rounded-full bg-zinc-400"
            }
          />
          {providerReady
            ? "Extension detected (v" +
              String(providerVersion || "?") +
              (providerTransport ? " · " + providerTransport : "") +
              ")"
            : "Extension not detected"}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          data-testid="docs-connect-btn"
          disabled={!providerReady || busy}
          onClick={handleConnect}
          className="inline-flex h-9 cursor-pointer items-center justify-center rounded-full bg-sky-700 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-zinc-950"
        >
          {busy ? "Working..." : "Connect Wallet"}
        </button>
        <button
          type="button"
          data-testid="docs-disconnect-btn"
          disabled={!providerReady || !account || busy}
          onClick={handleDisconnect}
          className="inline-flex h-9 cursor-pointer items-center justify-center rounded-full border border-zinc-300 bg-white px-4 text-xs font-semibold text-zinc-900 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
        >
          Disconnect
        </button>
        {!providerReady && (
          <a
            href="https://github.com/isaacnewton123/turq-wallet/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-sky-700 underline underline-offset-4 dark:text-sky-400"
          >
            Install extension
          </a>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}

      {account && (
        <div className="mt-4 grid grid-cols-1 gap-2 rounded-xl border border-zinc-200 bg-white p-3.5 text-xs sm:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-950/60">
          <div className="min-w-0">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Smart Account</div>
            <div
              data-testid="docs-connected-address"
              title={account.cAddress}
              className="mt-0.5 truncate font-mono font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {truncateAddr(account.cAddress)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Network</div>
            <div className="mt-0.5 truncate font-mono font-medium text-zinc-900 dark:text-zinc-100">
              {network && network.network ? network.network : account.network || "stellar:testnet"}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Public Key</div>
            <div className="mt-0.5 truncate font-mono font-medium text-zinc-900 dark:text-zinc-100">
              {account.publicKeyHex
                ? "ML-DSA-65 (" + String(account.publicKeyHex.length / 2) + " B)"
                : "ML-DSA-65"}
            </div>
          </div>
        </div>
      )}

      <div className="mt-4 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
          <span>Event &amp; RPC log</span>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => setLogs([])}
              className="cursor-pointer font-medium hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Clear
            </button>
          )}
        </div>
        {logs.length === 0 ? (
          <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            Provider events and RPC results appear here.
          </div>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px]">
            {logs.map((entry) => (
              <div key={entry.id} className="break-all">
                <span className="text-zinc-400">[{entry.time}]</span>{" "}
                <span
                  className={
                    entry.level === "error"
                      ? "text-red-600 dark:text-red-400"
                      : entry.level === "event"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-sky-700 dark:text-sky-400"
                  }
                >
                  {entry.label}
                </span>
                {entry.detail ? <span> {" · "} {entry.detail}</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export const TurqSignMessageInline = () => {
  const [providerReady, setProviderReady] = useState(false);
  const [account, setAccount] = useState(null);
  const [message, setMessage] = useState("Verify Smart Account ownership on docs.turqwallet.xyz");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let active = true;

    const syncFromProvider = () => {
      const sep60 = getTurqSep60Detail();
      const hasLegacy = Boolean(window.turq && window.turq.isTurq);
      if (!sep60 && !hasLegacy) return;
      setProviderReady(true);
      if (hasLegacy) {
        window.turq
          .getAccount()
          .then((existing) => {
            if (active) setAccount(existing && existing.cAddress ? existing : null);
          })
          .catch(() => {});
      }
    };

    const onDisconnect = () => setAccount(null);
    const onChange = () => syncFromProvider();

    const unsubscribeSep60 = subscribeTurqSep60((detail) => {
      if (String(detail.info.rdns).toLowerCase() === TURQ_WALLET_RDNS) {
        syncFromProvider();
      }
    });

    if (getTurqSep60Detail() || (window.turq && window.turq.isTurq)) {
      syncFromProvider();
    }
    if (window.turq && window.turq.isTurq) {
      window.turq.on("accountsChanged", onChange);
      window.turq.on("disconnect", onDisconnect);
    }

    const onInit = () => {
      syncFromProvider();
      if (window.turq && window.turq.isTurq) {
        window.turq.on("accountsChanged", onChange);
        window.turq.on("disconnect", onDisconnect);
      }
    };

    window.addEventListener("turq#initialized", onInit);
    window.addEventListener("turq:docs-sync", onChange);
    const timer = window.setTimeout(() => {
      if (active) {
        ensureTurqSep60Discovery();
        syncFromProvider();
      }
    }, 1000);

    return () => {
      active = false;
      unsubscribeSep60();
      window.clearTimeout(timer);
      window.removeEventListener("turq#initialized", onInit);
      window.removeEventListener("turq:docs-sync", onChange);
      if (window.turq && window.turq.isTurq) {
        window.turq.off("accountsChanged", onChange);
        window.turq.off("disconnect", onDisconnect);
      }
    };
  }, []);

  const handleSign = async () => {
    const sep60 = getTurqSep60Detail();
    const hasLegacy = typeof window !== "undefined" && Boolean(window.turq && window.turq.isTurq);
    if (!sep60 && !hasLegacy) {
      setErrorMsg("Turq Wallet browser extension was not detected in this browser.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setResult(null);
    try {
      let current = account;
      if (!current || !current.cAddress) {
        if (sep60) {
          const res = await sep60.provider.getAddress();
          current = {
            cAddress: res.address,
            publicKeyHex: res.publicKeyHex || "",
            network: res.network || "stellar:testnet",
          };
        } else {
          current = await window.turq.connect({ appName: "Turq Docs" });
        }
        setAccount(current);
        window.dispatchEvent(new CustomEvent("turq:docs-sync"));
      }
      const proof = sep60
        ? await sep60.provider.signMessage(message, { address: current.cAddress })
        : await window.turq.signMessage(message, {
            appName: "Turq Docs",
            summary: "Sign test message on docs.turqwallet.xyz",
          });
      setResult(proof);
    } catch (err) {
      setErrorMsg(err && err.message ? err.message : "Message signing declined.");
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = () => {
    if (!result || typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(JSON.stringify(result, null, 2))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  const shortAddr =
    account && account.cAddress
      ? account.cAddress.slice(0, 6) + "..." + account.cAddress.slice(-5)
      : null;

  return (
    <div className="not-prose my-5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-5 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <span className="font-mono text-[11px] font-semibold tracking-wider text-sky-700 dark:text-sky-400">
          LIVE EXTENSION · SIGN MESSAGE (turq:message:v1)
        </span>
        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          {shortAddr ? "Connected: " + shortAddr : "Will prompt connection first"}
        </span>
      </div>

      <div className="mt-4 space-y-3">
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Message to sign
          <textarea
            rows={2}
            data-testid="docs-message-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 focus:border-sky-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="docs-sign-message-btn"
            disabled={!providerReady || !message.trim() || busy}
            onClick={handleSign}
            className="inline-flex h-9 cursor-pointer items-center justify-center rounded-full bg-sky-700 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-zinc-950"
          >
            {busy ? "Awaiting approval..." : "Sign Message"}
          </button>
          {!providerReady && (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              Install the Turq Wallet extension to run this control.
            </span>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {errorMsg}
          </div>
        )}

        {result && (
          <div
            data-testid="docs-sign-message-result"
            className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                Signed (
                {String(
                  result.signatureHex
                    ? result.signatureHex.length / 2
                    : getBase64ByteLength(result.signedMessage),
                )}{" "}
                bytes · {result.context || "turq:message:v1"})
              </span>
              <button
                type="button"
                onClick={handleCopy}
                className="cursor-pointer rounded-full border border-zinc-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                {copied ? "Copied" : "Copy JSON"}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1.5 font-mono text-[11px] text-zinc-700 sm:grid-cols-2 dark:text-zinc-300">
              <div className="truncate">Domain: {result.domain}</div>
              <div className="truncate">Timestamp: {String(result.timestamp)}</div>
            </div>
            <pre className="max-h-32 overflow-auto break-all whitespace-pre-wrap rounded-lg border border-zinc-200 bg-white p-2.5 font-mono text-[10px] text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-200">
              {JSON.stringify(result, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};

export const TurqSignTransactionInline = () => {
  const API_URL = "https://api.turqwallet.xyz";
  const NATIVE_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const PASSPHRASE = "Test SDF Network ; September 2015";

  const [providerReady, setProviderReady] = useState(false);
  const [account, setAccount] = useState(null);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("0.5");
  const [busyStep, setBusyStep] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [signedTx, setSignedTx] = useState(null);
  const [broadcast, setBroadcast] = useState(null);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let active = true;

    const syncFromProvider = () => {
      const sep60 = getTurqSep60Detail();
      const hasLegacy = Boolean(window.turq && window.turq.isTurq);
      if (!sep60 && !hasLegacy) return;
      setProviderReady(true);
      if (hasLegacy) {
        window.turq
          .getAccount()
          .then((existing) => {
            if (!active) return;
            if (existing && existing.cAddress) {
              setAccount(existing);
              setRecipient((cur) => cur || existing.cAddress);
            } else {
              setAccount(null);
            }
          })
          .catch(() => {});
      }
    };

    const onDisconnect = () => {
      setAccount(null);
      setSignedTx(null);
      setBroadcast(null);
    };
    const onChange = () => syncFromProvider();

    const unsubscribeSep60 = subscribeTurqSep60((detail) => {
      if (String(detail.info.rdns).toLowerCase() === TURQ_WALLET_RDNS) {
        syncFromProvider();
      }
    });

    if (getTurqSep60Detail() || (window.turq && window.turq.isTurq)) {
      syncFromProvider();
    }
    if (window.turq && window.turq.isTurq) {
      window.turq.on("accountsChanged", onChange);
      window.turq.on("disconnect", onDisconnect);
    }

    const onInit = () => {
      syncFromProvider();
      if (window.turq && window.turq.isTurq) {
        window.turq.on("accountsChanged", onChange);
        window.turq.on("disconnect", onDisconnect);
      }
    };

    window.addEventListener("turq#initialized", onInit);
    window.addEventListener("turq:docs-sync", onChange);
    const timer = window.setTimeout(() => {
      if (active) {
        ensureTurqSep60Discovery();
        syncFromProvider();
      }
    }, 1000);

    return () => {
      active = false;
      unsubscribeSep60();
      window.clearTimeout(timer);
      window.removeEventListener("turq#initialized", onInit);
      window.removeEventListener("turq:docs-sync", onChange);
      if (window.turq && window.turq.isTurq) {
        window.turq.off("accountsChanged", onChange);
        window.turq.off("disconnect", onDisconnect);
      }
    };
  }, []);

  const parseXlmToStroops = (raw) => {
    const trimmed = String(raw || "").trim();
    if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
      throw new Error("Enter a positive amount with up to 7 decimal places.");
    }
    const parts = trimmed.split(".");
    const whole = parts[0];
    const frac = (parts[1] || "").padEnd(7, "0");
    const stroops = BigInt(whole) * 10000000n + BigInt(frac);
    if (stroops <= 0n) {
      throw new Error("Amount must be greater than zero.");
    }
    return stroops.toString();
  };

  const isValidStellarAddress = (addr) => /^[GC][A-Z2-7]{55}$/.test(String(addr || "").trim());

  const handlePrepareAndSign = async () => {
    const sep60 = getTurqSep60Detail();
    const hasLegacy = typeof window !== "undefined" && Boolean(window.turq && window.turq.isTurq);
    if (!sep60 && !hasLegacy) {
      setErrorMsg("Turq Wallet browser extension was not detected in this browser.");
      return;
    }
    setBusyStep("Preparing transaction on Stellar Testnet...");
    setErrorMsg(null);
    setSignedTx(null);
    setBroadcast(null);
    try {
      let current = account;
      if (!current || !current.cAddress) {
        if (sep60) {
          const res = await sep60.provider.getAddress();
          current = {
            cAddress: res.address,
            publicKeyHex: res.publicKeyHex || "",
            network: res.network || "stellar:testnet",
          };
        } else {
          current = await window.turq.connect({ appName: "Turq Docs" });
        }
        setAccount(current);
        window.dispatchEvent(new CustomEvent("turq:docs-sync"));
      }
      const target = recipient.trim() || current.cAddress;
      if (!isValidStellarAddress(target)) {
        throw new Error("Enter a valid Stellar G... or C... recipient address.");
      }
      const stroops = parseXlmToStroops(amount);
      const prepRes = await fetch(API_URL + "/api/v1/tx/prepare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contract_id: NATIVE_XLM_SAC,
          method: "transfer",
          args: [
            { type: "address", value: current.cAddress },
            { type: "address", value: target },
            { type: "i128", value: stroops },
          ],
        }),
      });
      const prepText = await prepRes.text();
      let prepJson = {};
      try {
        prepJson = prepText ? JSON.parse(prepText) : {};
      } catch {
        prepJson = { message: prepText };
      }
      if (!prepRes.ok || !prepJson.unsigned_tx_xdr) {
        throw new Error(
          (prepJson.error && prepJson.error.message) ||
            prepJson.message ||
            "Transaction simulation failed (HTTP " + String(prepRes.status) + ").",
        );
      }

      setBusyStep("Approve and sign in Turq Wallet...");
      const signed = sep60
        ? await sep60.provider.signTransaction(prepJson.unsigned_tx_xdr, {
            networkPassphrase: PASSPHRASE,
            address: current.cAddress,
          })
        : await window.turq.signTransaction(prepJson.unsigned_tx_xdr, {
            appName: "Turq Docs",
            networkPassphrase: PASSPHRASE,
            summary: "Send " + amount.trim() + " XLM from Turq Docs",
          });
      setSignedTx(signed);
      setRecipient(target);
    } catch (err) {
      setErrorMsg(err && err.message ? err.message : "Transaction signing failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleBroadcast = async () => {
    const signedXdr = signedTx && (signedTx.signedTxXdr || signedTx.signedXdr);
    if (!signedXdr) return;
    setBusyStep("Broadcasting sponsored transaction...");
    setErrorMsg(null);
    try {
      const res = await fetch(API_URL + "/api/v1/tx/sponsor", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signed_tx_xdr: signedXdr }),
      });
      const rawText = await res.text();
      let body = {};
      try {
        body = rawText ? JSON.parse(rawText) : {};
      } catch {
        body = { message: rawText };
      }
      if (!res.ok || !body.tx_hash) {
        throw new Error(
          (body.error && body.error.message) ||
            body.message ||
            "Broadcast failed (HTTP " + String(res.status) + ").",
        );
      }
      setBroadcast({
        txHash: body.tx_hash,
        ledger: body.ledger || 0,
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/" + body.tx_hash,
      });
    } catch (err) {
      setErrorMsg(err && err.message ? err.message : "Broadcast failed.");
    } finally {
      setBusyStep(null);
    }
  };

  const handleCopyHash = () => {
    if (!broadcast || typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(broadcast.txHash)
      .then(() => {
        setCopiedHash(true);
        window.setTimeout(() => setCopiedHash(false), 1500);
      })
      .catch(() => {});
  };

  const shortAddr =
    account && account.cAddress
      ? account.cAddress.slice(0, 6) + "..." + account.cAddress.slice(-5)
      : null;

  return (
    <div className="not-prose my-5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-5 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <span className="font-mono text-[11px] font-semibold tracking-wider text-sky-700 dark:text-sky-400">
          LIVE EXTENSION · APPROVE, SIGN &amp; BROADCAST TRANSACTION
        </span>
        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          {shortAddr ? "Connected: " + shortAddr : "Will prompt connection first"}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="block text-xs font-medium text-zinc-700 sm:col-span-2 dark:text-zinc-300">
          Recipient (C... or G...)
          <input
            type="text"
            data-testid="docs-tx-recipient"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="Defaults to your connected C... address"
            spellCheck={false}
            className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-mono text-xs text-zinc-900 focus:border-sky-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100"
          />
        </label>
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Amount (XLM)
          <input
            type="text"
            inputMode="decimal"
            data-testid="docs-tx-amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.5"
            className="mt-1.5 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-mono text-xs tabular-nums text-zinc-900 focus:border-sky-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100"
          />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          data-testid="docs-sign-tx-btn"
          disabled={!providerReady || Boolean(busyStep)}
          onClick={handlePrepareAndSign}
          className="inline-flex h-9 cursor-pointer items-center justify-center rounded-full bg-sky-700 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-zinc-950"
        >
          Approve &amp; Sign Transaction
        </button>
        {signedTx && !broadcast && (
          <button
            type="button"
            data-testid="docs-broadcast-tx-btn"
            disabled={Boolean(busyStep)}
            onClick={handleBroadcast}
            className="inline-flex h-9 cursor-pointer items-center justify-center rounded-full border border-zinc-300 bg-white px-4 text-xs font-semibold text-zinc-900 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            Broadcast on Testnet
          </button>
        )}
        {busyStep && (
          <span className="text-xs font-medium text-sky-700 dark:text-sky-400">{busyStep}</span>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}

      {signedTx && !broadcast && (
        <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-3 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300">
          Signed XDR ready ({String(signedTx.minResourceFeeStroops || "0")} stroops min resource
          fee). Click <strong>Broadcast on Testnet</strong> to submit via the sponsored relayer.
        </div>
      )}

      {broadcast && (
        <div
          data-testid="docs-tx-confirmed"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs"
        >
          <div className="min-w-0">
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">
              Confirmed on Stellar Testnet (ledger #{String(broadcast.ledger)})
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
              {broadcast.txHash}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopyHash}
              className="cursor-pointer rounded-full border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              {copiedHash ? "Copied" : "Copy hash"}
            </button>
            <a
              href={broadcast.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full bg-emerald-700 px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90 dark:bg-emerald-500 dark:text-zinc-950"
            >
              View on StellarExpert
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
