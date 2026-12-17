"use client";

import { AlertTriangle, CheckCircle2, ExternalLink, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
  formatStroopsToUnits7,
  stellarLabTxUrl,
  truncateStrKey,
} from "@/lib/stroops";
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

function riskFlagLabel(flag: RiskFlag): string {
  switch (flag) {
    case "NEW_RECIPIENT":
      return "NEW RECIPIENT";
    case "UNVERIFIED_CONTRACT":
      return "UNVERIFIED CONTRACT";
    case "LARGE_AMOUNT":
      return "LARGE AMOUNT";
    case "HIGH_DAILY_UTILIZATION":
      return "HIGH 24H UTILIZATION";
    case "REGULATED_ASSET_FLAG":
      return "REGULATED ASSET FLAG";
  }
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
  completeUserApproval: (res: Parameters<ReturnType<typeof useWallet>["completeUserApproval"]>[0]) => Promise<void>;
  completeAgentApproval: (res: Parameters<ReturnType<typeof useWallet>["completeAgentApproval"]>[0]) => Promise<void>;
  announceNotice: (kind: "success" | "error" | "info", text: string) => void;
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
  const [submitError, setSubmitError] = useState<string | null>(null);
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

  const originLabel = isUser ? modalTarget.originLabel : "AI Agent Proposal";
  const summaryText = isUser ? modalTarget.summary : modalTarget.approval.summary;
  const contractLabel = isUser
    ? modalTarget.contractId
    : modalTarget.approval.asset_or_contract;
  const methodLabel = isUser ? modalTarget.method : modalTarget.approval.method;
  const deltaLabel = isUser
    ? modalTarget.balanceDeltaLabel
    : `${formatStroopsToUnits7(modalTarget.approval.amount_stroops)} units`;

  const handleApproveAndSign = async () => {
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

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
        announceNotice(
          "success",
          `Settled with ML-DSA-65 on Stellar Testnet (${receipt.tx_hash.slice(0, 10)}…)`,
        );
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
          `Approved & settled AI agent request ${res.approval.approval_id} (${res.approval.tx_hash?.slice(0, 10) ?? "confirmed"}…)`,
        );
        await completeAgentApproval(res.approval);
      }
    } catch (err) {
      setSubmitError(formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRejectAgent = async () => {
    if (modalTarget.mode === "user" || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

    try {
      const updated = await turqApi.rejectApproval(
        modalTarget.approval.approval_id,
        "Rejected by wallet owner in Turq Wallet modal",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice("info", `Rejected AI agent proposal ${updated.approval_id}`);
      await completeAgentApproval(updated);
    } catch (err) {
      setSubmitError(formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-modal-title"
        className="w-full max-w-xl rounded-xl border border-hairline bg-slate-panel p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-turq/30 bg-turq/10 text-turq">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="approval-modal-title" className="text-lg font-semibold text-ink">
                Approve & Sign with ML-DSA-65
              </h2>
              <p className="text-xs text-muted">
                Origin: <span className="font-medium text-ink">{originLabel}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeApprovalModal}
            disabled={submitting}
            aria-label="Close approval modal"
            className="rounded-md p-1.5 text-muted transition-colors hover:bg-elevated hover:text-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div className="rounded-lg border border-hairline bg-elevated/80 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>Authorizing Smart Account</span>
              <span className="font-mono text-ink" translate="no">
                {truncateStrKey(identity.c_address, 8, 8)}
              </span>
            </div>
            <p className="mt-2 text-sm font-medium text-ink">{summaryText}</p>
            <div className="mt-3 grid grid-cols-1 gap-2 border-t border-hairline pt-3 text-xs sm:grid-cols-2">
              <div>
                <span className="text-muted">Contract</span>
                <p className="mt-0.5 font-mono text-ink" translate="no">
                  {truncateStrKey(contractLabel, 8, 6)}
                </p>
              </div>
              <div>
                <span className="text-muted">Function</span>
                <p className="mt-0.5 font-mono text-turq">{methodLabel}</p>
              </div>
              <div>
                <span className="text-muted">Asset / Scope</span>
                <p className="mt-0.5 font-mono tabular-nums text-ink">{deltaLabel}</p>
              </div>
              <div>
                <span className="text-muted">User XLM Gas Fee</span>
                <p className="mt-0.5 font-mono tabular-nums text-turq">
                  0.0000000 XLM (Sponsored)
                </p>
              </div>
            </div>
          </div>

          {riskFlags.length > 0 && (
            <div className="rounded-lg border border-caution/40 bg-caution/10 p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-caution">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Risk Flags Detected</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {riskFlags.map((flag) => (
                  <span
                    key={flag}
                    className="rounded border border-caution/50 bg-obsidian/70 px-2 py-0.5 font-mono text-[11px] font-medium text-caution"
                  >
                    {riskFlagLabel(flag)}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-lg border border-hairline bg-obsidian/60 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">Post-Quantum Two-Pass Simulation</span>
              <span className="rounded bg-turq/15 px-2 py-0.5 font-mono text-[11px] text-turq">
                CAP-0087 · verify_sig_ml_dsa_65
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-muted sm:grid-cols-3">
              <div>
                <span>Signature Size</span>
                <p className="font-mono text-ink">3,309 bytes</p>
              </div>
              <div>
                <span>Context Domain</span>
                <p className="font-mono text-ink">turq:soroban-auth:v1</p>
              </div>
              <div>
                <span>Metered Resource Fee</span>
                <p className="font-mono tabular-nums text-ink">
                  {simLoading
                    ? "Simulating…"
                    : preview
                      ? `${formatStroopsToUnits7(preview.minResourceFeeStroops)} XLM`
                      : "Enforcing pass"}
                </p>
              </div>
            </div>
            {simError && (
              <p className="mt-2 text-danger" role="alert">
                Pre-sign Recording simulation failed: {simError}
              </p>
            )}
          </div>

          {!isUser && modalTarget.approval.tx_hash && (
            <div className="flex items-center justify-between rounded-lg border border-turq/30 bg-turq/10 px-3 py-2 text-xs text-turq">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Settled
              </span>
              <a
                href={stellarLabTxUrl(modalTarget.approval.tx_hash)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                Stellar Lab <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger"
            >
              {submitError}
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={closeApprovalModal}
            disabled={submitting}
            className="rounded-lg border border-hairline bg-elevated px-4 py-2 text-sm font-medium text-muted transition-colors hover:text-ink disabled:opacity-40"
          >
            Cancel
          </button>
          {!isUser && (
            <button
              type="button"
              onClick={() => void handleRejectAgent()}
              disabled={submitting}
              className="rounded-lg border border-danger/50 bg-danger/15 px-4 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger/25 disabled:opacity-40"
            >
              Reject
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleApproveAndSign()}
            disabled={submitting || simLoading || (isUser && Boolean(simError))}
            className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {submitting ? "Signing & Settling…" : "Sign & Submit (ML-DSA-65)"}
          </button>
        </div>
      </div>
    </div>
  );
}
