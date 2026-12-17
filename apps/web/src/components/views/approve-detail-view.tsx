"use client";

import { AlertTriangle, CheckCircle2, ExternalLink, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { createRpcServer, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatStroopsToUnits7,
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
      announceNotice(
        "success",
        `Approved & settled ${item.approval_id} on Stellar Testnet (${res.approval.tx_hash?.slice(0, 10) ?? ""}…)`,
      );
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
        "Rejected by owner at approval link",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      setItem((prev) => (prev ? { ...prev, ...updated } : null));
      await refreshWalletState();
      announceNotice("info", `Rejected approval ${item.approval_id}.`);
    } catch (err) {
      setActionError(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
        Loading approval request {approvalId}…
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-6 text-sm text-danger">
        {loadError ?? "Approval request not found."}
      </div>
    );
  }

  const addressMismatch = item.c_address !== identity.c_address;
  const isPending = item.status === "PENDING_APPROVAL";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-xs text-turq">{item.approval_id}</p>
          <h1 className="text-xl font-bold text-ink">Human-in-the-Loop ML-DSA Approval</h1>
        </div>
        <Link
          href="/agents"
          className="rounded-lg border border-hairline bg-elevated px-3.5 py-2 text-xs font-medium text-ink hover:border-turq/60"
        >
          Back to AI Agents
        </Link>
      </div>

      {addressMismatch && (
        <div role="alert" className="rounded-xl border border-danger/50 bg-danger/10 p-4 text-xs text-danger">
          Account mismatch: this proposal targets{" "}
          <code className="font-mono">{item.c_address}</code>, while your unlocked vault is{" "}
          <code className="font-mono">{identity.c_address}</code>.
        </div>
      )}

      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            data-testid="approval-detail-status"
            className={`rounded-full border px-3 py-1 font-mono text-xs font-semibold ${
              item.status === "APPROVED_SETTLED"
                ? "border-turq/40 bg-turq/10 text-turq"
                : item.status === "PENDING_APPROVAL"
                  ? "border-caution/40 bg-caution/10 text-caution"
                  : "border-danger/40 bg-danger/10 text-danger"
            }`}
          >
            {item.status}
          </span>
          <span className="font-mono text-xs text-muted">Token: {item.token_id}</span>
        </div>

        <p className="text-base font-medium text-ink">{item.summary}</p>

        <div className="grid grid-cols-1 gap-3 rounded-xl border border-hairline bg-obsidian/70 p-4 text-xs sm:grid-cols-2">
          <div>
            <span className="text-muted">Target Contract / Asset SAC</span>
            <p className="mt-0.5 break-all font-mono text-ink" translate="no">
              {item.asset_or_contract}
            </p>
          </div>
          <div>
            <span className="text-muted">Method & Amount</span>
            <p className="mt-0.5 font-mono tabular-nums text-turq">
              {item.method} · {formatStroopsToUnits7(item.amount_stroops)}
            </p>
          </div>
          {item.recipient && (
            <div className="sm:col-span-2">
              <span className="text-muted">Recipient</span>
              <p className="mt-0.5 break-all font-mono text-ink" translate="no">
                {item.recipient}
              </p>
            </div>
          )}
        </div>

        {item.risk_flags.length > 0 && (
          <div className="rounded-xl border border-caution/40 bg-caution/10 p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-caution">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              Risk Flags
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {item.risk_flags.map((flag) => (
                <span
                  key={flag}
                  className="rounded border border-caution/50 bg-obsidian px-2 py-0.5 font-mono text-[11px] text-caution"
                >
                  {flag}
                </span>
              ))}
            </div>
          </div>
        )}

        <div>
          <span className="block text-xs font-medium text-muted">Proposed Arguments JSON</span>
          <pre className="mt-1.5 max-h-40 overflow-auto rounded-xl border border-hairline bg-obsidian p-3 font-mono text-[11px] text-ink">
            {JSON.stringify(item.args_json, null, 2)}
          </pre>
        </div>

        {item.tx_hash && (
          <div
            data-testid="approval-settled-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-turq/40 bg-turq/10 p-4 text-xs text-turq"
          >
            <span className="inline-flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Settled On-Chain: {item.tx_hash}
            </span>
            <a
              href={stellarLabTxUrl(item.tx_hash)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              Stellar Lab <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        )}

        {actionError && (
          <div role="alert" className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
            {actionError}
          </div>
        )}

        {isPending && (
          <div className="flex flex-wrap justify-end gap-3 border-t border-hairline pt-4">
            <button
              type="button"
              onClick={() => void handleReject()}
              disabled={busy || addressMismatch}
              className="rounded-lg border border-danger/50 bg-danger/10 px-4 py-2 text-xs font-semibold text-danger hover:bg-danger/20 disabled:opacity-40"
            >
              Reject Request
            </button>
            <button
              type="button"
              data-testid="approve-detail-sign-btn"
              onClick={() => void handleApproveAndSign()}
              disabled={busy || addressMismatch}
              className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? "Signing ML-DSA-65…" : "Approve & Sign with ML-DSA-65"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
