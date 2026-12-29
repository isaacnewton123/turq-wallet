import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  Droplets,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { TokenDetailSheet } from "@/components/token-detail-sheet";
import { ExtLink } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import { useRovingTablist } from "@/lib/a11y-controls";
import { formatActionableError } from "@/lib/api-client";
import {
  NATIVE_XLM_SAC_TESTNET,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  orderedWalletBalances,
  stellarExpertTxUrl,
} from "@turq/wallet-core";
import type { ActivitySource, ApprovalStatus, BalanceEntry } from "@turq/wallet-core";

type HomeTab = "tokens" | "activity";
const HOME_TABS: readonly HomeTab[] = ["tokens", "activity"];

function sourceLabel(source: ActivitySource): string {
  switch (source) {
    case "ai_assistant":
      return "AI Assistant";
    case "faucet":
      return "Faucet";
    default:
      return "On-chain";
  }
}

function statusTextStyle(status: ApprovalStatus): string {
  switch (status) {
    case "APPROVED_SETTLED":
      return "text-success";
    case "PENDING_APPROVAL":
    case "SUBMITTING":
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
    isCompact,
    identity,
    factoryContractId,
    accountInfo,
    activity,
    fundFromFaucet,
    deployCurrentAccount,
    refreshWalletState,
    openReceiveModal,
    announceNotice,
  } = useWallet();

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [deployBusy, setDeployBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [homeTab, setHomeTab] = useState<HomeTab>("tokens");
  const [selectedTokenSac, setSelectedTokenSac] = useState<string | null>(null);
  const walletTabs = useRovingTablist({
    items: HOME_TABS,
    value: homeTab,
    onChange: setHomeTab,
    idPrefix: "portfolio-items",
  });

  const balances = useMemo<BalanceEntry[]>(
    () => orderedWalletBalances(accountInfo?.balances ?? []),
    [accountInfo?.balances],
  );

  const selectedToken = useMemo(
    () => balances.find((b) => b.sac_address === selectedTokenSac) ?? null,
    [balances, selectedTokenSac],
  );

  const primaryXlmStroops =
    balances.find((b) => b.sac_address === NATIVE_XLM_SAC_TESTNET)?.amount_stroops ?? "0";

  const activityRows = useMemo(() => activity.slice(0, 20), [activity]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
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
    <div className={`mx-auto w-full min-w-0 max-w-[520px] ${isCompact ? "space-y-3.5" : "space-y-5"}`}>
      {needsDeploy && (
        <div
          data-testid="portfolio-deploy-banner"
          className="flex min-w-0 flex-col gap-3 rounded-3xl border border-caution/35 bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-semibold text-ink">Activation required</p>
            <p className="text-xs text-muted">
              Your Smart Account needs one free activation on Stellar Testnet.
            </p>
          </div>
          <button
            type="button"
            data-testid="portfolio-deploy-btn"
            onClick={() => void handleDeploy()}
            disabled={deployBusy || faucetBusy}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{deployBusy ? "Deploying…" : "Deploy Smart Account"}</span>
          </button>
        </div>
      )}

      <section
        data-tour="hero-balance"
        aria-label="Portfolio summary"
        className={`surface-sheet min-w-0 ${isCompact ? "space-y-4 p-4" : "space-y-6 p-6 sm:p-7"}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-0.5 text-[11px] font-semibold text-on-secondary-container">
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            {isFrozen ? "Paused" : "Quantum-safe"}
          </span>

          <div className="flex items-center gap-1.5">
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-2.5 py-0.5 text-[11px] font-medium text-muted"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Testnet
            </span>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              aria-label="Refresh balances"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="space-y-1 text-center">
          <h1
            data-testid="portfolio-xlm-balance"
            className={`font-semibold tracking-tight tabular-nums text-ink ${
              isCompact ? "text-3xl" : "text-4xl sm:text-[44px]"
            }`}
          >
            {formatFriendlyAmount(primaryXlmStroops)}{" "}
            <span className={`font-medium text-muted ${isCompact ? "text-lg" : "text-2xl"}`}>
              XLM
            </span>
          </h1>

          {primaryXlmStroops === "0" && (
            <p className="text-xs text-muted">Tap Get Testnet XLM to add free test funds.</p>
          )}
        </div>

        <div className={`grid gap-2 ${isCompact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
          <ExtLink
            href="/send"
            data-tour="action-send"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl bg-primary px-3 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
          >
            <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Send</span>
          </ExtLink>

          <button
            type="button"
            onClick={openReceiveModal}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Receive</span>
          </button>

          <button
            type="button"
            data-tour="action-faucet"
            data-testid="faucet-btn"
            onClick={() => void handleFund()}
            disabled={faucetBusy}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl bg-well px-2.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
          >
            <Droplets className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">{faucetBusy ? "Adding…" : "Get Testnet XLM"}</span>
          </button>

          <a
            href="https://pulse.turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Savings</span>
          </a>
        </div>
      </section>

      <section className={`surface-sheet min-w-0 space-y-3.5 ${isCompact ? "p-4" : "p-5 sm:p-6"}`}>
        <div
          role="tablist"
          aria-label="Wallet items"
          className="inline-flex w-full items-center gap-1 rounded-full border border-hairline bg-well p-1"
        >
          <button
            type="button"
            {...walletTabs.getTabProps("tokens")}
            onClick={() => setHomeTab("tokens")}
            className={`flex-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
              homeTab === "tokens" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
            }`}
          >
            Tokens
          </button>
          <button
            type="button"
            {...walletTabs.getTabProps("activity")}
            onClick={() => setHomeTab("activity")}
            className={`flex-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150 ${
              homeTab === "activity" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
            }`}
          >
            Activity{activityRows.length > 0 ? ` (${activityRows.length})` : ""}
          </button>
        </div>

        <div className="min-w-0">
          <div
            {...walletTabs.getTabPanelProps("tokens")}
            hidden={homeTab !== "tokens"}
            className="divide-y divide-hairline"
          >
            {homeTab === "tokens" &&
              balances.map((entry) => {
                const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
                return (
                  <button
                    key={entry.sac_address}
                    type="button"
                    data-testid={`balance-card-${entry.sac_address}`}
                    onClick={() => setSelectedTokenSac(entry.sac_address)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl px-1.5 py-3 text-left transition-colors duration-150 hover:bg-well"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-[11px] font-semibold text-on-secondary-container"
                      >
                        {meta.symbol.slice(0, 4)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                        <p className="text-[11px] text-muted">{meta.symbol}</p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <div className="text-right">
                        <p
                          data-testid={`balance-value-${entry.sac_address}`}
                          className="text-sm font-semibold tabular-nums text-ink sm:text-base"
                        >
                          {formatFriendlyAmount(entry.amount_stroops)}
                        </p>
                        <p className="text-[11px] text-muted">{meta.symbol}</p>
                      </div>
                      <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
          </div>

          <div
            {...walletTabs.getTabPanelProps("activity")}
            hidden={homeTab !== "activity"}
          >
            {homeTab === "activity" &&
              (activityRows.length === 0 ? (
                <div className="space-y-1 rounded-2xl bg-well p-5 text-center">
                  <p className="text-xs font-semibold text-ink">No activity yet</p>
                  <p className="text-xs text-muted">
                    Your transfers, faucet drips, and AI approvals appear here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-hairline">
                  {activityRows.map((row) => {
                    const hasAmount = BigInt(row.amount_stroops || "0") > 0n;
                    const prefix =
                      row.direction === "in" ? "+" : row.direction === "out" ? "-" : "";
                    return (
                      <div
                        key={row.id}
                        data-testid="activity-row"
                        className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div
                            aria-hidden="true"
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-well text-primary"
                          >
                            {row.direction === "in" ? (
                              <ArrowDownLeft className="h-3.5 w-3.5" />
                            ) : row.direction === "self" ? (
                              <ShieldCheck className="h-3.5 w-3.5" />
                            ) : (
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-ink sm:text-sm">
                              {row.summary}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                              <span>{sourceLabel(row.source)}</span>
                              <span>{formatActivityDate(row.created_at)}</span>
                              {row.tx_hash && (
                                <a
                                  href={stellarExpertTxUrl(row.tx_hash)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                >
                                  Receipt
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          {hasAmount && (
                            <p className="text-xs font-semibold tabular-nums text-ink sm:text-sm">
                              {prefix}
                              {formatFriendlyAmount(row.amount_stroops)}
                              {row.symbol ? ` ${row.symbol}` : ""}
                            </p>
                          )}
                          <p className={`text-[10px] font-semibold ${statusTextStyle(row.status)}`}>
                            {friendlyApprovalStatus(row.status)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
          </div>
        </div>
      </section>

      <TokenDetailSheet token={selectedToken} onClose={() => setSelectedTokenSac(null)} />
    </div>
  );
}
