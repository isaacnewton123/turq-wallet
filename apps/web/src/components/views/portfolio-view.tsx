"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ChevronRight,
  Compass,
  Droplets,
  ExternalLink,
  PauseCircle,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { TokenDetailSheet } from "@/components/token-detail-sheet";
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
import type { ApprovalStatus, BalanceEntry, ScopedTokenSummary } from "@/lib/types";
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
    factoryContractId,
    accountInfo,
    approvals,
    pendingCount,
    localActivity,
    fundFromFaucet,
    deployCurrentAccount,
    refreshWalletState,
    openReceiveModal,
    openFreezeModal,
    announceNotice,
  } = useWallet();

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [deployBusy, setDeployBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [assetTab, setAssetTab] = useState<AssetTab>("coins");
  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);
  const [selectedTokenSac, setSelectedTokenSac] = useState<string | null>(null);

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

  const balances = useMemo<BalanceEntry[]>(() => {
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

  const selectedToken = useMemo(
    () => balances.find((b) => b.sac_address === selectedTokenSac) ?? null,
    [balances, selectedTokenSac],
  );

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
  const factoryMismatch = Boolean(
    identity.factory_contract_id &&
      factoryContractId &&
      identity.factory_contract_id !== factoryContractId,
  );
  const needsDeploy = Boolean(
    factoryMismatch ||
      (accountInfo && (!accountInfo.deployed || !accountInfo.ml_dsa_public_key_hex)),
  );

  const handleDeploy = async () => {
    if (deployBusy) return;
    setDeployBusy(true);
    try {
      const deployed = await deployCurrentAccount();
      announceNotice(
        "success",
        deployed.already_deployed
          ? "Smart Account verified and synced with Testnet."
          : "Smart Account deployed on Stellar Testnet.",
      );
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setDeployBusy(false);
    }
  };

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
    <div className="w-full min-w-0 space-y-6">
      {needsDeploy && (
        <div
          data-testid="portfolio-deploy-banner"
          className="flex min-w-0 flex-col gap-3 rounded-3xl border border-caution/35 bg-card p-5 shadow-[var(--card-shadow)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold text-ink">
              Smart Account activation required
            </p>
            <p className="text-xs leading-relaxed text-muted">
              Your Smart Account isn&apos;t active on the current Testnet ledger yet. Activation is free and sponsored by Turq.
            </p>
          </div>
          <button
            type="button"
            data-testid="portfolio-deploy-btn"
            onClick={() => void handleDeploy()}
            disabled={deployBusy || faucetBusy}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{deployBusy ? "Deploying…" : "Deploy Smart Account"}</span>
          </button>
        </div>
      )}

      {/* Hero Balance Stage */}
      <section
        data-tour="hero-balance"
        aria-label="Portfolio summary"
        className="surface-sheet min-w-0 space-y-6 p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-3 py-1 text-xs font-semibold text-on-secondary-container">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {isFrozen ? "Wallet paused" : "Quantum-safe"}
            </span>
            {maxPerTx && (
              <span className="rounded-full bg-well px-3 py-1 text-xs font-medium tabular-nums text-muted">
                Cap: {formatFriendlyAmount(maxPerTx)} XLM/tx
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1 text-xs font-medium text-muted"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Testnet
            </span>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              aria-label="Refresh balances"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <h1
            data-testid="portfolio-xlm-balance"
            className="text-4xl font-semibold tracking-tight tabular-nums text-ink sm:text-5xl"
          >
            {formatFriendlyAmount(primaryXlmStroops)}{" "}
            <span className="text-2xl font-medium text-muted">XLM</span>
          </h1>

          <p className="text-sm text-muted">
            {primaryXlmStroops === "0"
              ? "Click Get Testnet XLM to add free test funds. Your recovery phrase stays on this device."
              : "Self-custodial on Stellar. Your recovery phrase stays on this device."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/send"
            data-tour="action-send"
            className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>Send</span>
          </Link>

          <button
            type="button"
            onClick={openReceiveModal}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-well px-5 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            <ArrowDownLeft className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Receive</span>
          </button>

          <button
            type="button"
            data-tour="action-faucet"
            onClick={() => void handleFund()}
            disabled={faucetBusy}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-well px-5 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
          >
            <Droplets className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>{faucetBusy ? "Adding XLM…" : "Get Testnet XLM"}</span>
          </button>

          <Link
            href="/explore"
            className="inline-flex h-10 items-center gap-2 rounded-full bg-well px-5 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            <Compass className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Explore</span>
          </Link>
        </div>
      </section>

      {/* Clean 2-Column Asymmetric Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Primary Column: Balances & Activity */}
        <div className="min-w-0 space-y-6 lg:col-span-7">
          <article aria-labelledby="tokens-heading" className="surface-sheet min-w-0 space-y-5 p-6 sm:p-7">
            <header className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="tokens-heading" className="text-lg font-semibold text-ink">
                  Balances
                </h2>
                <p className="mt-0.5 text-xs text-muted">Tap any coin for details and actions</p>
              </div>

              <div
                role="tablist"
                aria-label="Asset categories"
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-well p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={assetTab === "coins"}
                  onClick={() => setAssetTab("coins")}
                  className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors duration-150 ${
                    assetTab === "coins"
                      ? "bg-tab-active text-ink shadow-2xs"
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
                  className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors duration-150 ${
                    assetTab === "savings"
                      ? "bg-tab-active text-ink shadow-2xs"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  Savings
                </button>
              </div>
            </header>

            {assetTab === "coins" ? (
              <div className="divide-y divide-hairline">
                {balances.map((entry) => {
                  const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
                  return (
                    <button
                      key={entry.sac_address}
                      type="button"
                      data-testid={`balance-card-${entry.sac_address}`}
                      onClick={() => setSelectedTokenSac(entry.sac_address)}
                      className="flex w-full items-center justify-between gap-3 rounded-2xl px-2 py-3.5 text-left transition-colors duration-150 hover:bg-well/70"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3.5">
                        <div
                          aria-hidden="true"
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-xs font-semibold text-on-secondary-container"
                        >
                          {meta.symbol.slice(0, 4)}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                          <p className="text-xs text-muted">{meta.symbol}</p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        <div className="text-right">
                          <p
                            data-testid={`balance-value-${entry.sac_address}`}
                            className="text-base font-semibold tabular-nums text-ink"
                          >
                            {formatFriendlyAmount(entry.amount_stroops)}
                          </p>
                          <p className="text-xs text-muted">{meta.symbol}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-4 rounded-2xl bg-well p-5">
                <div>
                  <p className="text-sm font-semibold text-ink">Turq Pulse Savings Vault</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Set aside Testnet XLM in a personal vault and store permanent verified notes on Stellar.
                  </p>
                </div>
                <Link
                  href="/explore"
                  className="inline-flex h-10 w-full items-center justify-center rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                >
                  Open Turq Pulse Vault
                </Link>
              </div>
            )}
          </article>

          <article aria-labelledby="activity-heading" className="surface-sheet space-y-4 p-6 sm:p-7">
            <header className="flex items-center justify-between gap-2">
              <h2 id="activity-heading" className="text-lg font-semibold text-ink">
                Recent activity
              </h2>
              <span className="text-xs font-medium text-muted">
                {activityRows.length === 0 ? "Empty" : `${activityRows.length} recent`}
              </span>
            </header>

            {activityRows.length === 0 ? (
              <div className="space-y-1.5 rounded-2xl bg-well p-5 text-center">
                <p className="text-xs font-semibold text-ink">No activity yet</p>
                <p className="text-xs leading-relaxed text-muted">
                  Click <strong>Get Testnet XLM</strong> above to add free test funds and try your first transfer.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {activityRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-well text-primary"
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">{row.summary}</p>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                          <span>{row.source}</span>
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
                            <span>{formatActivityDate(row.createdAt)}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      {BigInt(row.amountStroops || "0") > 0n && (
                        <p className="text-sm font-semibold tabular-nums text-ink">
                          {formatFriendlyAmount(row.amountStroops)} {row.symbol}
                        </p>
                      )}
                      <p className={`text-[11px] font-semibold ${statusTextStyle(row.status)}`}>
                        {friendlyApprovalStatus(row.status)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>
        </div>

        {/* Companion Column: AI Assistants & Account Upgrade */}
        <div className="min-w-0 space-y-6 lg:col-span-5">
          <article className="surface-sheet min-w-0 space-y-5 p-6 sm:p-7">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-ink">AI Assistants</h2>
                <p className="mt-0.5 text-xs text-muted">Protected by daily spending limits</p>
              </div>
              <span
                role="status"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-well px-3 py-1 text-xs font-medium text-success"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                {activeAssistants.length} connected
              </span>
            </header>

            <div className="space-y-3 rounded-2xl bg-well p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {pendingCount > 0 ? `${pendingCount} Pending Request` : "Human-approved access"}
                </span>
                <span className="text-xs text-muted">Spending guardrails</span>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {pendingCount > 0
                  ? "An assistant proposed a transaction and is waiting for your confirmation."
                  : "Let Claude Desktop or Cursor check balances and propose transfers you approve here."}
              </p>
              <Link
                href={pendingCount > 0 ? "/agents?tab=requests" : "/agents?tab=new"}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
              >
                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pendingCount > 0 ? "Review Request" : "Connect Assistant"}</span>
              </Link>
            </div>

            {activeAssistants.length > 0 && (
              <div className="divide-y divide-hairline">
                {activeAssistants.slice(0, 3).map((tok) => (
                  <div
                    key={tok.token_id}
                    className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-ink">{tok.label}</p>
                        <p className="truncate text-[11px] text-muted">
                          {tok.scopes.length} permissions
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-medium tabular-nums text-muted">
                      {formatFriendlyAmount(tok.daily_limit_stroops)} XLM/d
                    </span>
                  </div>
                ))}
              </div>
            )}

            <footer className="flex items-center justify-between gap-2 border-t border-hairline pt-4">
              <button
                type="button"
                onClick={openFreezeModal}
                className="inline-flex items-center gap-1.5 rounded-full bg-danger-container px-3.5 py-1.5 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90"
              >
                <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isFrozen ? "Unpause Wallet" : "Pause All AI"}</span>
              </button>
              <Link
                href="/agents?tab=connected"
                className="rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              >
                Manage Access
              </Link>
            </footer>
          </article>

          <article className="surface-sheet space-y-3 p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-ink">Upgrade an older wallet</h2>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Check any existing Stellar account and move funds safely without pasting secret keys.
                </p>
              </div>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
            <Link
              href="/audit"
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              Check existing account
            </Link>
          </article>
        </div>
      </div>

      <TokenDetailSheet token={selectedToken} onClose={() => setSelectedTokenSac(null)} />
    </div>
  );
}
