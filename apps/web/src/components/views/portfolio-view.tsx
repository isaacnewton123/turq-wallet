"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  Droplets,
  ExternalLink,
  PauseCircle,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  stellarLabTxUrl,
} from "@/lib/stroops";
import type { ApprovalStatus, ScopedTokenSummary } from "@/lib/types";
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

type AssetTab = "coins" | "savings";

function statusTextStyle(status: ApprovalStatus): string {
  switch (status) {
    case "APPROVED_SETTLED":
      return "text-success";
    case "PENDING_APPROVAL":
      return "text-caution";
    case "REJECTED":
    case "FAILED_ONCHAIN":
    case "CANCELLED_BY_FREEZE":
      return "text-danger";
    default:
      return "text-muted";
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
    pendingCount,
    localActivity,
    fundFromFaucet,
    refreshWalletState,
    openReceiveModal,
    openFreezeModal,
    announceNotice,
  } = useWallet();

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [assetTab, setAssetTab] = useState<AssetTab>("coins");
  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);

  useEffect(() => {
    const cAddr = identity?.c_address;
    if (!cAddr) return;
    let active = true;
    void turqApi
      .listTokens(cAddr, (m, p, b) => cryptoWorker.signAdminProof(m, p, b))
      .then((list) => {
        if (active) setTokens(list);
      })
      .catch(() => {
        // Silent background fetch; AI Assistants page shows explicit error if needed
      });
    return () => {
      active = false;
    };
  }, [identity, approvals.length]);

  const activeAssistants = useMemo(
    () => tokens.filter((t) => !t.revoked_at),
    [tokens],
  );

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
    return merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 8);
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
    <div className="space-y-5">
      {/* Stitch Hero Balance & Quantum Vault Status Strip */}
      <section
        data-tour="hero-balance"
        aria-label="Portfolio summary"
        className="rounded-xl border border-hairline bg-card p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted">Main Wallet</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-container px-2.5 py-0.5 text-xs font-medium text-primary">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {isFrozen ? "Wallet Paused" : "Quantum-Protected"}
              </span>
              {maxPerTx && (
                <span className="rounded-full border border-hairline bg-well px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
                  Cap: {formatFriendlyAmount(maxPerTx)} XLM/tx
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-baseline gap-3">
              <h1
                data-testid="portfolio-xlm-balance"
                className="font-display text-3xl font-bold tracking-tight tabular-nums text-ink sm:text-[44px] sm:leading-[50px]"
              >
                {formatFriendlyAmount(primaryXlmStroops)}{" "}
                <span className="text-xl font-semibold text-muted">XLM</span>
              </h1>
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
              <button
                type="button"
                onClick={() => void handleRefresh()}
                disabled={refreshBusy}
                aria-label="Refresh balances"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-hairline bg-well text-muted transition-colors duration-100 hover:bg-container-high hover:text-ink disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-4 w-4 ${refreshBusy ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            <p className="text-xs text-muted">
              {primaryXlmStroops === "0"
                ? "Click Get Testnet XLM to add free test funds · Your recovery words stay on this device"
                : "Protected against future quantum attacks · Your recovery words stay on this device"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/send"
              data-tour="action-send"
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>Send</span>
            </Link>

            <button
              type="button"
              onClick={openReceiveModal}
              className="inline-flex items-center gap-2 rounded-lg border border-hairline bg-well px-4 py-2.5 text-sm font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
            >
              <ArrowDownLeft className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Receive</span>
            </button>

            <button
              type="button"
              data-tour="action-faucet"
              onClick={() => void handleFund()}
              disabled={faucetBusy}
              className="inline-flex items-center gap-2 rounded-lg border border-hairline bg-well px-4 py-2.5 text-sm font-semibold text-ink transition-colors duration-100 hover:bg-container-high disabled:opacity-50"
            >
              <Droplets className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>{faucetBusy ? "Adding XLM…" : "Get Testnet XLM"}</span>
            </button>
          </div>
        </div>

        <TechDetails label="View full wallet address">
          <p data-testid="portfolio-c-address" className="break-all font-mono text-ink" translate="no">
            {identity.c_address}
          </p>
        </TechDetails>
      </section>

      {/* Stitch 3-Column Bento Grid */}
      <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 lg:grid-cols-12">
        {/* Column 1: Your Assets (5 cols) */}
        <article
          aria-labelledby="tokens-heading"
          className="flex h-full flex-col justify-between gap-4 rounded-xl border border-hairline bg-card p-6 lg:col-span-5"
        >
          <div className="space-y-4">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="tokens-heading" className="font-display text-lg font-semibold text-ink">
                  Your Assets
                </h2>
                <p className="text-xs text-muted">Balances on Stellar</p>
              </div>

              <div
                role="tablist"
                aria-label="Asset categories"
                className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-container p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={assetTab === "coins"}
                  onClick={() => setAssetTab("coins")}
                  className={`rounded-sm px-2.5 py-1 text-xs font-semibold transition-colors duration-100 ${
                    assetTab === "coins"
                      ? "bg-tab-active text-ink"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Coins
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={assetTab === "savings"}
                  onClick={() => setAssetTab("savings")}
                  className={`rounded-sm px-2.5 py-1 text-xs font-semibold transition-colors duration-100 ${
                    assetTab === "savings"
                      ? "bg-tab-active text-ink"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Savings
                </button>
              </div>
            </header>

            {assetTab === "coins" ? (
              <div className="flex flex-col gap-2">
                {balances.map((entry) => {
                  const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
                  return (
                    <div
                      key={entry.sac_address}
                      data-testid={`balance-card-${entry.sac_address}`}
                      className="flex items-center justify-between gap-3 rounded-lg bg-well p-3"
                    >
                      <div className="flex items-center gap-3">
                        <div
                          aria-hidden="true"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container font-sans text-xs font-semibold text-on-secondary-container"
                        >
                          {meta.symbol.slice(0, 4)}
                        </div>
                        <div className="min-w-0">
                          <p className="font-display text-sm font-semibold text-ink">{meta.name}</p>
                          <p className="text-xs text-muted">{meta.symbol}</p>
                        </div>
                      </div>

                      <div className="text-right">
                        <p
                          data-testid={`balance-value-${entry.sac_address}`}
                          className="font-display text-base font-semibold tabular-nums text-ink"
                        >
                          {formatFriendlyAmount(entry.amount_stroops)}
                        </p>
                        <p className="text-xs font-medium text-muted">{meta.symbol}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-3 rounded-lg bg-well p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-display text-sm font-semibold text-ink">
                      Turq Pulse Savings Vault
                    </p>
                    <p className="text-xs text-muted">
                      Earn Testnet vault storage &amp; store permanent notes on Stellar
                    </p>
                  </div>
                </div>
                <Link
                  href="/explore"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
                >
                  Open Turq Pulse Vault
                </Link>
              </div>
            )}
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
        </article>

        {/* Column 2: AI Assistants (4 cols) */}
        <article className="flex h-full flex-col justify-between gap-4 rounded-xl border border-hairline bg-card p-6 lg:col-span-4">
          <div className="space-y-4">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-lg font-semibold text-ink">AI Assistants</h2>
                <p className="text-xs text-muted">Connected via Turq MCP</p>
              </div>
              <span
                role="status"
                className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-container px-2.5 py-1 text-xs font-medium text-success"
              >
                <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                {activeAssistants.length} Connected
              </span>
            </header>

            <div className="space-y-2.5 rounded-lg border border-hairline bg-container p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {pendingCount > 0 ? `${pendingCount} Pending Request` : "Sign In with Turq"}
                </span>
                <span className="text-xs text-muted">Turq MCP</span>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {pendingCount > 0
                  ? "An assistant proposed a transaction and is waiting for your confirmation."
                  : "AI assistants can inspect balances and propose transfers within daily limits."}
              </p>
              <Link
                href="/agents"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
              >
                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pendingCount > 0 ? "Review Request" : "Connect Assistant"}</span>
              </Link>
            </div>

            {activeAssistants.length > 0 && (
              <div className="space-y-2">
                {activeAssistants.slice(0, 3).map((tok) => (
                  <div
                    key={tok.token_id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-well p-3"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full bg-accent"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-ink">{tok.label}</p>
                        <p className="truncate text-[11px] text-muted">
                          {tok.scopes.length} permissions
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-muted">
                      {formatFriendlyAmount(tok.daily_limit_stroops)} XLM/d
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <footer className="flex items-center justify-between gap-2 border-t border-hairline pt-3">
            <button
              type="button"
              onClick={openFreezeModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-danger-container px-3 py-1.5 text-xs font-semibold text-on-danger-container transition-opacity duration-100 hover:opacity-90"
            >
              <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isFrozen ? "Unpause Wallet" : "Pause All AI"}</span>
            </button>
            <Link
              href="/agents"
              className="rounded-lg border border-hairline bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
            >
              Manage Access
            </Link>
          </footer>
        </article>

        {/* Column 3: Stellar Activity (3 cols, full width on tablet) */}
        <article
          aria-labelledby="activity-heading"
          className="flex h-full flex-col justify-between gap-4 rounded-xl border border-hairline bg-card p-6 md:col-span-2 lg:col-span-3"
        >
          <div className="space-y-4">
            <header className="flex items-center justify-between gap-2">
              <h2 id="activity-heading" className="font-display text-lg font-semibold text-ink">
                Stellar Activity
              </h2>
              <span className="text-xs font-medium text-muted">
                {activityRows.length === 0 ? "Empty" : `${activityRows.length} recent`}
              </span>
            </header>

            {activityRows.length === 0 ? (
              <div className="space-y-2 rounded-lg bg-well p-4 text-center">
                <p className="text-xs font-semibold text-ink">No activity yet</p>
                <p className="text-xs leading-relaxed text-muted">
                  Click <strong>Get Testnet XLM</strong> above to add free test funds and try a transfer.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {activityRows.map((row) => (
                  <div key={row.id} className="space-y-1.5 rounded-lg bg-well p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 truncate text-xs font-semibold text-ink">
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate">{row.summary}</span>
                      </span>
                      <span className={`shrink-0 text-[11px] font-semibold ${statusTextStyle(row.status)}`}>
                        {friendlyApprovalStatus(row.status)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs text-muted">
                      <span className="tabular-nums">
                        {BigInt(row.amountStroops || "0") > 0n
                          ? `${formatFriendlyAmount(row.amountStroops)} ${row.symbol}`
                          : row.source}
                      </span>
                      {row.txHash ? (
                        <a
                          href={stellarLabTxUrl(row.txHash)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                        >
                          Receipt
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="text-[11px]">{formatActivityDate(row.createdAt)}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <footer className="border-t border-hairline pt-3">
            <Link
              href="/audit"
              className="flex items-center justify-between text-xs font-semibold text-primary hover:underline"
            >
              <span>Check a classic G… wallet</span>
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </footer>
        </article>
      </div>
    </div>
  );
}
