"use client";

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
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { useRovingTablist } from "../../lib/a11y-controls";
import type { ActivitySource, ApprovalStatus, BalanceEntry } from "../../types";
import { TokenDetailSheet } from "../token-detail-sheet";

type HomeTab = "tokens" | "activity";
const HOME_TABS: readonly HomeTab[] = ["tokens", "activity"];
const EAGER_ACTIVITY_ROW_COUNT = 8;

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

let cachedActivityDateFormatter: Intl.DateTimeFormat | null = null;

function getActivityDateFormatter(): Intl.DateTimeFormat {
  if (!cachedActivityDateFormatter) {
    cachedActivityDateFormatter = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return cachedActivityDateFormatter;
}

export function formatActivityDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return getActivityDateFormatter().format(new Date(ts));
}

export function PortfolioView() {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const { isCompact, identity, factoryContractId } = useWalletAuth();
  const { accountInfo, activity } = useWalletData();
  const {
    fundFromFaucet,
    deployCurrentAccount,
    refreshWalletState,
    openReceiveModal,
    announceNotice,
  } = useWalletActions();

  const Link = navigation.Link;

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
    () => services.stroops.orderedWalletBalances(accountInfo?.balances ?? []),
    [accountInfo?.balances, services.stroops],
  );

  const selectedToken = useMemo(
    () => balances.find((b) => b.sac_address === selectedTokenSac) ?? null,
    [balances, selectedTokenSac],
  );

  const primaryXlmStroops =
    balances.find((b) => b.sac_address === services.stroops.NATIVE_XLM_SAC_TESTNET)
      ?.amount_stroops ?? "0";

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
      announceNotice("error", services.formatActionableError(err));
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
      announceNotice("error", services.formatActionableError(err));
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
    <div
      className={`mx-auto w-full min-w-0 max-w-[520px] ${isCompact ? "space-y-3.5" : "space-y-5"}`}
    >
      {needsDeploy && (
        <div
          data-testid="portfolio-deploy-banner"
          className="flex min-w-0 flex-col gap-3 rounded-3xl border border-caution/35 bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
        >
          <div className="min-w-0 space-y-0.5 sm:space-y-1">
            <p className="text-sm font-semibold text-ink">Activation required</p>
            <p className="text-xs leading-relaxed text-muted">
              Your Smart Account needs one free activation on Stellar Testnet.
            </p>
          </div>
          <button
            type="button"
            data-testid="portfolio-deploy-btn"
            onClick={() => void handleDeploy()}
            disabled={deployBusy || faucetBusy}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 sm:h-10 sm:gap-2 sm:px-5"
          >
            <ShieldCheck className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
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
          <span
            className={`inline-flex items-center rounded-full bg-secondary-container font-semibold text-on-secondary-container ${
              isCompact ? "gap-1 px-2.5 py-0.5 text-[11px]" : "gap-1.5 px-3 py-1 text-xs"
            }`}
          >
            <ShieldCheck className={isCompact ? "h-3 w-3" : "h-3.5 w-3.5"} aria-hidden="true" />
            {isFrozen ? "Paused" : "Quantum-safe"}
          </span>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <span
              role="status"
              className={`inline-flex items-center gap-1.5 rounded-full bg-well font-medium text-muted ${
                isCompact ? "px-2.5 py-0.5 text-[11px]" : "px-3 py-1 text-xs"
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Testnet
            </span>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              aria-label="Refresh balances"
              className={`inline-flex items-center justify-center rounded-full bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink disabled:opacity-50 ${
                isCompact ? "h-7 w-7" : "h-8 w-8"
              }`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "motion-safe:animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="space-y-1 text-center sm:space-y-1.5">
          <h1
            data-testid="portfolio-xlm-balance"
            className={`font-semibold tracking-tight tabular-nums text-ink ${
              isCompact ? "text-3xl" : "text-4xl sm:text-[44px]"
            }`}
          >
            {services.stroops.formatFriendlyAmount(primaryXlmStroops)}{" "}
            <span className={`font-medium text-muted ${isCompact ? "text-lg" : "text-2xl"}`}>
              XLM
            </span>
          </h1>

          {primaryXlmStroops === "0" && (
            <p className="text-xs text-muted">Tap Get Testnet XLM to add free test funds.</p>
          )}
        </div>

        <div
          className={`grid gap-2 ${isCompact ? "grid-cols-2" : "grid-cols-2 gap-2.5 sm:grid-cols-4"}`}
        >
          <Link
            href="/send"
            data-tour="action-send"
            className={`inline-flex items-center justify-center gap-1.5 rounded-2xl bg-primary px-3 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 ${
              isCompact ? "h-10" : "h-11"
            }`}
          >
            <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Send</span>
          </Link>

          <button
            type="button"
            onClick={openReceiveModal}
            className={`inline-flex items-center justify-center gap-1.5 rounded-2xl bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high ${
              isCompact ? "h-10" : "h-11"
            }`}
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
            className={`inline-flex items-center justify-center gap-1.5 rounded-2xl bg-well px-2.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50 ${
              isCompact ? "h-10" : "h-11"
            }`}
          >
            <Droplets className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">{faucetBusy ? "Adding…" : "Get Testnet XLM"}</span>
          </button>

          <a
            href="https://pulse.turqwallet.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center justify-center gap-1.5 rounded-2xl bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high ${
              isCompact ? "h-10" : "h-11"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Savings</span>
          </a>
        </div>
      </section>

      <section
        className={`surface-sheet min-w-0 ${isCompact ? "space-y-3.5 p-4" : "space-y-4 p-5 sm:p-6"}`}
      >
        <div
          role="tablist"
          aria-label="Wallet items"
          className="inline-flex w-full items-center gap-1 rounded-full border border-hairline bg-well p-1"
        >
          <button
            type="button"
            {...walletTabs.getTabProps("tokens")}
            onClick={() => setHomeTab("tokens")}
            className={`flex-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150 sm:px-3.5 ${
              homeTab === "tokens" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
            }`}
          >
            Tokens
          </button>
          <button
            type="button"
            {...walletTabs.getTabProps("activity")}
            onClick={() => setHomeTab("activity")}
            className={`flex-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors duration-150 sm:px-3.5 ${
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
                const meta = services.stroops.friendlyAssetMeta(entry.sac_address, entry.asset);
                return (
                  <button
                    key={entry.sac_address}
                    type="button"
                    data-testid={`balance-card-${entry.sac_address}`}
                    onClick={() => setSelectedTokenSac(entry.sac_address)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl px-1.5 py-3 text-left transition-colors duration-150 hover:bg-well sm:px-2 sm:py-3.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-3.5">
                      <div
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-[11px] font-semibold text-on-secondary-container sm:h-10 sm:w-10 sm:text-xs"
                      >
                        {meta.symbol.slice(0, 4)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                        <p className="text-[11px] text-muted sm:text-xs">{meta.symbol}</p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
                      <div className="text-right">
                        <p
                          data-testid={`balance-value-${entry.sac_address}`}
                          className="text-sm font-semibold tabular-nums text-ink sm:text-base"
                        >
                          {services.stroops.formatFriendlyAmount(entry.amount_stroops)}
                        </p>
                        <p className="text-[11px] text-muted sm:text-xs">{meta.symbol}</p>
                      </div>
                      <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
          </div>

          <div {...walletTabs.getTabPanelProps("activity")} hidden={homeTab !== "activity"}>
            {homeTab === "activity" &&
              (activityRows.length === 0 ? (
                <div className="space-y-1 rounded-2xl bg-well p-5 text-center sm:space-y-1.5 sm:p-6">
                  <p className="text-xs font-semibold text-ink">No activity yet</p>
                  <p className="text-xs text-muted">
                    Your transfers, faucet drips, and AI approvals appear here.
                  </p>
                </div>
              ) : (
                <ul className="list-none m-0 p-0 divide-y divide-hairline">
                  {activityRows.map((row, idx) => {
                    const hasAmount = BigInt(row.amount_stroops || "0") > 0n;
                    const prefix =
                      row.direction === "in" ? "+" : row.direction === "out" ? "-" : "";
                    const formattedDate = formatActivityDate(row.created_at);
                    return (
                      <li
                        key={row.id}
                        data-testid="activity-row"
                        className={`flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1 sm:gap-4 sm:py-3.5${
                          idx >= EAGER_ACTIVITY_ROW_COUNT ? " turq-deferred-row" : ""
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                          <div
                            aria-hidden="true"
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-well text-primary sm:h-9 sm:w-9"
                          >
                            {row.direction === "in" ? (
                              <ArrowDownLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            ) : row.direction === "self" ? (
                              <ShieldCheck className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            ) : (
                              <ArrowUpRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-ink sm:text-sm">
                              {row.summary}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted sm:text-xs">
                              <span>{sourceLabel(row.source)}</span>
                              {formattedDate && (
                                <time dateTime={row.created_at}>{formattedDate}</time>
                              )}
                              {row.tx_hash && (
                                <a
                                  href={services.stroops.stellarExpertTxUrl(row.tx_hash)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                >
                                  Receipt
                                  <span className="sr-only"> for {row.summary}</span>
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
                              {services.stroops.formatFriendlyAmount(row.amount_stroops)}
                              {row.symbol ? ` ${row.symbol}` : ""}
                            </p>
                          )}
                          <p
                            className={`text-[10px] font-semibold sm:text-[11px] ${statusTextStyle(row.status)}`}
                          >
                            {services.stroops.friendlyApprovalStatus(row.status)}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </div>
        </div>
      </section>

      <TokenDetailSheet token={selectedToken} onClose={() => setSelectedTokenSac(null)} />
    </div>
  );
}
