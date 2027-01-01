"use client";

import { ArrowDownLeft, ArrowUpRight, ExternalLink, Send, ShieldCheck, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../context/platform-adapter";
import {
  INITIAL_RESOURCE_STATUS,
  useWalletActions,
  useWalletData,
} from "../context/wallet-context";
import type { ApprovalStatus, BalanceEntry } from "../types";
import { AccessibleDialog } from "./accessible-dialog";
import { CompactTextLink } from "./compact-target";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
import { StatusBanner } from "./status-banner";
import { StatusMessage } from "./status-message";
import { TechDetails, TechDetailsList, TechDetailsRow } from "./tech-details";
import { TestnetBadge } from "./testnet-badge";

interface TokenDetailSheetProps {
  token: BalanceEntry | null;
  onClose: () => void;
}

function statusColor(status: ApprovalStatus): string {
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

let cachedRelativeTimeFormatter: Intl.RelativeTimeFormat | null = null;

function getRelativeTimeFormatter(): Intl.RelativeTimeFormat {
  if (!cachedRelativeTimeFormatter) {
    cachedRelativeTimeFormatter = new Intl.RelativeTimeFormat(undefined, {
      numeric: "auto",
      style: "long",
    });
  }
  return cachedRelativeTimeFormatter;
}

export function formatRelativeActivityTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSeconds = Math.round((ts - nowMs) / 1000);
  const absSeconds = Math.abs(diffSeconds);
  if (absSeconds < 45) return "Just now";

  const formatter = getRelativeTimeFormatter();
  if (absSeconds < 3600) {
    return formatter.format(Math.round(diffSeconds / 60), "minute");
  }
  if (absSeconds < 86400) {
    return formatter.format(Math.round(diffSeconds / 3600), "hour");
  }
  if (absSeconds < 86400 * 30) {
    return formatter.format(Math.round(diffSeconds / 86400), "day");
  }
  if (absSeconds < 86400 * 365) {
    return formatter.format(Math.round(diffSeconds / (86400 * 30)), "month");
  }
  return formatter.format(Math.round(diffSeconds / (86400 * 365)), "year");
}

function TokenDetailDialog({ token, onClose }: { token: BalanceEntry; onClose: () => void }) {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const LinkComponent = navigation.Link;
  const { stroops } = services;
  const { activity, activityStatus = INITIAL_RESOURCE_STATUS } = useWalletData();
  const { openReceiveModal, refreshWalletState } = useWalletActions();
  const [refreshBusy, setRefreshBusy] = useState(false);

  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const meta = stroops.friendlyAssetMeta(token.sac_address, token.asset);

  const tokenActivity = useMemo(
    () => activity.filter((item) => item.asset_sac === token.sac_address).slice(0, 5),
    [activity, token.sac_address],
  );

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
    <AccessibleDialog
      modal={true}
      onClose={onClose}
      labelledBy="token-detail-title"
      initialFocusRef={closeButtonRef}
      testId="token-detail-sheet"
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-md min-w-0 overflow-y-auto"
    >
      <div className="space-y-4 p-5 @sm/dialog:space-y-5 @sm/dialog:p-7">
        <div className="flex items-start justify-between gap-3 @sm/dialog:gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-xs font-semibold text-on-secondary-container @sm/dialog:h-11 @sm/dialog:w-11"
            >
              {meta.symbol.slice(0, 4)}
            </div>
            <div className="min-w-0">
              <h1
                id="token-detail-title"
                className="truncate text-base font-semibold text-ink @sm/dialog:text-lg"
              >
                {meta.name}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <p className="text-xs text-muted">{meta.symbol} on Stellar</p>
                <TestnetBadge data-testid="token-detail-testnet-badge" />
              </div>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close token details"
            className="shrink-0 rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink @sm/dialog:p-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-w-0 rounded-2xl bg-well p-4 @sm/dialog:p-5">
          <p className="text-xs font-medium text-muted">Available balance</p>
          <p
            data-testid="token-detail-balance"
            className="mt-1 break-words text-2xl font-semibold tracking-tight tabular-nums text-ink @sm/dialog:text-3xl"
          >
            {stroops.formatFriendlyAmount(token.amount_stroops)}{" "}
            <span className="text-base font-medium text-muted @sm/dialog:text-lg">
              {meta.symbol}
            </span>
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5 @sm/dialog:gap-3">
          <LinkComponent
            href={`/send?asset=${encodeURIComponent(token.sac_address)}`}
            data-testid="token-detail-send-btn"
            onClick={onClose}
            className={fluidButtonClassName(
              "lg",
              "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/dialog:gap-2 @sm/dialog:text-sm",
            )}
          >
            <Send className="h-3.5 w-3.5 @sm/dialog:h-4 @sm/dialog:w-4" aria-hidden="true" />
            <span>Send {meta.symbol}</span>
          </LinkComponent>
          <button
            type="button"
            data-testid="token-detail-receive-btn"
            onClick={() => {
              onClose();
              openReceiveModal();
            }}
            className={fluidButtonClassName(
              "lg",
              "gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/dialog:gap-2 @sm/dialog:text-sm",
            )}
          >
            <ArrowDownLeft
              className="h-3.5 w-3.5 text-primary @sm/dialog:h-4 @sm/dialog:w-4"
              aria-hidden="true"
            />
            <span>Receive</span>
          </button>
        </div>

        <div className="min-w-0 space-y-2 @sm/dialog:space-y-2.5">
          <h2 className="text-xs font-semibold text-muted">Recent {meta.symbol} activity</h2>
          {activityStatus.error && (
            <StatusBanner
              tone="alert"
              live={false}
              data-testid="token-detail-activity-error"
              className="flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/dialog:flex-row @sm/dialog:items-center @sm/dialog:justify-between @sm/dialog:p-4"
            >
              <p className="min-w-0 leading-relaxed">{activityStatus.error}</p>
              <button
                type="button"
                data-testid="token-detail-activity-retry-btn"
                onClick={() => void handleRefresh()}
                disabled={refreshBusy}
                className={fluidButtonClassName(
                  "md",
                  "shrink-0 rounded-full bg-surface px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50",
                )}
              >
                Retry
              </button>
            </StatusBanner>
          )}
          <StatusMessage className="rounded-2xl bg-well p-3.5 text-center text-xs text-muted @sm/dialog:p-4">
            {tokenActivity.length === 0 && activityStatus.loading && !activityStatus.error
              ? "Loading activity…"
              : null}
          </StatusMessage>
          {tokenActivity.length === 0 ? (
            !activityStatus.loading && !activityStatus.error ? (
              <div className="rounded-2xl bg-well p-3.5 text-center text-xs text-muted @sm/dialog:p-4">
                No {meta.symbol} activity yet.
              </div>
            ) : null
          ) : (
            <ul
              role="list"
              className="list-none m-0 p-0 min-w-0 divide-y divide-hairline overflow-clip rounded-2xl bg-well px-3.5 py-1 @sm/dialog:px-4"
            >
              {tokenActivity.map((row) => {
                const hasAmount = BigInt(row.amount_stroops || "0") > 0n;
                const prefix = row.direction === "in" ? "+" : row.direction === "out" ? "-" : "";
                const amountSymbol = row.symbol || meta.symbol;
                const relativeTime = formatRelativeActivityTime(row.created_at);
                return (
                  <li
                    key={row.id}
                    className="flex min-w-0 items-center justify-between gap-2.5 py-2.5 text-xs @sm/dialog:gap-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {row.direction === "in" ? (
                        <ArrowDownLeft
                          className="h-3.5 w-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      ) : row.direction === "self" ? (
                        <ShieldCheck
                          className="h-3.5 w-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowUpRight
                          className="h-3.5 w-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-ink">{row.summary}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
                          {relativeTime && <time dateTime={row.created_at}>{relativeTime}</time>}
                          {row.tx_hash && (
                            <CompactTextLink
                              href={stroops.stellarExpertTxUrl(row.tx_hash)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="gap-1 font-medium text-primary hover:underline"
                            >
                              Receipt
                              <span className="sr-only"> for {row.summary}</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </CompactTextLink>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      {hasAmount && (
                        <p className="text-xs font-semibold tabular-nums text-ink">
                          {prefix}
                          {stroops.formatFriendlyAmount(row.amount_stroops)} {amountSymbol}
                        </p>
                      )}
                      <p className={`text-caption font-semibold ${statusColor(row.status)}`}>
                        {stroops.friendlyApprovalStatus(row.status)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <TechDetails label="Technical details" testId="token-detail-tech-details">
          <TechDetailsList layout="stacked">
            <TechDetailsRow
              label="Token contract"
              value={token.sac_address}
              code
              breakAll
              testId="token-detail-contract-address"
              valueClassName="text-caption leading-relaxed text-ink"
              actions={
                <>
                  <CopyButton
                    text={token.sac_address}
                    data-testid="token-detail-copy-contract"
                    label="Copy"
                    copiedLabel="Copied"
                    errorLabel="Copy failed"
                    iconClassName="h-3 w-3"
                    idleIconClassName="text-muted"
                    copiedIconClassName="text-success"
                    errorIconClassName="text-danger"
                    errorClassName="text-danger"
                    liveStatus={{
                      copiedMessage: "Token contract address copied.",
                      errorMessage:
                        "Could not copy token contract address. Select and copy it manually.",
                    }}
                    className="inline-flex items-center gap-1 touch-target-24 rounded-full bg-card px-2.5 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                  />
                  <a
                    href={stroops.stellarExpertContractUrl(token.sac_address)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 touch-target-24 rounded-full bg-card px-2.5 py-1 text-caption font-semibold text-primary transition-colors duration-150 hover:bg-container-high"
                  >
                    Explorer
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </>
              }
            />
          </TechDetailsList>
        </TechDetails>
      </div>
    </AccessibleDialog>
  );
}

export function TokenDetailSheet({ token, onClose }: TokenDetailSheetProps) {
  if (!token) return null;
  return <TokenDetailDialog key={token.sac_address} token={token} onClose={onClose} />;
}
