"use client";

import { ArrowDownLeft, ArrowUpRight, Check, Copy, ExternalLink, Send, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { usePlatformAdapter } from "../context/platform-adapter";
import { useWallet } from "../context/wallet-context";
import type { ApprovalStatus, BalanceEntry } from "../types";

interface TokenDetailSheetProps {
  token: BalanceEntry | null;
  onClose: () => void;
}

function statusColor(status: ApprovalStatus): string {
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

function TokenDetailDialog({
  token,
  onClose,
}: {
  token: BalanceEntry;
  onClose: () => void;
}) {
  const { navigation, services } = usePlatformAdapter();
  const LinkComponent = navigation.Link;
  const { stroops } = services;
  const { activity, openReceiveModal, announceNotice } = useWallet();
  const [copiedContract, setCopiedContract] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const meta = stroops.friendlyAssetMeta(token.sac_address, token.asset);

  const tokenActivity = useMemo(
    () => activity.filter((item) => item.asset_sac === token.sac_address).slice(0, 5),
    [activity, token.sac_address],
  );

  const handleCopyContract = async () => {
    try {
      await navigator.clipboard.writeText(token.sac_address);
      setCopiedContract(true);
      setTimeout(() => setCopiedContract(false), 1800);
      announceNotice("success", "Token contract address copied.", { durationMs: 2400 });
    } catch {
      // Clipboard API can fail in restricted browser contexts.
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 overscroll-contain sm:p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="token-detail-title"
        data-testid="token-detail-sheet"
        className="surface-sheet turq-scroll max-h-[92dvh] w-full max-w-md min-w-0 space-y-4 overflow-y-auto p-5 sm:space-y-5 sm:p-7"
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
              <p className="text-xs text-muted">{meta.symbol} on Stellar Testnet</p>
            </div>
          </div>
          <button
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
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 sm:gap-2 sm:text-sm"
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
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high sm:gap-2 sm:text-sm"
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
            <div className="min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-3.5 py-1 sm:px-4">
              {tokenActivity.map((row) => (
                <div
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
                      <a
                        href={stroops.stellarLabTxUrl(row.tx_hash)}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Open transaction receipt"
                        className="text-primary hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-2 rounded-2xl bg-well p-3.5 text-xs sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-muted">Token contract</span>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                data-testid="token-detail-copy-contract"
                onClick={() => void handleCopyContract()}
                className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-[11px] font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              >
                {copiedContract ? (
                  <Check className="h-3 w-3 text-success" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3 text-muted" aria-hidden="true" />
                )}
                {copiedContract ? "Copied" : "Copy"}
              </button>
              <a
                href={stroops.stellarExpertContractUrl(token.sac_address)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-[11px] font-semibold text-primary transition-colors duration-150 hover:bg-container-high"
              >
                Explorer
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          </div>
          <p
            data-testid="token-detail-contract-address"
            className="break-all font-mono text-[11px] leading-relaxed text-ink"
            translate="no"
          >
            {token.sac_address}
          </p>
        </div>
      </div>
    </div>
  );
}

export function TokenDetailSheet({ token, onClose }: TokenDetailSheetProps) {
  if (!token) return null;
  return <TokenDetailDialog key={token.sac_address} token={token} onClose={onClose} />;
}
