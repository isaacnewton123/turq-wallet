"use client";

import { AlertTriangle, CheckCircle2, ExternalLink, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { createRpcServer, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  stellarLabTxUrl,
} from "@/lib/stroops";
import type { ApprovalItemResponse } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

export function ApproveDetailView() {
  const params = useParams<{ approvalId: string }>();
  const approvalId = params?.approvalId ?? "";
  const { identity, approvals, refreshWalletState, announceNotice } = useWallet();

  const [item, setItem] = useState<ApprovalItemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!approvalId) return;
    let active = true;
    void turqApi
      .getApprovalItem(approvalId)
      .then((res) => {
        if (active) {
          setItem(res);
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (active) setLoadError(formatActionableError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [approvalId, approvals]);

  if (!identity) return null;

  const handleApproveAndSign = async () => {
    if (!item || busy) return;
    setBusy(true);
    setActionError(null);

    try {
      const rpcUrl = getStellarRpcUrl();
      let expirationLedger = 60_000;
      try {
        const latest = await createRpcServer(rpcUrl).getLatestLedger();
        expirationLedger = latest.sequence + 60;
      } catch {
        // Fallback ledger expiration when RPC latest-ledger lookup is unavailable
      }

      const enforced = await signAndEnforceEnvelope({
        rpcUrl,
        assembledXdrB64: item.unsigned_xdr,
        walletCAddress: identity.c_address,
        networkPassphrase: item.network_passphrase || STELLAR_TESTNET_PASSPHRASE,
        expirationLedger,
        signPayloadHex: (payloadHex) => cryptoWorker.signSorobanAuth(payloadHex),
      });

      const res = await turqApi.submitApproval(item.approval_id, enforced.enforcingTxXdr);
      setItem((prev) => (prev ? { ...prev, ...res.approval } : null));
      await refreshWalletState();
      announceNotice("success", "Request approved and completed on Stellar Testnet.");
    } catch (err) {
      setActionError(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!item || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await turqApi.rejectApproval(
        item.approval_id,
        "Declined by wallet owner",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      setItem((prev) => (prev ? { ...prev, ...updated } : null));
      await refreshWalletState();
      announceNotice("info", "Request declined.");
    } catch (err) {
      setActionError(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="surface-sheet mx-auto w-full min-w-0 max-w-[480px] p-6 text-sm text-muted">
        Loading request details…
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <div
        role="alert"
        className="mx-auto w-full min-w-0 max-w-[480px] rounded-3xl border border-danger/30 bg-danger-container p-6 text-sm text-on-danger-container break-words [overflow-wrap:anywhere]"
      >
        {loadError ?? "Approval request not found."}
      </div>
    );
  }

  const addressMismatch = item.c_address !== identity.c_address;
  const isPending = item.status === "PENDING_APPROVAL";
  const assetMeta = friendlyAssetMeta(item.asset_or_contract);

  return (
    <div className="mx-auto w-full min-w-0 max-w-[500px] space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-ink">Review AI Request</h1>
          <p className="mt-1 text-sm text-muted">
            Check the details below before approving from your wallet.
          </p>
        </div>
        <Link
          href="/agents"
          className="shrink-0 rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
        >
          Back to AI Agents
        </Link>
      </div>

      {addressMismatch && (
        <div
          role="alert"
          className="rounded-2xl border border-danger/30 bg-danger-container p-4 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
        >
          This request belongs to wallet <code className="break-all font-mono">{item.c_address}</code>, while
          your current unlocked wallet is <code className="break-all font-mono">{identity.c_address}</code>.
        </div>
      )}

      <article className="surface-sheet min-w-0 space-y-5 overflow-hidden p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            data-testid="approval-detail-status"
            className={`rounded-full bg-well px-3 py-1 text-xs font-semibold ${
              item.status === "APPROVED_SETTLED"
                ? "text-success"
                : item.status === "PENDING_APPROVAL"
                  ? "text-caution"
                  : "text-danger"
            }`}
          >
            {friendlyApprovalStatus(item.status)}
          </span>
          <span className="text-xs font-medium text-muted">Network fee: Free</span>
        </div>

        <p className="text-lg font-semibold text-ink break-words [overflow-wrap:anywhere]">
          {item.summary}
        </p>

        <div className="min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-4 py-1 text-xs">
          <div className="flex items-center justify-between gap-2 py-3">
            <span className="text-muted">Amount</span>
            <span className="text-sm font-semibold tabular-nums text-primary">
              {formatFriendlyAmount(item.amount_stroops)} {assetMeta.symbol}
            </span>
          </div>
          {item.recipient && (
            <div className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span className="text-muted">Recipient</span>
              <span className="break-all font-mono text-ink" translate="no">
                {item.recipient}
              </span>
            </div>
          )}
        </div>

        {item.risk_flags.length > 0 && (
          <div className="space-y-2 rounded-2xl border border-caution/30 bg-container p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-caution">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              Things to check
            </div>
            <ul className="space-y-1 text-ink">
              {item.risk_flags.map((flag) => {
                const info = friendlyRiskMeta(flag);
                return (
                  <li key={flag}>
                    <span className="font-semibold text-caution">{info.title}:</span>{" "}
                    <span className="text-muted">{info.description}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <TechDetails label="View technical details">
          <div className="min-w-0 space-y-2">
            <p className="break-words">
              <span className="text-ink">Request ID:</span>{" "}
              <code className="break-all font-mono">{item.approval_id}</code>
            </p>
            <p className="break-words">
              <span className="text-ink">Contract / Method:</span>{" "}
              <code className="break-all font-mono">
                {item.asset_or_contract} ({item.method})
              </code>
            </p>
            <pre className="max-h-36 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-3 font-mono text-[11px] text-ink">
              {JSON.stringify(item.args_json, null, 2)}
            </pre>
          </div>
        </TechDetails>

        {item.tx_hash && (
          <div
            data-testid="approval-settled-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-secondary-container p-4 text-xs text-on-secondary-container"
          >
            <span className="inline-flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Completed on Stellar Testnet
            </span>
            <a
              href={stellarLabTxUrl(item.tx_hash)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              View receipt <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
          >
            {actionError}
          </div>
        )}

        {isPending && (
          <div className="grid grid-cols-2 gap-3 border-t border-hairline pt-4">
            <button
              type="button"
              onClick={() => void handleReject()}
              disabled={busy || addressMismatch}
              className="h-11 rounded-full bg-danger-container px-4 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
            >
              Decline
            </button>
            <button
              type="button"
              data-testid="approve-detail-sign-btn"
              onClick={() => void handleApproveAndSign()}
              disabled={busy || addressMismatch}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? "Confirming…" : "Approve & send"}
            </button>
          </div>
        )}
      </article>
    </div>
  );
}
