"use client";

import {
  ChevronDown,
  ExternalLink,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { TechDetails } from "@/components/tech-details";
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
  formatFriendlyAmount,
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
  { id: "live", label: "Live now" },
  { id: "defi", label: "Savings & DeFi" },
  { id: "payments", label: "Payments" },
  { id: "oracles", label: "Data" },
  { id: "rwa", label: "Assets" },
  { id: "agentic", label: "AI" },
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
  const [searchQuery, setSearchQuery] = useState("");
  const [searchNotice, setSearchNotice] = useState<string | null>(null);

  // Turq Pulse console state
  const [pulseVaultBalance, setPulseVaultBalance] = useState<string>("0");
  const [pulseAttestation, setPulseAttestation] = useState<Record<string, unknown> | null>(null);
  const [pulseReadBusy, setPulseReadBusy] = useState(false);
  const [pulseReadError, setPulseReadError] = useState<string | null>(null);

  const [depositAmount, setDepositAmount] = useState("10");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [attestTextOrHex, setAttestTextOrHex] = useState("Turq Post-Quantum Verification");
  const [attestNote, setAttestNote] = useState("Verified on Stellar Testnet");
  const [pulseActionError, setPulseActionError] = useState<string | null>(null);

  const resolvedPulseId = useMemo(() => {
    if (pulseContractId) return pulseContractId;
    const found = dapps.find((d) => d.id === "turq-pulse")?.contract_id;
    return found ?? null;
  }, [dapps, pulseContractId]);

  // Developer / custom contract drawer state
  const [devToolsOpen, setDevToolsOpen] = useState(false);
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
  const [openArgTypeIdx, setOpenArgTypeIdx] = useState<number | null>(null);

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
    const q = searchQuery.trim().toLowerCase();
    return dapps.filter((d) => {
      const catMatch =
        activeCategory === "all"
          ? true
          : activeCategory === "live"
            ? d.live_on_testnet
            : d.category === activeCategory;
      if (!catMatch) return false;
      if (!q) return true;
      const haystack = `${d.name} ${d.tagline} ${d.explorer_url} ${d.contract_id ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [activeCategory, dapps, searchQuery]);

  const verifiedContractIds = useMemo(
    () => new Set(dapps.filter((d) => d.verified && d.contract_id).map((d) => d.contract_id!)),
    [dapps],
  );

  const demoConnectHref = useMemo(() => {
    const payload = encodeConnectPayload({
      method: "turq:sign_message",
      appName: "Turq Demo App",
      message: "Confirm session with Turq Connect on Stellar Testnet",
      summary: "Sign login proof for Turq Demo App",
    });
    return `/sign?request=${encodeURIComponent(payload)}`;
  }, []);

  if (!identity) return null;

  const setCategory = (chip: CategoryChip) => {
    router.replace(chip === "all" ? "/explore" : `/explore?category=${chip}`, { scroll: false });
  };

  const handleLoadDappMethod = (entry: DappEntry, method: DappMethodSpec) => {
    if (!entry.contract_id) return;
    setDevToolsOpen(true);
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
      originLabel: "Turq Pulse Vault",
      contractId: resolvedPulseId,
      method: "deposit",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Save ${formatFriendlyAmount(stroops)} XLM into Turq Pulse vault`,
      balanceDeltaLabel: `-${formatFriendlyAmount(stroops)} XLM (to vault)`,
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
      originLabel: "Turq Pulse Vault",
      contractId: resolvedPulseId,
      method: "withdraw",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", NATIVE_XLM_SAC_TESTNET),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Withdraw ${formatFriendlyAmount(stroops)} XLM from Turq Pulse vault`,
      balanceDeltaLabel: `+${formatFriendlyAmount(stroops)} XLM (to wallet)`,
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
      setPulseActionError("Keep your note under 128 bytes.");
      return;
    }

    const candidate = attestTextOrHex.trim().replace(/^0x/i, "");
    const digestHex = /^[0-9a-fA-F]{64}$/.test(candidate)
      ? candidate.toLowerCase()
      : await sha256HexUtf8(attestTextOrHex);

    const receipt = await requestTxApproval({
      originLabel: "Turq Pulse Notes",
      contractId: resolvedPulseId,
      method: "attest",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("bytesN32", digestHex),
        encodeTypedScVal("string", noteClean),
      ],
      summary: `Save verified on-chain note: "${noteClean || attestTextOrHex}"`,
      balanceDeltaLabel: "On-chain note (no funds spent)",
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
      setInvokerError("Enter a valid C… contract address to inspect.");
      return;
    }
    setInspectBusy(true);
    try {
      const fns = await inspectContractFunctions(getStellarRpcUrl(), cid);
      setInspectedFns(fns);
      if (fns.length === 0) {
        announceNotice(
          "info",
          "No automatic spec published for this contract — enter method name and arguments manually.",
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
      setInvokerError("Enter a valid C… contract address.");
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
      setInvokerError("Provide both a valid C… contract ID and method name.");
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
      originLabel: "Custom contract call",
      contractId: cid,
      method: fn,
      args: encodedArgs,
      summary: `Call ${fn} on app ${truncateStrKey(cid, 6, 6)}`,
      balanceDeltaLabel: "App action",
      riskFlags: isKnown ? [] : ["UNVERIFIED_CONTRACT"],
      activityKind: "contract_call",
      activityAmountStroops: "0",
    });
  };

  return (
    <div className="w-full min-w-0 space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold text-ink sm:text-[28px]">Explore Stellar dApps</h1>
          <p className="text-sm text-muted">
            Search verified apps, open any Stellar site safely, or try Turq Pulse right inside your wallet.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter apps by category"
          className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-hairline bg-well p-1 sm:rounded-full"
        >
          {CATEGORY_CHIPS.map((chip) => {
            const active = activeCategory === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(chip.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors duration-150 ${
                  active ? "bg-tab-active text-ink shadow-2xs" : "text-muted hover:text-ink"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="Search and open dApp site" className="surface-sheet p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const raw = searchQuery.trim();
            if (!raw) return;
            try {
              const candidate = /^https?:\/\//i.test(raw)
                ? raw
                : `https://${raw.replace(/\s+/g, "")}`;
              const parsed = new URL(candidate);
              if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
                setSearchNotice("Only http:// or https:// app URLs can be opened.");
                return;
              }
              setSearchNotice(null);
              window.open(parsed.toString(), "_blank", "noopener,noreferrer");
            } catch {
              setSearchNotice("Enter a valid domain or URL (for example, app.aqua.network).");
            }
          }}
          className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center"
        >
          <div className="relative flex min-w-0 w-full items-center sm:flex-1">
            <Search
              className="pointer-events-none absolute left-4 h-4 w-4 text-muted"
              aria-hidden="true"
            />
            <label htmlFor="dapp-search-input" className="sr-only">
              Search dApps or enter dApp site URL
            </label>
            <input
              id="dapp-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchNotice(null);
              }}
              placeholder="Search apps by name or paste a dApp URL (e.g. app.aqua.network)…"
              className="w-full rounded-full border border-hairline bg-well py-2.5 pl-10 pr-4 text-sm text-ink placeholder:text-muted/60"
            />
          </div>
          <button
            type="submit"
            disabled={!searchQuery.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            Open site
          </button>
        </form>
        {searchNotice && (
          <p role="alert" className="mt-2 px-2 text-xs text-danger">
            {searchNotice}
          </p>
        )}
      </section>

      {/* Featured Interactive App: Turq Pulse */}
      <section data-testid="turq-pulse-console" className="surface-sheet min-w-0 space-y-5 p-6 sm:p-8">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-lg font-semibold text-ink">Turq Pulse Vault &amp; Notes</h2>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-2.5 py-0.5 text-[11px] font-semibold text-on-secondary-container">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                Live on Testnet
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Set aside Testnet XLM in a personal savings vault or stamp a short verified note onto Stellar.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void refreshPulseState()}
            disabled={pulseReadBusy || !resolvedPulseId}
            className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${pulseReadBusy ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="min-w-0 rounded-2xl bg-well p-4">
            <p className="text-xs font-medium text-muted">Saved in vault</p>
            <p
              data-testid="pulse-vault-balance"
              className="mt-1 text-2xl font-semibold tabular-nums text-primary"
            >
              {formatFriendlyAmount(pulseVaultBalance)} XLM
            </p>
          </div>
          <div className="min-w-0 rounded-2xl bg-well p-4">
            <p className="text-xs font-medium text-muted">Latest saved note</p>
            {pulseAttestation ? (
              <div
                data-testid="pulse-attestation-readout"
                className="mt-1 text-sm font-semibold text-ink break-words [overflow-wrap:anywhere]"
              >
                <p>{String(pulseAttestation.note ?? "(Saved on-chain)")}</p>
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">No note saved yet.</p>
            )}
          </div>
        </div>

        {pulseReadError && (
          <p role="alert" className="text-xs text-caution">
            Could not refresh vault status: {pulseReadError}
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
            className="flex flex-col justify-between gap-3 rounded-2xl bg-well p-4"
          >
            <div className="space-y-2.5">
              <label htmlFor="pulse-deposit-amount" className="block text-xs font-semibold text-ink">
                Save XLM to vault
              </label>
              <input
                id="pulse-deposit-amount"
                type="text"
                inputMode="decimal"
                value={depositAmount}
                onChange={(e) => setDepositAmount(e.target.value)}
                placeholder="10"
                className="w-full rounded-xl border border-hairline bg-card px-3.5 py-2 font-mono text-sm tabular-nums text-ink"
              />
            </div>
            <button
              type="submit"
              disabled={!resolvedPulseId}
              className="h-9 w-full rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
            >
              Save to vault
            </button>
          </form>

          <form
            onSubmit={(e) => void handlePulseWithdraw(e)}
            className="flex flex-col justify-between gap-3 rounded-2xl bg-well p-4"
          >
            <div className="space-y-2.5">
              <label htmlFor="pulse-withdraw-amount" className="block text-xs font-semibold text-ink">
                Withdraw XLM to wallet
              </label>
              <input
                id="pulse-withdraw-amount"
                type="text"
                inputMode="decimal"
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
                placeholder="5"
                className="w-full rounded-xl border border-hairline bg-card px-3.5 py-2 font-mono text-sm tabular-nums text-ink"
              />
            </div>
            <button
              type="submit"
              disabled={!resolvedPulseId || !withdrawAmount.trim()}
              className="h-9 w-full rounded-full bg-card px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-40"
            >
              Withdraw
            </button>
          </form>

          <form
            onSubmit={(e) => void handlePulseAttest(e)}
            className="flex flex-col justify-between gap-3 rounded-2xl bg-well p-4"
          >
            <div className="space-y-2.5">
              <label htmlFor="pulse-attest-digest" className="block text-xs font-semibold text-ink">
                Record permanent note
              </label>
              <input
                id="pulse-attest-digest"
                type="text"
                value={attestTextOrHex}
                onChange={(e) => setAttestTextOrHex(e.target.value)}
                placeholder="Text or digest to timestamp…"
                className="w-full rounded-xl border border-hairline bg-card px-3.5 py-1.5 text-xs text-ink"
              />
              <label htmlFor="pulse-attest-note" className="sr-only">
                Short note
              </label>
              <input
                id="pulse-attest-note"
                type="text"
                value={attestNote}
                onChange={(e) => setAttestNote(e.target.value)}
                placeholder="Label shown in vault…"
                className="w-full rounded-xl border border-hairline bg-card px-3.5 py-1.5 text-xs text-ink"
              />
            </div>
            <button
              type="submit"
              disabled={!resolvedPulseId}
              className="h-9 w-full rounded-full bg-secondary-container px-4 text-xs font-semibold text-on-secondary-container transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
            >
              Save note on Stellar
            </button>
          </form>
        </div>

        <TechDetails label="View technical details">
          <div className="space-y-1">
            <p>
              <span className="text-ink">Turq Pulse contract:</span>{" "}
              <code className="break-all font-mono" translate="no">
                {resolvedPulseId ?? "Not yet deployed"}
              </code>
            </p>
            {pulseAttestation?.digest !== undefined && (
              <p>
                <span className="text-ink">Latest digest:</span>{" "}
                <code className="break-all font-mono">{String(pulseAttestation.digest)}</code>
              </p>
            )}
          </div>
        </TechDetails>
      </section>

      {/* Curated Directory */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink">Stellar Ecosystem Directory</h2>
          <span className="text-xs text-muted">{filteredDapps.length} apps</span>
        </div>

        {dappsError && (
          <div
            role="alert"
            className="rounded-2xl border border-danger/30 bg-danger-container p-4 text-xs text-on-danger-container"
          >
            {dappsError}
          </div>
        )}

        {dappsLoading ? (
          <div className="surface-sheet p-6 text-xs text-muted">Loading Stellar apps…</div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {filteredDapps.map((entry) => (
              <article
                key={entry.id}
                className="surface-sheet flex min-w-0 flex-col justify-between gap-4 p-6"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-base font-semibold text-ink break-words">{entry.name}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted break-words [overflow-wrap:anywhere]">
                      {entry.tagline}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      entry.live_on_testnet
                        ? "bg-secondary-container text-on-secondary-container"
                        : "bg-well text-muted"
                    }`}
                  >
                    {entry.live_on_testnet ? "Live" : entry.category}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3.5">
                  <div className="flex flex-wrap gap-1.5">
                    {entry.contract_id &&
                      entry.methods.map((m) => (
                        <button
                          key={m.name}
                          type="button"
                          onClick={() => handleLoadDappMethod(entry, m)}
                          className="rounded-full bg-primary px-3.5 py-1 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                        >
                          Run {m.name}
                        </button>
                      ))}
                  </div>
                  <a
                    href={entry.explorer_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:bg-container-high"
                  >
                    Visit site <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Power-User & Developer Tools */}
      <details
        open={devToolsOpen}
        onToggle={(e) => setDevToolsOpen(e.currentTarget.open)}
        className="surface-sheet group w-full min-w-0 max-w-full"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-6 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
          <span>Developer &amp; custom contract tools</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>

        <div className="min-w-0 space-y-5 border-t border-hairline p-6">
          <div className="flex min-w-0 flex-col gap-3 rounded-2xl bg-well p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink">Extensionless Turq Connect Demo</p>
              <p className="mt-0.5 text-xs text-muted">
                Test how external apps request wallet approval without installing a browser extension.
              </p>
            </div>
            <Link
              href={demoConnectHref}
              className="inline-flex shrink-0 items-center gap-2 rounded-full bg-secondary-container px-4 py-2 text-xs font-semibold text-on-secondary-container transition-opacity duration-150 hover:opacity-90"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              Try Turq Connect
            </Link>
          </div>

          <div className="min-w-0 space-y-4">
            <h3 className="text-sm font-semibold text-ink">Custom Soroban Contract Call</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="min-w-0 md:col-span-2">
                <label htmlFor="invoker-contract-id" className="block text-xs font-medium text-ink">
                  Contract address (C…)
                </label>
                <div className="mt-1.5 flex min-w-0 gap-2">
                  <input
                    id="invoker-contract-id"
                    type="text"
                    value={invokerContractId}
                    onChange={(e) => setInvokerContractInput(e.target.value)}
                    placeholder="C…"
                    spellCheck={false}
                    className="min-w-0 flex-1 rounded-2xl border border-hairline bg-well px-3.5 py-2 font-mono text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => void handleInspectSpec()}
                    disabled={inspectBusy}
                    className="shrink-0 rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                  >
                    {inspectBusy ? "Loading…" : "Load spec"}
                  </button>
                </div>
              </div>

              <div className="min-w-0 md:col-span-2">
                <label htmlFor="invoker-method" className="block text-xs font-medium text-ink">
                  Method name
                </label>
                {inspectedFns.length > 0 && (
                  <div
                    role="radiogroup"
                    aria-label="Detected contract methods"
                    className="mt-1.5 flex flex-wrap gap-1.5"
                  >
                    {inspectedFns.map((f) => {
                      const active = invokerMethod === f.name;
                      return (
                        <button
                          key={f.name}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => {
                            setInvokerMethod(f.name);
                            setInvokerArgs(
                              f.inputs.map((inp) => ({
                                name: inp.name,
                                type: inp.type,
                                value: inp.type === "address" ? identity.c_address : "",
                              })),
                            );
                          }}
                          className={`rounded-full px-3 py-1 font-mono text-[11px] font-medium transition-colors duration-150 ${
                            active
                              ? "bg-primary text-on-primary"
                              : "bg-well text-muted hover:bg-container-high hover:text-ink"
                          }`}
                        >
                          {f.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <input
                  id="invoker-method"
                  type="text"
                  value={invokerMethod}
                  onChange={(e) => setInvokerMethod(e.target.value)}
                  placeholder="function_name"
                  className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-3.5 py-2 font-mono text-xs text-ink"
                />
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Arguments</span>
                <button
                  type="button"
                  onClick={() =>
                    setInvokerArgs((prev) => [
                      ...prev,
                      { name: `arg${prev.length}`, type: "string", value: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1 text-xs font-medium text-ink hover:bg-container-high"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  Add argument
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
                    className="rounded-xl border border-hairline bg-well px-3 py-1.5 font-mono text-xs text-muted sm:col-span-3"
                  />
                  <div className="relative sm:col-span-3">
                    <button
                      type="button"
                      aria-label={`Argument ${idx + 1} type`}
                      aria-haspopup="listbox"
                      aria-expanded={openArgTypeIdx === idx}
                      onClick={() =>
                        setOpenArgTypeIdx((cur) => (cur === idx ? null : idx))
                      }
                      className="flex w-full items-center justify-between rounded-xl border border-hairline bg-well px-3 py-1.5 font-mono text-xs text-ink transition-colors duration-150 hover:bg-container-high"
                    >
                      <span className="truncate">{arg.type}</span>
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    </button>
                    {openArgTypeIdx === idx && (
                      <div
                        role="listbox"
                        aria-label={`Choose type for argument ${idx + 1}`}
                        className="surface-sheet absolute left-0 top-10 z-30 flex w-56 max-w-[calc(100vw-3rem)] flex-wrap gap-1 p-2"
                      >
                        {ARG_TYPE_OPTIONS.map((t) => (
                          <button
                            key={t}
                            type="button"
                            role="option"
                            aria-selected={arg.type === t}
                            onClick={() => {
                              setInvokerArgs((prev) =>
                                prev.map((row, rIdx) => (rIdx === idx ? { ...row, type: t } : row)),
                              );
                              setOpenArgTypeIdx(null);
                            }}
                            className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-colors duration-150 ${
                              arg.type === t
                                ? "bg-primary text-on-primary"
                                : "bg-well text-ink hover:bg-container-high"
                            }`}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex min-w-0 gap-1.5 sm:col-span-6">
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
                      className="min-w-0 flex-1 rounded-xl border border-hairline bg-well px-3 py-1.5 font-mono text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setInvokerArgs((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                      }
                      aria-label={`Remove argument ${idx + 1}`}
                      className="shrink-0 rounded-full bg-well px-2.5 text-muted hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {invokerError && (
              <div
                role="alert"
                className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
              >
                {invokerError}
              </div>
            )}

            {readOutput !== null && (
              <div className="min-w-0 rounded-2xl bg-well p-4 text-xs">
                <p className="font-semibold text-primary">Read-only result</p>
                <pre className="mt-1 w-full max-w-full overflow-auto break-all whitespace-pre-wrap font-mono text-[11px] text-ink">
                  {readOutput}
                </pre>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                onClick={() => void handleInvokerRead()}
                className="inline-flex items-center gap-1.5 rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Test read-only
              </button>
              <button
                type="button"
                onClick={() => void handleInvokerWrite()}
                className="inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Review &amp; sign
              </button>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
