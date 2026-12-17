"use client";

import {
  ArrowUpRight,
  Bot,
  Compass,
  Droplets,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { formatActionableError } from "@/lib/api-client";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatStroopsToUnits7,
  stellarExpertTxUrl,
  stellarLabTxUrl,
  truncateStrKey,
} from "@/lib/stroops";
import type { ApprovalStatus } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

interface UnifiedActivityRow {
  id: string;
  source: "Owner Wallet" | "AI Agent";
  summary: string;
  amountStroops: string;
  status: ApprovalStatus;
  txHash: string | null;
  createdAt: string;
}

function statusPillClass(status: ApprovalStatus): string {
  switch (status) {
    case "APPROVED_SETTLED":
      return "border-turq/40 bg-turq/10 text-turq";
    case "PENDING_APPROVAL":
      return "border-caution/40 bg-caution/10 text-caution";
    case "REJECTED":
    case "FAILED_ONCHAIN":
    case "CANCELLED_BY_FREEZE":
      return "border-danger/40 bg-danger/10 text-danger";
    default:
      return "border-hairline bg-elevated text-muted";
  }
}

export function PortfolioView() {
  const {
    identity,
    accountInfo,
    approvals,
    localActivity,
    fundFromFaucet,
    refreshWalletState,
    announceNotice,
  } = useWallet();

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const balances = useMemo(() => {
    const existing = accountInfo?.balances ?? [];
    const bySac = new Map(existing.map((b) => [b.sac_address, b]));
    const ordered = [
      bySac.get(NATIVE_XLM_SAC_TESTNET) ?? {
        asset: "XLM (Native SAC)",
        sac_address: NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "0",
        display: "0.0000000",
      },
      bySac.get(USDC_SAC_TESTNET) ?? {
        asset: "USDC (Testnet SAC)",
        sac_address: USDC_SAC_TESTNET,
        amount_stroops: "0",
        display: "0.0000000",
      },
    ];
    for (const entry of existing) {
      if (
        entry.sac_address !== NATIVE_XLM_SAC_TESTNET &&
        entry.sac_address !== USDC_SAC_TESTNET
      ) {
        ordered.push(entry);
      }
    }
    return ordered;
  }, [accountInfo?.balances]);

  const activityRows = useMemo<UnifiedActivityRow[]>(() => {
    const merged: UnifiedActivityRow[] = [
      ...localActivity.map((item) => ({
        id: item.id,
        source: "Owner Wallet" as const,
        summary: item.summary,
        amountStroops: item.amount_stroops,
        status: item.status,
        txHash: item.tx_hash,
        createdAt: item.created_at,
      })),
      ...approvals.map((a) => ({
        id: a.approval_id,
        source: "AI Agent" as const,
        summary: a.summary,
        amountStroops: a.amount_stroops,
        status: a.status,
        txHash: a.tx_hash,
        createdAt: a.updated_at || a.created_at,
      })),
    ];
    return merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 20);
  }, [approvals, localActivity]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const maxPerTx = accountInfo?.max_per_tx_stroops;

  const handleFund = async () => {
    if (faucetBusy) return;
    setFaucetBusy(true);
    try {
      await fundFromFaucet();
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setFaucetBusy(false);
    }
  };

  const handleRefresh = async () => {
    if (refreshBusy) return;
    setRefreshBusy(true);
    try {
      await refreshWalletState();
    } finally {
      setRefreshBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-turq/40 bg-turq/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-turq">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                ML-DSA-65 Smart Account
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                  isFrozen
                    ? "border-danger/50 bg-danger/15 text-danger"
                    : "border-hairline bg-elevated text-ink"
                }`}
              >
                {isFrozen ? "FROZEN" : "ACTIVE"}
              </span>
              {maxPerTx && (
                <span className="rounded-full border border-hairline bg-elevated px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
                  MaxPerTx: {formatStroopsToUnits7(maxPerTx)} XLM
                </span>
              )}
            </div>
            <h1 className="text-xl font-bold tracking-tight text-ink">Post-Quantum Portfolio</h1>
            <div className="flex flex-wrap items-center gap-2">
              <code
                data-testid="portfolio-c-address"
                className="break-all font-mono text-xs text-muted"
                translate="no"
              >
                {identity.c_address}
              </code>
              <AddressPill address={identity.c_address} labelPrefix="Smart Account" />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs font-medium text-ink transition-colors hover:border-turq/50 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleFund()}
              disabled={faucetBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-turq px-4 py-2 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Droplets className="h-3.5 w-3.5" aria-hidden="true" />
              {faucetBusy ? "Requesting Drip…" : "Fund Testnet XLM"}
            </button>
          </div>
        </div>
      </section>

      <section aria-labelledby="balances-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="balances-heading" className="text-sm font-semibold uppercase tracking-wider text-muted">
            Asset Balances
          </h2>
          <span className="font-mono text-xs text-muted">Soroban SAC Ledger</span>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {balances.map((entry) => (
            <div
              key={entry.sac_address}
              data-testid={`balance-card-${entry.sac_address}`}
              className="rounded-xl border border-hairline bg-slate-panel p-5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-ink">{entry.asset}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-muted" translate="no">
                    {truncateStrKey(entry.sac_address, 8, 8)}
                  </p>
                </div>
                <span className="rounded border border-hairline bg-elevated px-2 py-0.5 font-mono text-[10px] text-muted">
                  7 decimals
                </span>
              </div>
              <p
                data-testid={`balance-value-${entry.sac_address}`}
                className="mt-4 font-mono text-2xl font-bold tabular-nums text-ink"
              >
                {formatStroopsToUnits7(entry.amount_stroops)}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="quick-actions-heading" className="space-y-3">
        <h2 id="quick-actions-heading" className="text-sm font-semibold uppercase tracking-wider text-muted">
          Quick Actions
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Link
            href="/send"
            className="group rounded-xl border border-hairline bg-slate-panel p-4 transition-colors hover:border-turq/60"
          >
            <div className="flex items-center justify-between">
              <Send className="h-4 w-4 text-turq" aria-hidden="true" />
              <ArrowUpRight className="h-4 w-4 text-muted group-hover:text-turq" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">Send XLM / USDC</p>
            <p className="mt-0.5 text-xs text-muted">Fee-sponsored ML-DSA-65 SAC transfers</p>
          </Link>

          <Link
            href="/explore"
            className="group rounded-xl border border-hairline bg-slate-panel p-4 transition-colors hover:border-turq/60"
          >
            <div className="flex items-center justify-between">
              <Compass className="h-4 w-4 text-turq" aria-hidden="true" />
              <ArrowUpRight className="h-4 w-4 text-muted group-hover:text-turq" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">Explore dApps</p>
            <p className="mt-0.5 text-xs text-muted">TurqPulse vault, attestations & contracts</p>
          </Link>

          <Link
            href="/audit"
            className="group rounded-xl border border-hairline bg-slate-panel p-4 transition-colors hover:border-turq/60"
          >
            <div className="flex items-center justify-between">
              <ShieldAlert className="h-4 w-4 text-caution" aria-hidden="true" />
              <ArrowUpRight className="h-4 w-4 text-muted group-hover:text-turq" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">Quantum Audit</p>
            <p className="mt-0.5 text-xs text-muted">Inspect classic G… exposure & migrate</p>
          </Link>

          <Link
            href="/agents"
            className="group rounded-xl border border-hairline bg-slate-panel p-4 transition-colors hover:border-turq/60"
          >
            <div className="flex items-center justify-between">
              <Bot className="h-4 w-4 text-turq" aria-hidden="true" />
              <ArrowUpRight className="h-4 w-4 text-muted group-hover:text-turq" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">Connect AI Agent</p>
            <p className="mt-0.5 text-xs text-muted">Scoped MCP tokens & live SSE approvals</p>
          </Link>
        </div>
      </section>

      <section aria-labelledby="activity-heading" className="rounded-2xl border border-hairline bg-slate-panel p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 id="activity-heading" className="text-base font-semibold text-ink">
            Recent ML-DSA-65 Activity
          </h2>
          <span className="font-mono text-xs text-muted">{activityRows.length} entries</span>
        </div>

        {activityRows.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            No transactions yet. Click <strong>Fund Testnet XLM</strong> above to receive a Testnet SAC drip and test ML-DSA-65 transfers.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-hairline text-muted">
                <tr>
                  <th className="pb-2 pr-4 font-medium">Source</th>
                  <th className="pb-2 pr-4 font-medium">Action</th>
                  <th className="pb-2 pr-4 font-medium">Amount (7 dec)</th>
                  <th className="pb-2 pr-4 font-medium">Status</th>
                  <th className="pb-2 font-medium">Explorer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/70">
                {activityRows.map((row) => (
                  <tr key={row.id}>
                    <td className="py-3 pr-4 font-medium text-ink">{row.source}</td>
                    <td className="py-3 pr-4 text-ink">{row.summary}</td>
                    <td className="py-3 pr-4 font-mono tabular-nums text-ink">
                      {formatStroopsToUnits7(row.amountStroops)}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`inline-block rounded border px-2 py-0.5 font-mono text-[10px] font-medium ${statusPillClass(
                          row.status,
                        )}`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="py-3">
                      {row.txHash ? (
                        <div className="flex items-center gap-2 font-mono">
                          <a
                            href={stellarLabTxUrl(row.txHash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-turq hover:underline"
                          >
                            {row.txHash.slice(0, 8)}…
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                          <a
                            href={stellarExpertTxUrl(row.txHash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-muted hover:text-ink hover:underline"
                          >
                            Expert
                          </a>
                        </div>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
