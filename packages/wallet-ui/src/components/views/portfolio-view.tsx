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
import { DEFAULT_PULSE_APP_URL } from "@turq/wallet-core/stroops-format";
import { useMemo, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import {
  INITIAL_RESOURCE_STATUS,
  useWalletActions,
  useWalletAuth,
  useWalletData,
} from "../../context/wallet-context";
import { useRovingTablist } from "../../lib/a11y-controls";
import type { ActivitySource, ApprovalStatus, BalanceEntry } from "../../types";
import { ActionRetryBanner } from "../action-retry-banner";
import { fluidButtonClassName } from "../fluid-button";
import { FocusRecoveryBoundary } from "../focus-recovery-boundary";
import { SegmentedControl } from "../segmented-control";
import { StatusMessage } from "../status-message";
import { TestnetBadge } from "../testnet-badge";
import { TokenDetailSheet } from "../token-detail-sheet";

type HomeTab = "tokens" | "activity";
const HOME_TABS: readonly HomeTab[] = ["tokens", "activity"];
const EAGER_BALANCE_ROW_COUNT = 8;
const EAGER_ACTIVITY_ROW_COUNT = 8;
const ACTIVITY_PAGE_SIZE = 20;

function sourceLabel(source: ActivitySource): string {
  switch (source) {
    case "ai_assistant":
      return "AI Assistant";
    case "faucet":
      return "Test funds";
    default:
      return "Wallet";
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
  const { identity, factoryContractId } = useWalletAuth();
  const {
    accountInfo,
    activity,
    accountStatus = INITIAL_RESOURCE_STATUS,
    activityStatus = INITIAL_RESOURCE_STATUS,
  } = useWalletData();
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
  const [visibleActivityCount, setVisibleActivityCount] = useState(ACTIVITY_PAGE_SIZE);
  const balanceHeadingRef = useRef<HTMLHeadingElement>(null);
  const activityPanelRef = useRef<HTMLDivElement>(null);
  const activityListRef = useRef<HTMLUListElement>(null);
  const nextActivityFocusIndexRef = useRef<number | null>(null);
  const walletTabs = useRovingTablist({
    items: HOME_TABS,
    value: homeTab,
    onChange: setHomeTab,
    idPrefix: "portfolio-items",
  });

  const balances = useMemo<BalanceEntry[]>(
    () => (accountInfo ? services.stroops.orderedWalletBalances(accountInfo.balances) : []),
    [accountInfo, services.stroops],
  );

  const selectedToken = useMemo(
    () => balances.find((b) => b.sac_address === selectedTokenSac) ?? null,
    [balances, selectedTokenSac],
  );

  const primaryXlmStroops =
    balances.find((b) => b.sac_address === services.stroops.NATIVE_XLM_SAC_TESTNET)
      ?.amount_stroops ?? "0";

  const activityRows = useMemo(
    () => activity.slice(0, visibleActivityCount),
    [activity, visibleActivityCount],
  );
  const remainingActivityCount = Math.max(0, activity.length - activityRows.length);
  const hasMoreActivity = remainingActivityCount > 0;

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const factoryMismatch = Boolean(
    identity.factory_contract_id &&
    factoryContractId &&
    identity.factory_contract_id !== factoryContractId,
  );
  const needsFirstActivation = Boolean(
    !factoryMismatch &&
    accountInfo &&
    (!accountInfo.deployed || !accountInfo.ml_dsa_public_key_hex),
  );
  const showSetupBanner = factoryMismatch || needsFirstActivation;

  const handleDeploy = async () => {
    if (deployBusy || faucetBusy) return;
    const isUpdate = factoryMismatch;
    setDeployBusy(true);
    try {
      const deployed = await deployCurrentAccount();
      announceNotice(
        "success",
        isUpdate
          ? deployed.already_deployed
            ? "Your wallet is already up to date on Stellar Testnet."
            : "Your wallet has been updated on Stellar Testnet."
          : deployed.already_deployed
            ? "Your wallet is already active on Stellar Testnet."
            : "Your wallet is now active on Stellar Testnet.",
      );
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    } finally {
      setDeployBusy(false);
    }
  };

  const handleFund = async () => {
    if (faucetBusy || deployBusy) return;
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
    <div className="mx-auto w-full min-w-0 max-w-[520px] space-y-3.5 @sm/wallet:space-y-5">
      <FocusRecoveryBoundary active={showSetupBanner} restoreFocusTo={balanceHeadingRef}>
        <div
          data-testid="portfolio-deploy-banner"
          className="flex min-w-0 flex-col gap-3 rounded-3xl border border-caution/35 bg-card p-4 @md/wallet:flex-row @md/wallet:items-center @md/wallet:justify-between @md/wallet:p-5"
        >
          <div className="min-w-0 space-y-0.5 @sm/wallet:space-y-1">
            <p className="text-sm font-semibold text-ink">
              {factoryMismatch ? "Update wallet" : "Activate wallet"}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              {factoryMismatch
                ? "A newer wallet version is available on Stellar Testnet. Your recovery phrase and funds stay safe."
                : "Activate your wallet once for free on Stellar Testnet so you can send tokens and use apps."}
            </p>
          </div>
          <button
            type="button"
            data-testid="portfolio-deploy-btn"
            onClick={() => void handleDeploy()}
            disabled={deployBusy || faucetBusy}
            className={fluidButtonClassName(
              "md-to-lg-wallet",
              "shrink-0 gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 @sm/wallet:gap-2 @sm/wallet:px-5",
            )}
          >
            <ShieldCheck className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" aria-hidden="true" />
            <span>
              {factoryMismatch
                ? deployBusy
                  ? "Updating…"
                  : "Update wallet"
                : deployBusy
                  ? "Activating…"
                  : "Activate wallet"}
            </span>
          </button>
        </div>
      </FocusRecoveryBoundary>

      <section
        aria-label="Portfolio summary"
        className="surface-sheet min-w-0 space-y-4 p-4 @sm/wallet:space-y-6 @sm/wallet:p-6 @md/wallet:p-7"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="turq-pill-badge inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-0.5 text-caption font-semibold text-on-secondary-container @sm/wallet:gap-1.5 @sm/wallet:px-3 @sm/wallet:py-1 @sm/wallet:text-xs">
            <ShieldCheck className="h-3 w-3 @sm/wallet:h-3.5 @sm/wallet:w-3.5" aria-hidden="true" />
            {isFrozen ? "Paused" : "Quantum-safe"}
          </span>

          <div className="flex items-center gap-1.5 @sm/wallet:gap-2">
            <TestnetBadge
              data-testid="portfolio-testnet-badge"
              className="@sm/wallet:px-3 @sm/wallet:py-1 @sm/wallet:text-xs"
            />
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
              aria-label="Refresh balances"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink disabled:opacity-50 @sm/wallet:h-8 @sm/wallet:w-8"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshBusy ? "motion-safe:animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="space-y-1 text-center @sm/wallet:space-y-1.5">
          {accountInfo ? (
            <>
              <h1
                ref={balanceHeadingRef}
                data-testid="portfolio-xlm-balance"
                className="text-3xl font-semibold tracking-tight tabular-nums text-ink @sm/wallet:text-4xl @md/wallet:text-display-lg"
              >
                {services.stroops.formatFriendlyAmount(primaryXlmStroops)}{" "}
                <span className="text-lg font-medium text-muted @sm/wallet:text-2xl">XLM</span>
              </h1>

              {primaryXlmStroops === "0" && (
                <p className="text-xs text-muted">Tap Free XLM to add free test funds.</p>
              )}
            </>
          ) : (
            <h1
              ref={balanceHeadingRef}
              data-testid="portfolio-xlm-balance"
              className="text-3xl font-semibold tracking-tight tabular-nums text-ink @sm/wallet:text-4xl @md/wallet:text-display-lg"
            >
              <span className="text-muted">—</span>{" "}
              <span className="text-lg font-medium text-muted @sm/wallet:text-2xl">XLM</span>
            </h1>
          )}

          <StatusMessage className="text-xs text-muted">
            {!accountInfo && accountStatus.loading ? "Loading balances…" : null}
          </StatusMessage>
        </div>

        <ActionRetryBanner
          message={accountStatus.error}
          onRetry={() => void handleRefresh()}
          retryDisabled={refreshBusy}
          restoreFocusTo={balanceHeadingRef}
          data-testid="portfolio-account-error"
          retryTestId="portfolio-account-retry-btn"
        />

        <div className="grid grid-cols-2 gap-2 @xl/wallet:grid-cols-4 @xl/wallet:gap-2.5">
          <Link
            href="/send"
            data-tour="action-send"
            className={fluidButtonClassName(
              "lg-to-xl-wallet",
              "gap-1.5 rounded-2xl bg-primary px-3 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
            )}
          >
            <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Send</span>
          </Link>

          <button
            type="button"
            data-tour="action-receive"
            onClick={openReceiveModal}
            className={fluidButtonClassName(
              "lg-to-xl-wallet",
              "gap-1.5 rounded-2xl bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
            )}
          >
            <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Receive</span>
          </button>

          <button
            type="button"
            data-tour="action-faucet"
            data-testid="faucet-btn"
            onClick={() => void handleFund()}
            disabled={faucetBusy || deployBusy}
            className={fluidButtonClassName(
              "lg-to-xl-wallet",
              "gap-1.5 rounded-2xl bg-well px-2.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50",
            )}
          >
            <Droplets className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 whitespace-normal break-words text-center">
              {faucetBusy ? "Adding…" : "Free XLM"}
            </span>
          </button>

          <a
            href={DEFAULT_PULSE_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={fluidButtonClassName(
              "lg-to-xl-wallet",
              "gap-1.5 rounded-2xl bg-well px-2.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
            )}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Savings</span>
            <ExternalLink className="h-3 w-3 shrink-0 text-muted" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </section>

      <section className="surface-sheet min-w-0 space-y-3.5 p-4 @sm/wallet:space-y-4 @sm/wallet:p-5 @md/wallet:p-6">
        <SegmentedControl
          variant="tabs"
          ariaLabel="Wallet items"
          className="inline-flex w-full flex-nowrap gap-1 overflow-x-auto rounded-full p-1"
          itemClassName="flex-1 shrink-0 whitespace-nowrap px-3 py-1.5 text-xs font-semibold @sm/wallet:px-3.5"
          items={[
            {
              value: "tokens",
              label: "Tokens",
              active: homeTab === "tokens",
              tabProps: walletTabs.getTabProps("tokens"),
              onSelect: () => setHomeTab("tokens"),
            },
            {
              value: "activity",
              label: `Activity${activity.length > 0 ? ` (${activity.length})` : ""}`,
              active: homeTab === "activity",
              tabProps: walletTabs.getTabProps("activity"),
              onSelect: () => setHomeTab("activity"),
            },
          ]}
        />

        <div className="min-w-0">
          <div
            {...walletTabs.getTabPanelProps("tokens", {
              hasFocusableContent: balances.length > 0,
            })}
          >
            <StatusMessage className="py-4 text-center text-xs text-muted @sm/wallet:py-5">
              {balances.length === 0
                ? accountStatus.loading
                  ? "Loading balances…"
                  : accountStatus.error
                    ? "Balances unavailable."
                    : null
                : null}
            </StatusMessage>
            {balances.length > 0 && (
              <ul role="list" className="m-0 list-none divide-y divide-hairline p-0">
                {balances.map((entry, idx) => {
                  const meta = services.stroops.friendlyAssetMeta(entry.sac_address, entry.asset);
                  return (
                    <li
                      key={entry.sac_address}
                      className={idx >= EAGER_BALANCE_ROW_COUNT ? "turq-deferred-row" : undefined}
                    >
                      <button
                        type="button"
                        data-testid={`balance-card-${entry.sac_address}`}
                        onClick={() => setSelectedTokenSac(entry.sac_address)}
                        className="flex w-full items-center justify-between gap-3 rounded-2xl px-1.5 py-3 text-left transition-colors duration-150 hover:bg-well @sm/wallet:px-2 @sm/wallet:py-3.5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3 @sm/wallet:gap-3.5">
                          <div
                            aria-hidden="true"
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-caption font-semibold text-on-secondary-container @sm/wallet:h-10 @sm/wallet:w-10 @sm/wallet:text-xs"
                          >
                            {meta.symbol.slice(0, 4)}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 @sm/wallet:gap-2.5">
                          <div className="text-right">
                            <p
                              data-testid={`balance-value-${entry.sac_address}`}
                              className="text-sm font-semibold tabular-nums text-ink @sm/wallet:text-base"
                            >
                              {services.stroops.formatFriendlyAmount(entry.amount_stroops)}
                            </p>
                            <p className="text-caption text-muted @sm/wallet:text-xs">
                              {meta.symbol}
                            </p>
                          </div>
                          <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {(() => {
            const activityPanelProps = walletTabs.getTabPanelProps("activity", {
              hasFocusableContent:
                Boolean(activityStatus.error) ||
                hasMoreActivity ||
                activityRows.some(
                  (row) =>
                    Boolean(row.tx_hash) ||
                    (row.status === "PENDING_APPROVAL" && Boolean(row.approval_id)),
                ),
            });
            return (
              <div
                {...activityPanelProps}
                ref={(el) => {
                  activityPanelRef.current = el;
                  activityPanelProps.ref(el);
                }}
              >
                <ActionRetryBanner
                  message={activityStatus.error}
                  onRetry={() => void handleRefresh()}
                  retryDisabled={refreshBusy}
                  restoreFocusTo={activityPanelRef}
                  data-testid="portfolio-activity-error"
                  retryTestId="portfolio-activity-retry-btn"
                  className="mb-3"
                />
                <StatusMessage className="py-4 text-center text-xs text-muted @sm/wallet:py-5">
                  {activityRows.length === 0 && activityStatus.loading && !activityStatus.error
                    ? "Loading activity…"
                    : null}
                </StatusMessage>
                {activityRows.length === 0 ? (
                  !activityStatus.loading && !activityStatus.error ? (
                    <div className="space-y-1 rounded-2xl bg-well p-5 text-center @sm/wallet:space-y-1.5 @sm/wallet:p-6">
                      <p className="text-xs font-semibold text-ink">No activity yet</p>
                      <p className="text-xs text-muted">
                        Your transfers, test funds, and AI approvals appear here.
                      </p>
                    </div>
                  ) : null
                ) : (
                  <ul
                    ref={activityListRef}
                    role="list"
                    className="list-none m-0 p-0 divide-y divide-hairline"
                  >
                    {activityRows.map((row, idx) => {
                      const hasAmount = BigInt(row.amount_stroops || "0") > 0n;
                      const prefix =
                        row.direction === "in" ? "+" : row.direction === "out" ? "-" : "";
                      const formattedDate = formatActivityDate(row.created_at);
                      return (
                        <li
                          key={row.id}
                          data-testid="activity-row"
                          className={`flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1 @sm/wallet:gap-4 @sm/wallet:py-3.5${
                            idx >= EAGER_ACTIVITY_ROW_COUNT ? " turq-deferred-row" : ""
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5 @sm/wallet:gap-3">
                            <div
                              aria-hidden="true"
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-well text-primary @sm/wallet:h-9 @sm/wallet:w-9"
                            >
                              {row.direction === "in" ? (
                                <ArrowDownLeft className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" />
                              ) : row.direction === "self" ? (
                                <ShieldCheck className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="break-words text-xs font-medium text-ink @sm/wallet:text-sm">
                                {row.summary}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted @sm/wallet:text-xs">
                                <span>{sourceLabel(row.source)}</span>
                                {formattedDate && (
                                  <time dateTime={row.created_at}>{formattedDate}</time>
                                )}
                                {row.status === "PENDING_APPROVAL" && row.approval_id && (
                                  <Link
                                    href={navigation.approvalHref(row.approval_id)}
                                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                  >
                                    Review
                                    <span className="sr-only"> for {row.summary}</span>
                                  </Link>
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
                              <p className="text-xs font-semibold tabular-nums text-ink @sm/wallet:text-sm">
                                {prefix}
                                {services.stroops.formatFriendlyAmount(row.amount_stroops)}
                                {row.symbol ? ` ${row.symbol}` : ""}
                              </p>
                            )}
                            <p
                              className={`text-2xs font-semibold @sm/wallet:text-caption ${statusTextStyle(row.status)}`}
                            >
                              {services.stroops.friendlyApprovalStatus(row.status)}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <FocusRecoveryBoundary
                  active={hasMoreActivity}
                  restoreFocusTo={() => {
                    const firstNewIdx = nextActivityFocusIndexRef.current;
                    nextActivityFocusIndexRef.current = null;
                    const list = activityListRef.current;
                    if (list && firstNewIdx !== null) {
                      const rowNode = list.childNodes[firstNewIdx];
                      if (rowNode && "focus" in rowNode) {
                        return rowNode as HTMLElement;
                      }
                    }
                    return activityPanelRef.current;
                  }}
                >
                  <div className="pt-3 text-center">
                    <button
                      type="button"
                      data-testid="activity-show-more-btn"
                      onClick={() => {
                        nextActivityFocusIndexRef.current = activityRows.length;
                        setVisibleActivityCount((count) => count + ACTIVITY_PAGE_SIZE);
                      }}
                      className={fluidButtonClassName(
                        "md-to-lg-wallet",
                        "rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
                      )}
                    >
                      Show more ({remainingActivityCount} remaining)
                    </button>
                  </div>
                </FocusRecoveryBoundary>
              </div>
            );
          })()}
        </div>
      </section>

      <TokenDetailSheet token={selectedToken} onClose={() => setSelectedTokenSac(null)} />
    </div>
  );
}
