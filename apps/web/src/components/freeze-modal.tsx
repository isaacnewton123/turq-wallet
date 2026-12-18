"use client";

import { AlertOctagon, ShieldOff, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { encodeTypedScVal, runRecordingSimulation, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";
import type { PublicWalletIdentity } from "@/lib/types";
import { getApprovalDefaults, useWallet } from "@/context/wallet-context";

export function FreezeModal() {
  const {
    identity,
    accountInfo,
    relayerGAddress,
    freezeModalOpen,
    closeFreezeModal,
    refreshWalletState,
    announceNotice,
  } = useWallet();

  if (!freezeModalOpen || !identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;

  return (
    <FreezeModalDialog
      key={String(isFrozen)}
      identity={identity}
      isFrozen={isFrozen}
      relayerGAddress={relayerGAddress}
      closeFreezeModal={closeFreezeModal}
      refreshWalletState={refreshWalletState}
      announceNotice={announceNotice}
    />
  );
}

interface FreezeModalDialogProps {
  identity: PublicWalletIdentity;
  isFrozen: boolean;
  relayerGAddress: string | null;
  closeFreezeModal: () => void;
  refreshWalletState: () => Promise<void>;
  announceNotice: (kind: "success" | "error" | "info", text: string) => void;
}

function FreezeModalDialog({
  identity,
  isFrozen,
  relayerGAddress,
  closeFreezeModal,
  refreshWalletState,
  announceNotice,
}: FreezeModalDialogProps) {
  const targetFreezeState = !isFrozen;
  const [syncOnChain, setSyncOnChain] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        closeFreezeModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, closeFreezeModal]);

  const submitOnChainFreeze = async (frozen: boolean): Promise<string> => {
    const rpcUrl = getStellarRpcUrl();
    const { relayerG } = getApprovalDefaults(relayerGAddress);
    const recording = await runRecordingSimulation({
      rpcUrl,
      sourceGAddress: relayerG,
      contractId: identity.c_address,
      method: "set_frozen",
      args: [encodeTypedScVal("bool", frozen)],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    const enforced = await signAndEnforceEnvelope({
      rpcUrl,
      assembledXdrB64: recording.assembledXdrB64,
      walletCAddress: identity.c_address,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      expirationLedger: recording.expirationLedger,
      signPayloadHex: (payloadHex) => cryptoWorker.signSorobanAuth(payloadHex),
    });
    const receipt = await turqApi.sponsorTx(enforced.enforcingTxXdr);
    return receipt.tx_hash;
  };

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);

    try {
      let txHash: string | undefined;

      if (targetFreezeState) {
        if (syncOnChain) {
          txHash = await submitOnChainFreeze(true);
        }
        const res = await turqApi.freezeWallet(
          identity.c_address,
          true,
          txHash,
          (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
        );
        await refreshWalletState();
        announceNotice(
          "info",
          `Wallet paused — cancelled ${res.cancelled_approvals} waiting AI request(s).`,
        );
      } else {
        await turqApi.freezeWallet(
          identity.c_address,
          false,
          undefined,
          (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
        );
        if (syncOnChain) {
          txHash = await submitOnChainFreeze(false);
        }
        await refreshWalletState();
        announceNotice("success", "Wallet activity resumed.");
      }

      closeFreezeModal();
    } catch (err) {
      setErrorMsg(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overscroll-contain"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="freeze-modal-title"
        className="w-full max-w-md rounded-xl border border-hairline bg-card p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-lg border border-hairline ${
                targetFreezeState
                  ? "bg-danger-container text-on-danger-container"
                  : "bg-secondary-container text-on-secondary-container"
              }`}
            >
              {targetFreezeState ? (
                <AlertOctagon className="h-5 w-5" aria-hidden="true" />
              ) : (
                <ShieldOff className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <div>
              <h2 id="freeze-modal-title" className="font-display text-lg font-semibold text-ink">
                {targetFreezeState ? "Pause wallet activity" : "Unpause wallet"}
              </h2>
              <p className="text-xs text-muted">Emergency safety switch</p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeFreezeModal}
            disabled={busy}
            aria-label="Close wallet pause dialog"
            className="rounded-lg p-1.5 text-muted transition-colors duration-100 hover:bg-container-high hover:text-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-muted">
          {targetFreezeState
            ? "Pausing immediately blocks AI assistants, cancels any pending approval requests, and stops outgoing transfers until you unpause."
            : "Resuming lets you send tokens and approve AI assistant requests normally again."}
        </p>

        <label
          htmlFor="sync-onchain-freeze"
          className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-hairline bg-well p-3 text-xs text-ink"
        >
          <input
            id="sync-onchain-freeze"
            type="checkbox"
            checked={syncOnChain}
            onChange={(e) => setSyncOnChain(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
          />
          <span>
            Also enforce this pause directly on the Stellar network (recommended).
          </span>
        </label>

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container"
          >
            {errorMsg}
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-hairline pt-4">
          <button
            type="button"
            onClick={closeFreezeModal}
            disabled={busy}
            className="rounded-lg border border-hairline bg-well px-4 py-2 text-sm font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition-opacity duration-100 hover:opacity-90 disabled:opacity-50 ${
              targetFreezeState
                ? "bg-danger-container text-on-danger-container"
                : "bg-primary text-on-primary"
            }`}
          >
            {busy
              ? "Updating…"
              : targetFreezeState
                ? "Pause wallet now"
                : "Unpause wallet"}
          </button>
        </div>
      </div>
    </div>
  );
}
