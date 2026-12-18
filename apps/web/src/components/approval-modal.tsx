"use client";

import { useEffect, useRef, useState } from "react";
import {
  ReviewCard,
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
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
        aria-label={isUser ? "Review transaction" : "Approve AI request"}
        className="max-h-[90dvh] w-full max-w-[440px] min-w-0 overflow-y-auto"
      >
        <ReviewCard
          eyebrow={isUser ? "Wallet Review" : "Approve AI Request"}
          title={isUser ? "Review transaction" : "Approve AI request"}
          subtitle={originLabel}
          accountAddress={identity.c_address}
          onClose={closeApprovalModal}
          closeDisabled={submitting}
          closeLabel="Close transaction review"
          footer={
            <ReviewTwoButtonFooter
              cancelLabel={isUser ? "Cancel" : "Decline"}
              onCancel={isUser ? closeApprovalModal : () => void handleRejectAgent()}
              confirmLabel={submitting ? "Signing…" : "Approve & Sign"}
              onConfirm={() => void handleApproveAndSign()}
              cancelDisabled={submitting}
              confirmDisabled={submitting || simLoading || (isUser && Boolean(simError))}
              confirmTestId="approval-confirm-btn"
            />
          }
        >
          <ReviewSummaryWell>
            <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
              {summaryText}
            </p>
            <ReviewRow label="Amount / Effect" value={amountLabel} />
            <ReviewRow
              label="Network fee"
              value="Free (Sponsored)"
              valueClassName="text-success"
            />
          </ReviewSummaryWell>

          {riskFlags.length > 0 && (
            <ReviewWarningBox title="Things to check">
              <ul className="space-y-1">
                {riskFlags.map((flag) => {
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

          {simLoading && (
            <p className="text-center text-xs text-muted">
              Checking transaction safety before signing…
            </p>
          )}

          {simError && (
            <ReviewErrorBox title="Simulation could not complete">{simError}</ReviewErrorBox>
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
        </ReviewCard>
      </div>
    </div>
  );
}
