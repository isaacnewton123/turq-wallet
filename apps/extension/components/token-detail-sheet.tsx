import { ArrowDownLeft, ArrowUpRight, Check, Copy, ExternalLink, Send, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ExtLink } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import {
  NATIVE_XLM_SAC_TESTNET,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  stellarExpertContractUrl,
  stellarLabTxUrl,
} from "@/lib/stroops";
import type { ApprovalStatus, BalanceEntry } from "@/lib/types";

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
  const { approvals, localActivity, openReceiveModal, announceNotice } = useWallet();
  const [copiedContract, setCopiedContract] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const meta = friendlyAssetMeta(token.sac_address, token.asset);

  const tokenActivity = useMemo(() => {
    const fromApprovals = approvals
      .filter((a) => a.asset_or_contract === token.sac_address)
      .map((a) => ({
        id: a.approval_id,
        summary: a.summary,
        amountStroops: a.amount_stroops,
        status: a.status,
        txHash: a.tx_hash,
        createdAt: a.updated_at || a.created_at,
      }));

    const fromLocal = localActivity
      .filter((item) => {
        if (token.sac_address === NATIVE_XLM_SAC_TESTNET && item.kind === "faucet") {
          return true;
        }
        return item.summary.includes(` ${meta.symbol}`);
      })
      .map((item) => ({
        id: item.id,
        summary: item.summary,
        amountStroops: item.amount_stroops,
        status: item.status as ApprovalStatus,
        txHash: item.tx_hash,
        createdAt: item.created_at,
      }));

    return [...fromLocal, ...fromApprovals]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 5);
  }, [approvals, localActivity, meta.symbol, token.sac_address]);

  const handleCopyContract = async () => {
    try {
      await navigator.clipboard.writeText(token.sac_address);
      setCopiedContract(true);
      setTimeout(() => setCopiedContract(false), 1800);
      announceNotice("success", "Token contract address copied.", { durationMs: 2400 });
    } catch {
      // Clipboard API can fail in restricted contexts
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 overscroll-contain"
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
        className="surface-sheet turq-scroll max-h-[92dvh] w-full max-w-md min-w-0 space-y-4 overflow-y-auto p-5 sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-xs font-semibold text-on-secondary-container"
            >
              {meta.symbol.slice(0, 4)}
            </div>
            <div className="min-w-0">
              <h2 id="token-detail-title" className="truncate text-base font-semibold text-ink">
                {meta.name}
              </h2>
              <p className="text-xs text-muted">{meta.symbol} on Stellar Testnet</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close token details"
            className="shrink-0 rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-w-0 rounded-2xl bg-well p-4">
          <p className="text-xs font-medium text-muted">Available balance</p>
          <p
            data-testid="token-detail-balance"
            className="mt-1 break-words text-2xl font-semibold tracking-tight tabular-nums text-ink"
          >
            {formatFriendlyAmount(token.amount_stroops)}{" "}
            <span className="text-base font-medium text-muted">{meta.symbol}</span>
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <ExtLink
            href={`/send?asset=${encodeURIComponent(token.sac_address)}`}
            data-testid="token-detail-send-btn"
            onClick={onClose}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Send {meta.symbol}</span>
          </ExtLink>
          <button
            type="button"
            data-testid="token-detail-receive-btn"
            onClick={() => {
              onClose();
              openReceiveModal();
            }}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            <ArrowDownLeft className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>Receive</span>
          </button>
        </div>

        <div className="min-w-0 space-y-2">
          <h3 className="text-xs font-semibold text-muted">Recent {meta.symbol} activity</h3>
          {tokenActivity.length === 0 ? (
            <div className="rounded-2xl bg-well p-3.5 text-center text-xs text-muted">
              No {meta.symbol} activity yet.
            </div>
          ) : (
            <div className="min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-3.5 py-1">
              {tokenActivity.map((row) => (
                <div
                  key={row.id}
                  className="flex min-w-0 items-center justify-between gap-2.5 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">
                      {row.summary}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className={`font-semibold ${statusColor(row.status)}`}>
                      {friendlyApprovalStatus(row.status)}
                    </span>
                    {row.txHash && (
                      <a
                        href={stellarLabTxUrl(row.txHash)}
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

        <div className="min-w-0 space-y-2 rounded-2xl bg-well p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-muted">Token contract</span>
            <div className="flex items-center gap-1.5">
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
                href={stellarExpertContractUrl(token.sac_address)}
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
