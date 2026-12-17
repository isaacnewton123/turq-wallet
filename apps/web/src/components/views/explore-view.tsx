"use client";

import {
  Compass,
  ExternalLink,
  Link2,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import {
  encodeTypedScVal,
  inspectContractFunctions,
  readSorobanView,
  type ContractSpecFunction,
} from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  formatStroopsToUnits7,
  isValidCAddress,
  parseUnits7ToStroops,
  truncateStrKey,
} from "@/lib/stroops";
import { encodeConnectPayload } from "@/lib/turq-connect";
import type { DappEntry, DappMethodSpec } from "@/lib/types";
import { getApprovalDefaults, useWallet } from "@/context/wallet-context";

type CategoryChip = "all" | "live" | "defi" | "payments" | "oracles" | "rwa" | "agentic";

const CATEGORY_CHIPS: Array<{ id: CategoryChip; label: string }> = [
  { id: "all", label: "All" },
  { id: "live", label: "Live Testnet" },
  { id: "defi", label: "DeFi" },
  { id: "payments", label: "Payments" },
  { id: "oracles", label: "Oracles" },
  { id: "rwa", label: "RWA" },
  { id: "agentic", label: "AI / x402" },
];

const ARG_TYPE_OPTIONS = [
  "address",
  "i128",
  "u128",
  "i64",
  "u64",
  "i32",
  "u32",
  "bool",
  "symbol",
  "string",
  "bytesN32",
  "bytes",
  "option_i128",
  "vec",
];

interface InvokerArgRow {
  name: string;
  type: string;
  value: string;
}

async function sha256HexUtf8(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function ExploreView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    identity,
    pulseContractId,
    relayerGAddress,
    requestTxApproval,
    announceNotice,
  } = useWallet();

  const rawCategory = (searchParams.get("category") ?? "all").toLowerCase();
  const activeCategory: CategoryChip = CATEGORY_CHIPS.some((c) => c.id === rawCategory)
    ? (rawCategory as CategoryChip)
    : "all";

  const [dapps, setDapps] = useState<DappEntry[]>([]);
  const [dappsLoading, setDappsLoading] = useState(true);
  const [dappsError, setDappsError] = useState<string | null>(null);

  // TurqPulse live console state
  const [pulseVaultBalance, setPulseVaultBalance] = useState<string>("0");
  const [pulseAttestation, setPulseAttestation] = useState<Record<string, unknown> | null>(null);
  const [pulseReadBusy, setPulseReadBusy] = useState(false);
  const [pulseReadError, setPulseReadError] = useState<string | null>(null);

  const [depositAmount, setDepositAmount] = useState("10");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [attestTextOrHex, setAttestTextOrHex] = useState("Turq Post-Quantum Verification");
  const [attestNote, setAttestNote] = useState("ML-DSA-65 verified milestone");
  const [pulseActionError, setPulseActionError] = useState<string | null>(null);

  const resolvedPulseId = useMemo(() => {
    if (pulseContractId) return pulseContractId;
    const found = dapps.find((d) => d.id === "turq-pulse")?.contract_id;
    return found ?? null;
  }, [dapps, pulseContractId]);

  // Generic Soroban Contract Invoker state
  const [invokerContractInput, setInvokerContractInput] = useState<string | null>(null);
  const invokerContractId = invokerContractInput ?? resolvedPulseId ?? "";
  const [invokerMethod, setInvokerMethod] = useState<string>("balance_of");
  const [invokerArgs, setInvokerArgs] = useState<InvokerArgRow[]>([
    { name: "user", type: "address", value: identity?.c_address ?? "" },
    { name: "token", type: "address", value: NATIVE_XLM_SAC_TESTNET },
  ]);
  const [inspectedFns, setInspectedFns] = useState<ContractSpecFunction[]>([]);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [readOutput, setReadOutput] = useState<string | null>(null);
  const [invokerError, setInvokerError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void turqApi
      .listDapps()
      .then((entries) => {
        if (active) {
          setDapps(entries);
          setDappsError(null);
        }
      })
      .catch((err) => {
        if (active) setDappsError(formatActionableError(err));
      })
      .finally(() => {
        if (active) setDappsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshPulseState = useCallback(async () => {
    if (!resolvedPulseId || !identity?.c_address) return;
    setPulseReadBusy(true);
    setPulseReadError(null);
    const { rpcUrl, relayerG } = getApprovalDefaults(relayerGAddress);
    try {
      const [balRes, attRes] = await Promise.all([
        readSorobanView({
          rpcUrl,
          sourceGAddress: relayerG,
          contractId: resolvedPulseId,
          method: "balance_of",
          args: [
            encodeTypedScVal("address", identity.c_address),
            encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
          ],
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        }),
        readSorobanView({
          rpcUrl,
          sourceGAddress: relayerG,
          contractId: resolvedPulseId,
          method: "get_attestation",
          args: [encodeTypedScVal("address", identity.c_address)],
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        }),
      ]);
      setPulseVaultBalance(typeof balRes === "string" ? balRes : String(balRes ?? "0"));
      setPulseAttestation(
        attRes && typeof attRes === "object" ? (attRes as Record<string, unknown>) : null,
      );
    } catch (err) {
      setPulseReadError(formatActionableError(err));
    } finally {
      setPulseReadBusy(false);
    }
  }, [identity, relayerGAddress, resolvedPulseId]);

  useEffect(() => {
    const cAddr = identity?.c_address;
    if (!resolvedPulseId || !cAddr) return;
    let active = true;
    const { rpcUrl, relayerG } = getApprovalDefaults(relayerGAddress);
    void Promise.all([
      readSorobanView({
        rpcUrl,
        sourceGAddress: relayerG,
        contractId: resolvedPulseId,
        method: "balance_of",
        args: [
          encodeTypedScVal("address", cAddr),
          encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
        ],
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
      readSorobanView({
        rpcUrl,
        sourceGAddress: relayerG,
        contractId: resolvedPulseId,
        method: "get_attestation",
        args: [encodeTypedScVal("address", cAddr)],
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
    ])
      .then(([balRes, attRes]) => {
        if (!active) return;
        setPulseVaultBalance(typeof balRes === "string" ? balRes : String(balRes ?? "0"));
        setPulseAttestation(
          attRes && typeof attRes === "object" ? (attRes as Record<string, unknown>) : null,
        );
        setPulseReadError(null);
      })
      .catch((err) => {
        if (active) setPulseReadError(formatActionableError(err));
      });
    return () => {
      active = false;
    };
  }, [identity, relayerGAddress, resolvedPulseId]);

  const filteredDapps = useMemo(() => {
    if (activeCategory === "all") return dapps;
    if (activeCategory === "live") return dapps.filter((d) => d.live_on_testnet);
    return dapps.filter((d) => d.category === activeCategory);
  }, [activeCategory, dapps]);

  const verifiedContractIds = useMemo(
    () => new Set(dapps.filter((d) => d.verified && d.contract_id).map((d) => d.contract_id!)),
    [dapps],
  );

  const demoConnectHref = useMemo(() => {
    const payload = encodeConnectPayload({
      method: "turq:sign_message",
      appName: "Turq Ecosystem Demo dApp",
      message: "Verify Turq Connect post-quantum session on Stellar Testnet",
      summary: "Sign off-chain session challenge with ML-DSA-65",
    });
    return `/sign?request=${encodeURIComponent(payload)}`;
  }, []);

  if (!identity) return null;

  const setCategory = (chip: CategoryChip) => {
    router.replace(chip === "all" ? "/explore" : `/explore?category=${chip}`, { scroll: false });
  };

  const handleLoadDappMethod = (entry: DappEntry, method: DappMethodSpec) => {
    if (!entry.contract_id) return;
    setInvokerContractInput(entry.contract_id);
    setInvokerMethod(method.name);
    setInvokerArgs(
      method.args.map((arg) => {
        let value = arg.default ?? "";
        if (arg.autofill === "active_wallet" || arg.autofill === "$WALLET_C_ADDRESS") {
          value = identity.c_address;
        }
        return { name: arg.name, type: arg.type, value };
      }),
    );
    setReadOutput(null);
    setInvokerError(null);
  };

  const handlePulseDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedPulseId) return;
    setPulseActionError(null);
    let stroops: bigint;
    try {
      stroops = parseUnits7ToStroops(depositAmount);
    } catch (err) {
      setPulseActionError(formatActionableError(err));
      return;
    }

    const receipt = await requestTxApproval({
      originLabel: "TurqPulse Vault",
      contractId: resolvedPulseId,
      method: "deposit",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Deposit ${formatStroopsToUnits7(stroops)} XLM into TurqPulse savings vault`,
      balanceDeltaLabel: `-${formatStroopsToUnits7(stroops)} XLM (Vault)`,
      activityKind: "contract_call",
      activityAmountStroops: stroops.toString(),
    });
    if (receipt) {
      await refreshPulseState();
    }
  };

  const handlePulseWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedPulseId) return;
    setPulseActionError(null);
    let stroops: bigint;
    try {
      stroops = parseUnits7ToStroops(withdrawAmount);
    } catch (err) {
      setPulseActionError(formatActionableError(err));
      return;
    }

    const receipt = await requestTxApproval({
      originLabel: "TurqPulse Vault",
      contractId: resolvedPulseId,
      method: "withdraw",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Withdraw ${formatStroopsToUnits7(stroops)} XLM from TurqPulse savings vault`,
      balanceDeltaLabel: `+${formatStroopsToUnits7(stroops)} XLM (Vault)`,
      activityKind: "contract_call",
      activityAmountStroops: stroops.toString(),
    });
    if (receipt) {
      setWithdrawAmount("");
      await refreshPulseState();
    }
  };

  const handlePulseAttest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedPulseId) return;
    setPulseActionError(null);

    const noteClean = attestNote.trim();
    if (new TextEncoder().encode(noteClean).length > 128) {
      setPulseActionError("Attestation note must be 128 bytes or fewer.");
      return;
    }

    const candidate = attestTextOrHex.trim().replace(/^0x/i, "");
    const digestHex = /^[0-9a-fA-F]{64}$/.test(candidate)
      ? candidate.toLowerCase()
      : await sha256HexUtf8(attestTextOrHex);

    const receipt = await requestTxApproval({
      originLabel: "TurqPulse Attestation",
      contractId: resolvedPulseId,
      method: "attest",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("bytesN32", digestHex),
        encodeTypedScVal("string", noteClean),
      ],
      summary: `Publish post-quantum attestation (${digestHex.slice(0, 10)}…)`,
      balanceDeltaLabel: "On-chain digest commitment",
      activityKind: "contract_call",
      activityAmountStroops: "0",
    });
    if (receipt) {
      await refreshPulseState();
    }
  };

  const handleInspectSpec = async () => {
    setInvokerError(null);
    const cid = invokerContractId.trim();
    if (!isValidCAddress(cid)) {
      setInvokerError("Enter a valid C… Soroban contract address to inspect.");
      return;
    }
    setInspectBusy(true);
    try {
      const fns = await inspectContractFunctions(getStellarRpcUrl(), cid);
      setInspectedFns(fns);
      if (fns.length === 0) {
        announceNotice(
          "info",
          "No WASM contractspecv0 section returned by ledger — enter function name & arguments manually.",
        );
      } else {
        const first = fns[0];
        setInvokerMethod(first.name);
        setInvokerArgs(
          first.inputs.map((inp) => ({
            name: inp.name,
            type: inp.type,
            value: inp.type === "address" ? identity.c_address : "",
          })),
        );
      }
    } catch (err) {
      setInvokerError(formatActionableError(err));
    } finally {
      setInspectBusy(false);
    }
  };

  const encodeCurrentArgs = () =>
    invokerArgs.map((arg) => encodeTypedScVal(arg.type, arg.value));

  const handleInvokerRead = async () => {
    setInvokerError(null);
    setReadOutput(null);
    const cid = invokerContractId.trim();
    if (!isValidCAddress(cid)) {
      setInvokerError("Contract ID must be a valid C… address.");
      return;
    }
    try {
      const { rpcUrl, relayerG } = getApprovalDefaults(relayerGAddress);
      const val = await readSorobanView({
        rpcUrl,
        sourceGAddress: relayerG,
        contractId: cid,
        method: invokerMethod.trim(),
        args: encodeCurrentArgs(),
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      });
      setReadOutput(JSON.stringify(val, null, 2));
    } catch (err) {
      setInvokerError(formatActionableError(err));
    }
  };

  const handleInvokerWrite = async () => {
    setInvokerError(null);
    const cid = invokerContractId.trim();
    const fn = invokerMethod.trim();
    if (!isValidCAddress(cid) || !fn) {
      setInvokerError("Provide a valid C… contract ID and function name.");
      return;
    }
    let encodedArgs;
    try {
      encodedArgs = encodeCurrentArgs();
    } catch (err) {
      setInvokerError(formatActionableError(err));
      return;
    }

    const isKnown = verifiedContractIds.has(cid);
    await requestTxApproval({
      originLabel: "Soroban Contract Invoker",
      contractId: cid,
      method: fn,
      args: encodedArgs,
      summary: `Invoke ${fn} on ${truncateStrKey(cid, 6, 6)}`,
      balanceDeltaLabel: "Custom contract invocation",
      riskFlags: isKnown ? [] : ["UNVERIFIED_CONTRACT"],
      activityKind: "contract_call",
      activityAmountStroops: "0",
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-ink">Explore Stellar dApps</h1>
          <p className="text-sm text-muted">
            Curated ecosystem integrations, live TurqPulse Testnet vault, and extensionless Turq Connect.
          </p>
        </div>

        <Link
          href={demoConnectHref}
          className="inline-flex items-center gap-2 rounded-lg border border-turq/40 bg-turq/10 px-3.5 py-2 text-xs font-semibold text-turq transition-colors hover:bg-turq/20"
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
          Launch Turq Connect Demo
        </Link>
      </div>

      {/* Curated Directory */}
      <section className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter dApps by category">
          {CATEGORY_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setCategory(chip.id)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                activeCategory === chip.id
                  ? "border-turq bg-turq text-obsidian"
                  : "border-hairline bg-slate-panel text-muted hover:text-ink"
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {dappsError && (
          <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-4 text-xs text-danger">
            {dappsError}
          </div>
        )}

        {dappsLoading ? (
          <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-xs text-muted">
            Loading Stellar dApps directory…
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {filteredDapps.map((entry) => (
              <article
                key={entry.id}
                className="flex flex-col justify-between rounded-xl border border-hairline bg-slate-panel p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-ink">{entry.name}</h2>
                      <p className="mt-1 text-xs text-muted">{entry.tagline}</p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                        entry.live_on_testnet
                          ? "border-turq/40 bg-turq/10 text-turq"
                          : "border-hairline bg-elevated text-muted"
                      }`}
                    >
                      {entry.live_on_testnet ? "Live on Testnet" : entry.category.toUpperCase()}
                    </span>
                  </div>

                  {entry.contract_id && (
                    <p className="mt-3 font-mono text-[11px] text-ink" translate="no">
                      Contract: {truncateStrKey(entry.contract_id, 8, 8)}
                    </p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {entry.contract_id &&
                      entry.methods.map((m) => (
                        <button
                          key={m.name}
                          type="button"
                          onClick={() => handleLoadDappMethod(entry, m)}
                          className="rounded border border-hairline bg-elevated px-2.5 py-1 font-mono text-[11px] text-turq transition-colors hover:border-turq/60"
                        >
                          {m.name}()
                        </button>
                      ))}
                  </div>
                  <a
                    href={entry.explorer_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink"
                  >
                    Docs <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Integrated TurqPulse Live Console */}
      <section
        data-testid="turq-pulse-console"
        className="rounded-2xl border border-turq/30 bg-slate-panel p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-turq" aria-hidden="true" />
              <h2 className="text-base font-bold text-ink">TurqPulse Live Testnet Console</h2>
            </div>
            <p className="mt-1 font-mono text-xs text-muted" translate="no">
              {resolvedPulseId
                ? `Contract: ${resolvedPulseId}`
                : "TurqPulse contract not bootstrapped yet — deploy a Smart Account or fund relayer first."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshPulseState()}
            disabled={pulseReadBusy || !resolvedPulseId}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-turq/60 disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${pulseReadBusy ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh Pulse State
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-hairline bg-obsidian/70 p-4">
            <p className="text-xs text-muted">Deposited Vault Balance (XLM)</p>
            <p
              data-testid="pulse-vault-balance"
              className="mt-1 font-mono text-2xl font-bold tabular-nums text-turq"
            >
              {formatStroopsToUnits7(pulseVaultBalance)} XLM
            </p>
          </div>
          <div className="rounded-xl border border-hairline bg-obsidian/70 p-4">
            <p className="text-xs text-muted">Latest On-Chain Attestation</p>
            {pulseAttestation ? (
              <div data-testid="pulse-attestation-readout" className="mt-1 space-y-1 text-xs">
                <p className="font-medium text-ink">
                  {String(pulseAttestation.note ?? "(recorded)")}
                </p>
                <p className="font-mono text-[11px] text-muted">
                  Digest: {String(pulseAttestation.digest ?? "").slice(0, 20)}…
                </p>
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">No attestation recorded for this account yet.</p>
            )}
          </div>
        </div>

        {pulseReadError && (
          <p role="alert" className="text-xs text-caution">
            Pulse state lookup: {pulseReadError}
          </p>
        )}
        {pulseActionError && (
          <p role="alert" className="text-xs text-danger">
            {pulseActionError}
          </p>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <form
            onSubmit={(e) => void handlePulseDeposit(e)}
            className="space-y-3 rounded-xl border border-hairline bg-elevated/40 p-4"
          >
            <label htmlFor="pulse-deposit-amount" className="block text-xs font-semibold text-ink">
              Deposit XLM to Vault
            </label>
            <input
              id="pulse-deposit-amount"
              type="text"
              inputMode="decimal"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              placeholder="10"
              className="w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm tabular-nums text-ink"
            />
            <button
              type="submit"
              disabled={!resolvedPulseId}
              className="w-full rounded-lg bg-turq px-3 py-2 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              Deposit to TurqPulse
            </button>
          </form>

          <form
            onSubmit={(e) => void handlePulseWithdraw(e)}
            className="space-y-3 rounded-xl border border-hairline bg-elevated/40 p-4"
          >
            <label htmlFor="pulse-withdraw-amount" className="block text-xs font-semibold text-ink">
              Withdraw XLM from Vault
            </label>
            <input
              id="pulse-withdraw-amount"
              type="text"
              inputMode="decimal"
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value)}
              placeholder="5"
              className="w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm tabular-nums text-ink"
            />
            <button
              type="submit"
              disabled={!resolvedPulseId || !withdrawAmount.trim()}
              className="w-full rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs font-semibold text-ink transition-colors hover:border-turq/60 disabled:opacity-40"
            >
              Withdraw from TurqPulse
            </button>
          </form>

          <form
            onSubmit={(e) => void handlePulseAttest(e)}
            className="space-y-2.5 rounded-xl border border-hairline bg-elevated/40 p-4"
          >
            <label htmlFor="pulse-attest-digest" className="block text-xs font-semibold text-ink">
              Attest Digest or UTF-8 Claim (Auto SHA-256)
            </label>
            <input
              id="pulse-attest-digest"
              type="text"
              value={attestTextOrHex}
              onChange={(e) => setAttestTextOrHex(e.target.value)}
              placeholder="Text or 64-char SHA-256 hex…"
              className="w-full rounded-lg border border-hairline bg-obsidian px-3 py-1.5 text-xs text-ink"
            />
            <label htmlFor="pulse-attest-note" className="sr-only">
              Attestation note
            </label>
            <input
              id="pulse-attest-note"
              type="text"
              value={attestNote}
              onChange={(e) => setAttestNote(e.target.value)}
              placeholder="Short note (<= 128 bytes)…"
              className="w-full rounded-lg border border-hairline bg-obsidian px-3 py-1.5 text-xs text-ink"
            />
            <button
              type="submit"
              disabled={!resolvedPulseId}
              className="w-full rounded-lg border border-turq/50 bg-turq/15 px-3 py-2 text-xs font-semibold text-turq transition-colors hover:bg-turq/25 disabled:opacity-40"
            >
              Publish PQ Attestation
            </button>
          </form>
        </div>
      </section>

      {/* Generic Soroban Contract Invoker */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-turq" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink">Generic Soroban Contract Invoker</h2>
          </div>
          <span className="font-mono text-[11px] text-muted">SEP-0048 Introspection + Typed ScVal</span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="md:col-span-2">
            <label htmlFor="invoker-contract-id" className="block text-xs font-medium text-ink">
              Target Soroban Contract ID (C…)
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="invoker-contract-id"
                type="text"
                value={invokerContractId}
                onChange={(e) => setInvokerContractInput(e.target.value)}
                placeholder="C…"
                spellCheck={false}
                className="flex-1 rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs text-ink"
              />
              <button
                type="button"
                onClick={() => void handleInspectSpec()}
                disabled={inspectBusy}
                className="rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs font-medium text-ink transition-colors hover:border-turq/60"
              >
                {inspectBusy ? "Loading…" : "Load Spec"}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="invoker-method" className="block text-xs font-medium text-ink">
              Method Name
            </label>
            {inspectedFns.length > 0 ? (
              <select
                id="invoker-method"
                value={invokerMethod}
                onChange={(e) => {
                  const chosen = inspectedFns.find((f) => f.name === e.target.value);
                  setInvokerMethod(e.target.value);
                  if (chosen) {
                    setInvokerArgs(
                      chosen.inputs.map((inp) => ({
                        name: inp.name,
                        type: inp.type,
                        value: inp.type === "address" ? identity.c_address : "",
                      })),
                    );
                  }
                }}
                className="mt-1.5 w-full rounded-lg border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-ink"
              >
                {inspectedFns.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="invoker-method"
                type="text"
                value={invokerMethod}
                onChange={(e) => setInvokerMethod(e.target.value)}
                placeholder="function_name"
                className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs text-ink"
              />
            )}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted">Typed ScVal Arguments</span>
            <button
              type="button"
              onClick={() =>
                setInvokerArgs((prev) => [
                  ...prev,
                  { name: `arg${prev.length}`, type: "string", value: "" },
                ])
              }
              className="inline-flex items-center gap-1 rounded border border-hairline bg-elevated px-2.5 py-1 text-xs text-ink hover:border-turq/60"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              Add Argument
            </button>
          </div>

          {invokerArgs.map((arg, idx) => (
            <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                aria-label={`Argument ${idx + 1} label`}
                type="text"
                value={arg.name}
                onChange={(e) =>
                  setInvokerArgs((prev) =>
                    prev.map((row, rIdx) => (rIdx === idx ? { ...row, name: e.target.value } : row)),
                  )
                }
                placeholder="arg"
                className="rounded-lg border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-xs text-muted sm:col-span-3"
              />
              <select
                aria-label={`Argument ${idx + 1} type`}
                value={arg.type}
                onChange={(e) =>
                  setInvokerArgs((prev) =>
                    prev.map((row, rIdx) => (rIdx === idx ? { ...row, type: e.target.value } : row)),
                  )
                }
                className="rounded-lg border border-hairline bg-elevated px-2.5 py-1.5 font-mono text-xs text-ink sm:col-span-3"
              >
                {ARG_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <div className="flex gap-1.5 sm:col-span-6">
                <input
                  aria-label={`Argument ${idx + 1} value`}
                  type="text"
                  value={arg.value}
                  onChange={(e) =>
                    setInvokerArgs((prev) =>
                      prev.map((row, rIdx) => (rIdx === idx ? { ...row, value: e.target.value } : row)),
                    )
                  }
                  placeholder="Value…"
                  className="flex-1 rounded-lg border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={() =>
                    setInvokerArgs((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                  }
                  aria-label={`Remove argument ${idx + 1}`}
                  className="rounded-lg border border-hairline bg-elevated px-2.5 text-muted hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {invokerError && (
          <div role="alert" className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
            {invokerError}
          </div>
        )}

        {readOutput !== null && (
          <div className="rounded-lg border border-hairline bg-obsidian p-3 text-xs">
            <p className="font-semibold text-turq">Simulated Read-Only Return Value</p>
            <pre className="mt-1 overflow-auto font-mono text-[11px] text-ink">{readOutput}</pre>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2.5">
          <button
            type="button"
            onClick={() => void handleInvokerRead()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-4 py-2 text-xs font-semibold text-ink transition-colors hover:border-turq/60"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Simulate Read-Only
          </button>
          <button
            type="button"
            onClick={() => void handleInvokerWrite()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-turq px-4 py-2 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Sign & Sponsor (ML-DSA-65)
          </button>
        </div>
      </section>
    </div>
  );
}
