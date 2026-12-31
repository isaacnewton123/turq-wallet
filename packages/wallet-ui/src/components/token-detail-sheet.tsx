"use client";

import { ArrowDownLeft, ArrowUpRight, ExternalLink, Send, X } from "lucide-react";
import { useMemo, useRef } from "react";
import { usePlatformNavigation, usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletData } from "../context/wallet-context";
import type { ApprovalStatus, BalanceEntry } from "../types";
import { AccessibleDialog } from "./accessible-dialog";
import { CompactActionLink } from "./compact-target";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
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

function TokenDetailDialog({ token, onClose }: { token: BalanceEntry; onClose: () => void }) {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const LinkComponent = navigation.Link;
  const { stroops } = services;
  const { activity } = useWalletData();
  const { openReceiveModal, announceNotice } = useWalletActions();

  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const meta = stroops.friendlyAssetMeta(token.sac_address, token.asset);

  const tokenActivity = useMemo(
    () => activity.filter((item) => item.asset_sac === token.sac_address).slice(0, 5),
    [activity, token.sac_address],
  );

  return (
    <AccessibleDialog
      modal={true}
      onClose={onClose}
      labelledBy="token-detail-title"
      initialFocusRef={closeButtonRef}
      testId="token-detail-sheet"
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-md min-w-0 space-y-4 overflow-y-auto p-5 sm:w-[calc(100dvw-2rem)] sm:space-y-5 sm:p-7"
    >
      <div className="flex items-start justify-between gap-3 sm:gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-xs font-semibold text-on-secondary-container sm:h-11 sm:w-11"
          >
            {meta.symbol.slice(0, 4)}
          </div>
          <div className="min-w-0">
            <h2
              id="token-detail-title"
              className="truncate text-base font-semibold text-ink sm:text-lg"
            >
              {meta.name}
            </h2>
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
          className="shrink-0 rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink sm:p-2"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="min-w-0 rounded-2xl bg-well p-4 sm:p-5">
        <p className="text-xs font-medium text-muted">Available balance</p>
        <p
          data-testid="token-detail-balance"
          className="mt-1 break-words text-2xl font-semibold tracking-tight tabular-nums text-ink sm:text-3xl"
        >
          {stroops.formatFriendlyAmount(token.amount_stroops)}{" "}
          <span className="text-base font-medium text-muted sm:text-lg">{meta.symbol}</span>
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
        <LinkComponent
          href={`/send?asset=${encodeURIComponent(token.sac_address)}`}
          data-testid="token-detail-send-btn"
          onClick={onClose}
          className={fluidButtonClassName(
            "lg",
            "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 sm:gap-2 sm:text-sm",
          )}
        >
          <Send className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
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
            "gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high sm:gap-2 sm:text-sm",
          )}
        >
          <ArrowDownLeft className="h-3.5 w-3.5 text-primary sm:h-4 sm:w-4" aria-hidden="true" />
          <span>Receive</span>
        </button>
      </div>

      <div className="min-w-0 space-y-2 sm:space-y-2.5">
        <h3 className="text-xs font-semibold text-muted">Recent {meta.symbol} activity</h3>
        {tokenActivity.length === 0 ? (
          <div className="rounded-2xl bg-well p-3.5 text-center text-xs text-muted sm:p-4">
            No {meta.symbol} activity yet.
          </div>
        ) : (
          <ul className="list-none m-0 p-0 min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-3.5 py-1 sm:px-4">
            {tokenActivity.map((row) => (
              <li
                key={row.id}
                className="flex min-w-0 items-center justify-between gap-2.5 py-2.5 text-xs sm:gap-3"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {row.direction === "in" ? (
                    <ArrowDownLeft
                      className="h-3.5 w-3.5 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                  ) : (
                    <ArrowUpRight
                      className="h-3.5 w-3.5 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">
                    {row.summary}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                  <span className={`font-semibold ${statusColor(row.status)}`}>
                    {stroops.friendlyApprovalStatus(row.status)}
                  </span>
                  {row.tx_hash && (
                    <CompactActionLink
                      href={stroops.stellarLabTxUrl(row.tx_hash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open transaction receipt for ${row.summary}`}
                      className="-my-1 -mr-1.5 text-primary hover:bg-container-high"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </CompactActionLink>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="min-w-0 space-y-2 rounded-2xl bg-well p-3.5 text-xs sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-muted">Token contract</span>
          <div className="flex items-center gap-1.5 sm:gap-2">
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
              onCopySuccess={() =>
                announceNotice("success", "Token contract address copied.", { durationMs: 2400 })
              }
              onCopyError={() =>
                announceNotice(
                  "error",
                  "Could not copy token contract address. Select and copy it manually.",
                )
              }
              liveStatus={{
                copiedMessage: "Token contract address copied.",
                errorMessage: "Could not copy token contract address. Select and copy it manually.",
              }}
              className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            />
            <a
              href={stroops.stellarExpertContractUrl(token.sac_address)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-caption font-semibold text-primary transition-colors duration-150 hover:bg-container-high"
            >
              Explorer
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        </div>
        <p
          data-testid="token-detail-contract-address"
          className="break-all font-mono text-caption leading-relaxed text-ink"
          translate="no"
        >
          {token.sac_address}
        </p>
      </div>
    </AccessibleDialog>
  );
}

export function TokenDetailSheet({ token, onClose }: TokenDetailSheetProps) {
  if (!token) return null;
  return <TokenDetailDialog key={token.sac_address} token={token} onClose={onClose} />;
}
