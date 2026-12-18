"use client";

import { ArrowLeft, CheckCircle2, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ReviewCard,
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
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
  const { status, identity, approvals, refreshWalletState, announceNotice } = useWallet();

  const [item, setItem] = useState<ApprovalItemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  if (status !== "unlocked" || !identity) {
    return (
      <ReviewInlineGateCard
        status={status}
        contextSubtitle="Unlock your wallet to review and approve this AI assistant request."
        noVaultSubtitle="Create or import a Turq wallet before reviewing AI requests."
        loadingText="Loading AI request…"
      />
    );
  }

  const handleApproveAndSign = async () => {
    if (!item || busy) return;
    setBusy(true);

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
        "Request approved and completed on Stellar Testnet.",
        res.approval.tx_hash
          ? {
              action: {
                label: "View receipt",
                href: stellarLabTxUrl(res.approval.tx_hash),
                external: true,
              },
            }
          : undefined,
      );
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!item || busy) return;
    setBusy(true);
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
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[460px] rounded-3xl border border-hairline bg-card p-6 text-center text-sm text-muted shadow-[var(--card-shadow)]">
        Loading request details…
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <ReviewCard eyebrow="Approve AI Request" title="Request unavailable" maxWidthClass="max-w-[460px]">
        <ReviewErrorBox>{loadError ?? "Approval request not found."}</ReviewErrorBox>
        <Link
          href="/agents"
          className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-full bg-well px-5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to AI Agents
        </Link>
      </ReviewCard>
    );
  }

  const addressMismatch = item.c_address !== identity.c_address;
  const isPending = item.status === "PENDING_APPROVAL";
  const assetMeta = friendlyAssetMeta(item.asset_or_contract);

  return (
    <div className="mx-auto w-full min-w-0 max-w-[460px] space-y-4">
      <div className="flex items-center justify-between px-1">
        <Link
          href="/agents"
          className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to AI Agents
        </Link>

        <span
          data-testid="approval-detail-status"
          className={`rounded-full border border-hairline bg-well px-3 py-1 text-xs font-semibold ${
            item.status === "APPROVED_SETTLED"
              ? "text-success"
              : item.status === "PENDING_APPROVAL"
                ? "text-caution"
                : "text-danger"
          }`}
        >
          {friendlyApprovalStatus(item.status)}
        </span>
      </div>

      <ReviewCard
        eyebrow="Approve AI Request"
        title="Approve AI assistant action"
        subtitle="Check the summary and details below before signing with ML-DSA-65."
        accountAddress={identity.c_address}
        maxWidthClass="max-w-[460px]"
        footer={
          isPending ? (
            <ReviewTwoButtonFooter
              cancelLabel="Decline"
              onCancel={() => void handleReject()}
              confirmLabel={busy ? "Signing…" : "Approve & Sign"}
              onConfirm={() => void handleApproveAndSign()}
              cancelDisabled={busy || addressMismatch}
              confirmDisabled={busy || addressMismatch}
              confirmTestId="approve-detail-sign-btn"
            />
          ) : undefined
        }
      >
        {addressMismatch && (
          <ReviewErrorBox title="Wrong unlocked wallet">
            This request belongs to <code className="break-all font-mono">{item.c_address}</code>,
            while your current unlocked wallet is{" "}
            <code className="break-all font-mono">{identity.c_address}</code>.
          </ReviewErrorBox>
        )}

        <ReviewSummaryWell>
          <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
            {item.summary}
          </p>
          <ReviewRow
            label="Amount"
            value={`${formatFriendlyAmount(item.amount_stroops)} ${assetMeta.symbol}`}
            valueClassName="text-primary tabular-nums"
          />
          {item.recipient && (
            <ReviewRow
              label="Recipient"
              value={item.recipient}
              mono
              breakAll
            />
          )}
          <ReviewRow
            label="Network fee"
            value="Free (Sponsored)"
            valueClassName="text-success"
          />
        </ReviewSummaryWell>

        {item.risk_flags.length > 0 && (
          <ReviewWarningBox title="Things to check">
            <ul className="space-y-1">
              {item.risk_flags.map((flag) => {
                const info = friendlyRiskMeta(flag);
                return (
                  <li key={flag}>
                    <span className="font-semibold text-caution">{info.title}:</span>{" "}
                    <span>{info.description}</span>
                  </li>
                );
              })}
            </ul>
          </ReviewWarningBox>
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
            <p>
              <span className="text-ink">Verification:</span>{" "}
              <span className="font-mono text-ink">CAP-0087 · ML-DSA-65 (3,309 B)</span>
            </p>
            <pre className="max-h-36 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-3 font-mono text-[11px] text-ink">
              {JSON.stringify(item.args_json, null, 2)}
            </pre>
          </div>
        </TechDetails>

        {item.tx_hash && (
          <div
            data-testid="approval-settled-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-success/30 bg-secondary-container p-4 text-xs text-on-secondary-container"
          >
            <span className="inline-flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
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
      </ReviewCard>
    </div>
  );
}
