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
      <div className="rounded-2xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
        Loading request details…
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <div role="alert" className="rounded-2xl border border-danger/50 bg-danger/10 p-6 text-sm text-danger">
        {loadError ?? "Approval request not found."}
      </div>
    );
  }

  const addressMismatch = item.c_address !== identity.c_address;
  const isPending = item.status === "PENDING_APPROVAL";
  const assetMeta = friendlyAssetMeta(item.asset_or_contract);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink">Review AI Request</h1>
          <p className="text-sm text-muted">
            Check the details below before approving from your wallet.
          </p>
        </div>
        <Link
          href="/agents"
          className="rounded-xl border border-hairline bg-elevated px-3.5 py-2 text-xs font-medium text-ink hover:border-turq/60"
        >
          Back to AI Agents
        </Link>
      </div>

      {addressMismatch && (
        <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-4 text-xs text-danger">
          This request belongs to wallet <code className="font-mono">{item.c_address}</code>, while your current unlocked wallet is <code className="font-mono">{identity.c_address}</code>.
        </div>
      )}

      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            data-testid="approval-detail-status"
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              item.status === "APPROVED_SETTLED"
                ? "border-turq/40 bg-turq/10 text-turq"
                : item.status === "PENDING_APPROVAL"
                  ? "border-caution/40 bg-caution/10 text-caution"
                  : "border-danger/40 bg-danger/10 text-danger"
            }`}
          >
            {friendlyApprovalStatus(item.status)}
          </span>
          <span className="text-xs text-muted">Network fee: Free</span>
        </div>

        <p className="text-base font-semibold text-ink">{item.summary}</p>

        <div className="rounded-xl border border-hairline bg-obsidian/70 p-4 text-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Amount</span>
            <span className="font-mono text-sm font-bold tabular-nums text-turq">
              {formatFriendlyAmount(item.amount_stroops)} {assetMeta.symbol}
            </span>
          </div>
          {item.recipient && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5">
              <span className="text-muted">Recipient</span>
              <span className="break-all font-mono text-ink" translate="no">
                {item.recipient}
              </span>
            </div>
          )}
        </div>

        {item.risk_flags.length > 0 && (
          <div className="rounded-xl border border-caution/40 bg-caution/10 p-4 text-xs space-y-2">
            <div className="flex items-center gap-2 font-semibold text-caution">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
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
          <div className="space-y-2">
            <p>
              <span className="text-ink">Request ID:</span>{" "}
              <code className="font-mono">{item.approval_id}</code>
            </p>
            <p>
              <span className="text-ink">Contract / Method:</span>{" "}
              <code className="font-mono">
                {item.asset_or_contract} ({item.method})
              </code>
            </p>
            <pre className="max-h-36 overflow-auto rounded-lg bg-obsidian p-2.5 font-mono text-[11px] text-ink">
              {JSON.stringify(item.args_json, null, 2)}
            </pre>
          </div>
        </TechDetails>

        {item.tx_hash && (
          <div
            data-testid="approval-settled-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-turq/40 bg-turq/10 p-4 text-xs text-turq"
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
          <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
            {actionError}
          </div>
        )}

        {isPending && (
          <div className="flex flex-wrap justify-end gap-3 border-t border-hairline pt-4">
            <button
              type="button"
              onClick={() => void handleReject()}
              disabled={busy || addressMismatch}
              className="rounded-xl border border-danger/50 bg-danger/10 px-4 py-2.5 text-xs font-semibold text-danger hover:bg-danger/20 disabled:opacity-40"
            >
              Decline
            </button>
            <button
              type="button"
              data-testid="approve-detail-sign-btn"
              onClick={() => void handleApproveAndSign()}
              disabled={busy || addressMismatch}
              className="inline-flex items-center gap-2 rounded-xl bg-turq px-5 py-2.5 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? "Confirming…" : "Approve & send"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
