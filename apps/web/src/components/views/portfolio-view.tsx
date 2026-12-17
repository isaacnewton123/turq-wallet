"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  Compass,
  Droplets,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError } from "@/lib/api-client";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  stellarLabTxUrl,
} from "@/lib/stroops";
import type { ApprovalStatus } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

interface UnifiedActivityRow {
  id: string;
  source: "You" | "AI Assistant";
  summary: string;
  amountStroops: string;
  symbol: string;
  status: ApprovalStatus;
  txHash: string | null;
  createdAt: string;
}

function statusBadgeStyle(status: ApprovalStatus): string {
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

function formatActivityDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ts));
}

export function PortfolioView() {
  const {
    identity,
    accountInfo,
    approvals,
    localActivity,
    fundFromFaucet,
    refreshWalletState,
    openReceiveModal,
    announceNotice,
  } = useWallet();

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const balances = useMemo(() => {
    const existing = accountInfo?.balances ?? [];
    const bySac = new Map(existing.map((b) => [b.sac_address, b]));
    const ordered = [
      bySac.get(NATIVE_XLM_SAC_TESTNET) ?? {
        asset: "XLM",
        sac_address: NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "0",
        display: "0.0000000",
      },
      bySac.get(USDC_SAC_TESTNET) ?? {
        asset: "USDC",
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

  const primaryXlmStroops =
    balances.find((b) => b.sac_address === NATIVE_XLM_SAC_TESTNET)?.amount_stroops ?? "0";

  const activityRows = useMemo<UnifiedActivityRow[]>(() => {
    const merged: UnifiedActivityRow[] = [
      ...localActivity.map((item) => ({
        id: item.id,
        source: "You" as const,
        summary: item.summary,
        amountStroops: item.amount_stroops,
        symbol: item.kind === "faucet" ? "XLM" : "",
        status: item.status,
        txHash: item.tx_hash,
        createdAt: item.created_at,
      })),
      ...approvals.map((a) => ({
        id: a.approval_id,
        source: "AI Assistant" as const,
        summary: a.summary,
        amountStroops: a.amount_stroops,
        symbol: friendlyAssetMeta(a.asset_or_contract).symbol,
        status: a.status,
        txHash: a.tx_hash,
        createdAt: a.updated_at || a.created_at,
      })),
    ];
    return merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 15);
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
      {/* Consumer Hero Balance Card */}
      <section
        data-tour="hero-balance"
        className="rounded-2xl border border-hairline bg-slate-panel p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-turq/30 bg-turq/10 px-2.5 py-0.5 text-xs font-medium text-turq">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {isFrozen ? "Paused" : "Quantum-safe"}
            </span>
            {maxPerTx && (
              <span className="rounded-full border border-hairline bg-elevated px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
                Limit: {formatFriendlyAmount(maxPerTx)} XLM / tx
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              aria-label="Refresh balances"
              className="rounded-lg border border-hairline bg-elevated p-2 text-muted transition-colors hover:border-turq/50 hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="mt-5">
          <p className="text-xs font-medium text-muted">Total XLM Balance</p>
          <p
            data-testid="portfolio-xlm-balance"
            className="mt-1 font-mono text-4xl font-bold tracking-tight tabular-nums text-ink sm:text-5xl"
          >
            {formatFriendlyAmount(primaryXlmStroops)}{" "}
            <span className="text-xl font-semibold text-muted">XLM</span>
          </p>
          <p className="mt-1.5 text-xs text-muted">
            {primaryXlmStroops === "0"
              ? "Click Get Testnet XLM below to try transfers for free."
              : "Stellar Testnet · Network fees sponsored for your transactions"}
          </p>
        </div>

        {/* 4 Clean Primary Actions */}
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <button
            type="button"
            onClick={openReceiveModal}
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-hairline bg-elevated px-3 py-3 text-xs font-semibold text-ink transition-colors hover:border-turq/60"
          >
            <ArrowDownLeft className="h-4 w-4 text-turq" aria-hidden="true" />
            <span>Receive</span>
          </button>

          <Link
            href="/send"
            data-tour="action-send"
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl bg-turq px-3 py-3 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>Send</span>
          </Link>

          <button
            type="button"
            data-tour="action-faucet"
            onClick={() => void handleFund()}
            disabled={faucetBusy}
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-hairline bg-elevated px-3 py-3 text-xs font-semibold text-ink transition-colors hover:border-turq/60 disabled:opacity-50"
          >
            <Droplets className="h-4 w-4 text-turq" aria-hidden="true" />
            <span>{faucetBusy ? "Adding XLM…" : "Get Testnet XLM"}</span>
          </button>

          <Link
            href="/explore"
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-hairline bg-elevated px-3 py-3 text-xs font-semibold text-ink transition-colors hover:border-turq/60"
          >
            <Compass className="h-4 w-4 text-turq" aria-hidden="true" />
            <span>Explore</span>
          </Link>
        </div>

        <TechDetails label="View full wallet address" className="mt-5">
          <p data-testid="portfolio-c-address" className="break-all font-mono text-ink" translate="no">
            {identity.c_address}
          </p>
        </TechDetails>
      </section>

      {/* Clean Token List */}
      <section
        aria-labelledby="tokens-heading"
        className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h1 id="tokens-heading" className="text-base font-bold text-ink">
            Tokens
          </h1>
          <span className="text-xs text-muted">{balances.length} assets</span>
        </div>

        <div className="divide-y divide-hairline/70">
          {balances.map((entry) => {
            const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
            return (
              <div
                key={entry.sac_address}
                data-testid={`balance-card-${entry.sac_address}`}
                className="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1"
              >
                <div className="flex items-center gap-3">
                  <div
                    aria-hidden="true"
                    className={`flex h-10 w-10 items-center justify-center rounded-full font-mono text-xs font-bold ${
                      meta.symbol === "XLM"
                        ? "border border-turq/40 bg-turq/15 text-turq"
                        : "border border-hairline bg-elevated text-ink"
                    }`}
                  >
                    {meta.symbol.slice(0, 4)}
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-ink">{meta.name}</p>
                    <p className="text-xs text-muted">{meta.symbol}</p>
                  </div>
                </div>

                <div className="text-right">
                  <p
                    data-testid={`balance-value-${entry.sac_address}`}
                    className="font-mono text-base font-bold tabular-nums text-ink"
                  >
                    {formatFriendlyAmount(entry.amount_stroops)}
                  </p>
                  <p className="text-[11px] text-muted">{meta.symbol}</p>
                </div>
              </div>
            );
          })}
        </div>

        <TechDetails label="View token contract addresses">
          <div className="space-y-1.5 font-mono text-[11px]">
            {balances.map((entry) => {
              const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
              return (
                <div key={entry.sac_address} className="flex flex-wrap justify-between gap-2">
                  <span className="text-ink">{meta.symbol}</span>
                  <span className="break-all" translate="no">
                    {entry.sac_address}
                  </span>
                </div>
              );
            })}
          </div>
        </TechDetails>
      </section>

      {/* Friendly Human-Readable Activity Feed */}
      <section
        aria-labelledby="activity-heading"
        className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="activity-heading" className="text-base font-bold text-ink">
            Recent Activity
          </h2>
          <span className="text-xs text-muted">
            {activityRows.length === 0 ? "Empty" : `${activityRows.length} recent`}
          </span>
        </div>

        {activityRows.length === 0 ? (
          <div className="rounded-xl border border-hairline bg-obsidian/50 p-5 text-center">
            <p className="text-sm font-medium text-ink">No activity yet</p>
            <p className="mt-1 text-xs text-muted">
              Click <strong>Get Testnet XLM</strong> above to receive free test funds and make your first transfer.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-hairline/70">
            {activityRows.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-1 last:pb-1"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-elevated text-turq">
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{row.summary}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span>{row.source}</span>
                      {row.createdAt && (
                        <>
                          <span>·</span>
                          <span>{formatActivityDate(row.createdAt)}</span>
                        </>
                      )}
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadgeStyle(
                          row.status,
                        )}`}
                      >
                        {friendlyApprovalStatus(row.status)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  {BigInt(row.amountStroops || "0") > 0n && (
                    <span className="font-mono text-xs font-semibold tabular-nums text-ink">
                      {formatFriendlyAmount(row.amountStroops)} {row.symbol}
                    </span>
                  )}
                  {row.txHash && (
                    <a
                      href={stellarLabTxUrl(row.txHash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 py-1 text-[11px] font-medium text-turq transition-colors hover:border-turq/60"
                    >
                      Receipt
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
