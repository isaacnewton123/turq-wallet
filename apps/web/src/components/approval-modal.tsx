"use client";

import { AlertTriangle, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import {
  createRpcServer,
  runRecordingSimulation,
  signAndEnforceEnvelope,
} from "@/lib/stellar-xdr";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatFriendlyAmount,
  formatStroopsToUnits7,
  friendlyAssetMeta,
  friendlyRiskMeta,
  stellarLabTxUrl,
  truncateStrKey,
} from "@/lib/stroops";
import type { AnnounceNoticeOptions, ToastKind } from "@/lib/toast-queue";
import type { PublicWalletIdentity, RiskFlag } from "@/lib/types";
import {
  type ApprovalModalTarget,
  getApprovalDefaults,
  useWallet,
} from "@/context/wallet-context";

interface RecordingPreview {
  assembledXdrB64: string;
  latestLedger: number;
  expirationLedger: number;
  minResourceFeeStroops: string;
  returnValue: unknown;
}

export function ApprovalModal() {
  const {
    identity,
    relayerGAddress,
    modalTarget,
    closeApprovalModal,
    completeUserApproval,
    completeAgentApproval,
    announceNotice,
  } = useWallet();

  if (!modalTarget || !identity) return null;

  const modalKey =
    modalTarget.mode === "user"
      ? `user:${modalTarget.contractId}:${modalTarget.method}:${modalTarget.summary}`
      : `agent:${modalTarget.approval.approval_id}:${modalTarget.approval.updated_at}`;

  return (
    <ApprovalModalDialog
      key={modalKey}
      identity={identity}
      relayerGAddress={relayerGAddress}
      modalTarget={modalTarget}
      closeApprovalModal={closeApprovalModal}
      completeUserApproval={completeUserApproval}
      completeAgentApproval={completeAgentApproval}
      announceNotice={announceNotice}
    />
  );
}

interface ApprovalModalDialogProps {
  identity: PublicWalletIdentity;
  relayerGAddress: string | null;
  modalTarget: ApprovalModalTarget;
  closeApprovalModal: () => void;
  completeUserApproval: (
    res: Parameters<ReturnType<typeof useWallet>["completeUserApproval"]>[0],
  ) => Promise<void>;
  completeAgentApproval: (
    res: Parameters<ReturnType<typeof useWallet>["completeAgentApproval"]>[0],
  ) => Promise<void>;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
}

function ApprovalModalDialog({
  identity,
  relayerGAddress,
  modalTarget,
  closeApprovalModal,
  completeUserApproval,
  completeAgentApproval,
  announceNotice,
}: ApprovalModalDialogProps) {
  const isUser = modalTarget.mode === "user";
  const [simLoading, setSimLoading] = useState<boolean>(isUser);
  const [simError, setSimError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RecordingPreview | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (modalTarget.mode !== "user") {
      return;
    }

    let active = true;
    const { rpcUrl, relayerG } = getApprovalDefaults(relayerGAddress);

    void runRecordingSimulation({
      rpcUrl,
      sourceGAddress: relayerG,
      contractId: modalTarget.contractId,
      method: modalTarget.method,
      args: modalTarget.args,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setSimError(formatActionableError(err));
      })
      .finally(() => {
        if (active) setSimLoading(false);
      });

    return () => {
      active = false;
    };
  }, [modalTarget, relayerGAddress]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        closeApprovalModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeApprovalModal, submitting]);

  const riskFlags: RiskFlag[] = isUser
    ? (modalTarget.riskFlags ?? [])
    : modalTarget.approval.risk_flags;

  const originLabel = isUser ? modalTarget.originLabel : "AI Assistant Request";
  const summaryText = isUser ? modalTarget.summary : modalTarget.approval.summary;
  const contractLabel = isUser
    ? modalTarget.contractId
    : modalTarget.approval.asset_or_contract;
  const methodLabel = isUser ? modalTarget.method : modalTarget.approval.method;
  const amountLabel = isUser
    ? modalTarget.balanceDeltaLabel
    : `${formatFriendlyAmount(modalTarget.approval.amount_stroops)} ${friendlyAssetMeta(modalTarget.approval.asset_or_contract).symbol}`;

  const handleApproveAndSign = async () => {
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);

    try {
      const rpcUrl = getStellarRpcUrl();
      if (modalTarget.mode === "user") {
        const activePreview =
          preview ??
          (await runRecordingSimulation({
            rpcUrl,
            sourceGAddress: getApprovalDefaults(relayerGAddress).relayerG,
            contractId: modalTarget.contractId,
            method: modalTarget.method,
            args: modalTarget.args,
            networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          }));

        const enforced = await signAndEnforceEnvelope({
          rpcUrl,
          assembledXdrB64: activePreview.assembledXdrB64,
          walletCAddress: identity.c_address,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          expirationLedger: activePreview.expirationLedger,
          signPayloadHex: (payloadHex) => cryptoWorker.signSorobanAuth(payloadHex),
        });

        const receipt = await turqApi.sponsorTx(enforced.enforcingTxXdr);
        announceNotice("success", "Transaction completed on Stellar Testnet.", {
          action: {
            label: "View receipt",
            href: stellarLabTxUrl(receipt.tx_hash),
            external: true,
          },
        });
        await completeUserApproval(receipt);
      } else {
        let expirationLedger = 60_000;
        try {
          const latest = await createRpcServer(rpcUrl).getLatestLedger();
          expirationLedger = latest.sequence + 60;
        } catch {
          // Keep conservative fallback ledger height if direct RPC ping fails
        }

        const enforced = await signAndEnforceEnvelope({
          rpcUrl,
          assembledXdrB64: modalTarget.approval.unsigned_xdr,
          walletCAddress: identity.c_address,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          expirationLedger,
          signPayloadHex: (payloadHex) => cryptoWorker.signSorobanAuth(payloadHex),
        });

        const res = await turqApi.submitApproval(
          modalTarget.approval.approval_id,
          enforced.enforcingTxXdr,
        );
        announceNotice(
          "success",
          "AI assistant request approved and settled.",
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
        await completeAgentApproval(res.approval);
      }
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRejectAgent = async () => {
    if (modalTarget.mode === "user" || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);

    try {
      const updated = await turqApi.rejectApproval(
        modalTarget.approval.approval_id,
        "Declined by wallet owner",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice("info", "Request declined.");
      await completeAgentApproval(updated);
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs overscroll-contain"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-modal-title"
        className="surface-sheet max-h-[90dvh] w-full max-w-[460px] min-w-0 overflow-y-auto p-6 sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="approval-modal-title" className="text-lg font-semibold text-ink">
                {isUser ? "Review transaction" : "Approve AI request"}
              </h2>
              <p className="truncate text-xs text-muted">{originLabel}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeApprovalModal}
            disabled={submitting}
            aria-label="Close transaction review"
            className="shrink-0 rounded-full p-2 text-muted transition-colors duration-150 hover:bg-well hover:text-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 min-w-0 space-y-4">
          <div className="min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-4 py-1">
            <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
              {summaryText}
            </p>
            <div className="flex items-center justify-between gap-3 py-3 text-xs">
              <span className="shrink-0 text-muted">Amount / Effect</span>
              <span className="min-w-0 text-right font-semibold tabular-nums text-ink break-words [overflow-wrap:anywhere]">
                {amountLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-3 text-xs">
              <span className="shrink-0 text-muted">Network fee</span>
              <span className="font-semibold text-success">Free (Sponsored)</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-3 text-xs">
              <span className="shrink-0 text-muted">Signing wallet</span>
              <span className="font-mono text-ink" translate="no">
                {truncateStrKey(identity.c_address, 6, 6)}
              </span>
            </div>
          </div>

          {riskFlags.length > 0 && (
            <div className="space-y-2 rounded-2xl border border-caution/30 bg-container p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-caution">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Things to check</span>
              </div>
              <ul className="space-y-1.5 text-xs text-ink">
                {riskFlags.map((flag) => {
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

          {simLoading && (
            <p className="text-xs text-muted">Checking transaction safety before signing…</p>
          )}

          {simError && (
            <div
              role="alert"
              className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
            >
              Simulation could not complete: {simError}
            </div>
          )}

          <TechDetails label="View technical details">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="min-w-0">
                <span className="text-muted">Contract</span>
                <p className="mt-0.5 break-all font-mono text-ink" translate="no">
                  {contractLabel}
                </p>
              </div>
              <div className="min-w-0">
                <span className="text-muted">Method</span>
                <p className="mt-0.5 break-all font-mono text-primary">{methodLabel}</p>
              </div>
              <div className="min-w-0">
                <span className="text-muted">Verification</span>
                <p className="mt-0.5 font-mono text-ink">CAP-0087 · ML-DSA-65 (3,309 B)</p>
              </div>
              <div className="min-w-0">
                <span className="text-muted">Sponsored resource fee</span>
                <p className="mt-0.5 font-mono tabular-nums text-ink">
                  {preview
                    ? `${formatStroopsToUnits7(preview.minResourceFeeStroops)} XLM`
                    : "Metered on confirmation"}
                </p>
              </div>
            </div>
          </TechDetails>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-hairline pt-4">
          <button
            type="button"
            onClick={closeApprovalModal}
            disabled={submitting}
            className="rounded-full bg-well px-4 py-2 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-40"
          >
            Cancel
          </button>
          {!isUser && (
            <button
              type="button"
              onClick={() => void handleRejectAgent()}
              disabled={submitting}
              className="rounded-full bg-danger-container px-4 py-2 text-sm font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
            >
              Decline
            </button>
          )}
          <button
            type="button"
            data-testid="approval-confirm-btn"
            onClick={() => void handleApproveAndSign()}
            disabled={submitting || simLoading || (isUser && Boolean(simError))}
            className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {submitting ? "Confirming…" : "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}
