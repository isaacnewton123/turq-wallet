"use client";

import { useEffect, useState } from "react";
import {
  ReviewCard,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { encodeTypedScVal, runRecordingSimulation, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";
import type { AnnounceNoticeOptions, ToastKind } from "@/lib/toast-queue";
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
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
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
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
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
        aria-label={targetFreezeState ? "Pause wallet activity" : "Unpause wallet"}
        className="max-h-[90dvh] w-full max-w-[440px] min-w-0 overflow-y-auto"
      >
        <ReviewCard
          eyebrow="Emergency Safety Switch"
          title={targetFreezeState ? "Pause wallet activity" : "Unpause wallet"}
          subtitle="Control outgoing transfers and AI assistant access."
          accountAddress={identity.c_address}
          onClose={closeFreezeModal}
          closeDisabled={busy}
          closeLabel="Close wallet pause dialog"
          footer={
            <ReviewTwoButtonFooter
              cancelLabel="Cancel"
              onCancel={closeFreezeModal}
              confirmLabel={
                busy
                  ? "Updating…"
                  : targetFreezeState
                    ? "Pause wallet now"
                    : "Unpause wallet"
              }
              onConfirm={() => void handleConfirm()}
              cancelDisabled={busy}
              confirmDisabled={busy}
              confirmDanger={targetFreezeState}
            />
          }
        >
          <ReviewWarningBox
            title={
              targetFreezeState
                ? "Immediate wallet freeze"
                : "Restore normal wallet activity"
            }
          >
            {targetFreezeState
              ? "Pausing immediately blocks AI assistants, cancels any pending approval requests, and stops outgoing transfers until you unpause."
              : "Resuming lets you send tokens and approve AI assistant requests normally again."}
          </ReviewWarningBox>

          <label
            htmlFor="sync-onchain-freeze"
            className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-hairline bg-well p-3.5 text-xs text-ink"
          >
            <input
              id="sync-onchain-freeze"
              type="checkbox"
              checked={syncOnChain}
              onChange={(e) => setSyncOnChain(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
            />
            <span>Also enforce this pause directly on the Stellar network (recommended).</span>
          </label>
        </ReviewCard>
      </div>
    </div>
  );
}
