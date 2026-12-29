"use client";

import { CheckCircle2, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { FullReviewScaffold } from "@/components/full-approval-screen";
import {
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
import { resolveExpirationLedger, signAndEnforceEnvelope } from "@turq/wallet-core";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  stellarLabTxUrl,
} from "@turq/wallet-core";
import type { ApprovalItemResponse } from "@turq/wallet-core";
import { useWallet } from "@/context/wallet-context";

export function ApproveDetailView() {
  const router = useRouter();
  const params = useParams<{ approvalId: string }>();
  const approvalId = params?.approvalId ?? "";
  const { status, identity, approvals, refreshWalletState, announceNotice } = useWallet();

  const [item, setItem] = useState<ApprovalItemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!approvalId || status !== "unlocked" || !identity) return;
    let active = true;
    void turqApi
      .getApprovalItem(approvalId, (m, p, b) => cryptoWorker.signAdminProof(m, p, b))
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
  }, [approvalId, approvals, identity, status]);

  if (status !== "unlocked" || !identity) {
    return (
      <FullReviewScaffold
        headerLabel="Approve AI Request"
        title="Unlock to review"
        subtitle="Unlock your wallet to review and approve this AI assistant request."
      >
        <ReviewInlineGateCard
          status={status}
          contextSubtitle="Unlock your wallet to review and approve this AI assistant request."
          noVaultSubtitle="Create or import a Turq wallet before reviewing AI requests."
          loadingText="Loading AI request…"
        />
      </FullReviewScaffold>
    );
  }

  const handleApproveAndSign = async () => {
    if (!item || busy) return;
    setBusy(true);

    try {
      const rpcUrl = getStellarRpcUrl();
      const expirationLedger = await resolveExpirationLedger(rpcUrl);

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
      <FullReviewScaffold
        headerLabel="Approve AI Request"
        title="Loading request…"
        accountAddress={identity.c_address}
        onBack={() => router.push("/agents")}
      >
        <div className="rounded-2xl border border-hairline bg-well p-6 text-center text-xs text-muted">
          Fetching AI assistant request details…
        </div>
      </FullReviewScaffold>
    );
  }

  if (loadError || !item) {
    return (
      <FullReviewScaffold
        headerLabel="Approve AI Request"
        title="Request unavailable"
        accountAddress={identity.c_address}
        onBack={() => router.push("/agents")}
        footer={
          <Link
            href="/agents"
            className="inline-flex h-11 w-full items-center justify-center rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Back to AI Assistants
          </Link>
        }
      >
        <ReviewErrorBox>{loadError ?? "Approval request not found."}</ReviewErrorBox>
      </FullReviewScaffold>
    );
  }

  const addressMismatch = item.c_address !== identity.c_address;
  const isPending = item.status === "PENDING_APPROVAL";
  const assetMeta = friendlyAssetMeta(item.asset_or_contract);

  return (
    <FullReviewScaffold
      headerLabel="Approve AI Request"
      title="Approve AI assistant action"
      subtitle="Check the summary and details below before signing with ML-DSA-65."
      accountAddress={identity.c_address}
      onBack={() => router.push("/agents")}
      backLabel="Back to AI Assistants"
      backDisabled={busy}
      statusBadge={
        <span
          data-testid="approval-detail-status"
          className={`inline-flex rounded-full border border-hairline bg-well px-3 py-1 text-xs font-semibold ${
            item.status === "APPROVED_SETTLED"
              ? "text-success"
              : item.status === "PENDING_APPROVAL" || item.status === "SUBMITTING"
                ? "text-caution"
                : "text-danger"
          }`}
        >
          {friendlyApprovalStatus(item.status)}
        </span>
      }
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
        ) : (
          <Link
            href="/agents"
            className="inline-flex h-11 w-full items-center justify-center rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Back to AI Assistants
          </Link>
        )
      }
    >
      {addressMismatch && (
        <ReviewErrorBox title="Wrong unlocked wallet">
          This request belongs to <code className="break-all font-mono">{item.c_address}</code>,
          while your current unlocked wallet is{" "}
          <code className="break-all font-mono">{identity.c_address}</code>.
        </ReviewErrorBox>
      )}

      <div className="rounded-2xl border border-hairline bg-well p-4 text-center">
        <p className="text-xs font-medium text-muted">Requested amount</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums text-primary">
          {formatFriendlyAmount(item.amount_stroops)} {assetMeta.symbol}
        </p>
      </div>

      <ReviewSummaryWell>
        <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
          {item.summary}
        </p>
        {item.recipient && (
          <ReviewRow label="Recipient" value={item.recipient} mono breakAll />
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
            <span className="font-mono text-ink">CAP-0087, ML-DSA-65 (3,309 B)</span>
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
    </FullReviewScaffold>
  );
}
