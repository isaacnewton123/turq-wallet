"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import {
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
import { TechDetails } from "@/components/tech-details";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import {
  encodeTypedScVal,
  runRecordingSimulation,
  signAndEnforceEnvelope,
} from "@turq/wallet-core";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatStroopsToUnits7,
  friendlyRiskMeta,
  stellarLabTxUrl,
  truncateStrKey,
} from "@turq/wallet-core";
import type { AnnounceNoticeOptions, ToastKind } from "@turq/wallet-core";
import type { PublicWalletIdentity, RiskFlag } from "@turq/wallet-core";
import {
  type ApprovalModalTarget,
  getApprovalDefaults,
  useWallet,
} from "@/context/wallet-context";

interface FullReviewScaffoldProps {
  headerLabel: string;
  title: string;
  subtitle?: string;
  accountAddress?: string | null;
  statusBadge?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  showThemeToggle?: boolean;
  footer?: ReactNode;
  testId?: string;
  children: ReactNode;
}

export function FullReviewScaffold({
  headerLabel,
  title,
  subtitle,
  accountAddress,
  statusBadge,
  onBack,
  backLabel = "Back",
  backDisabled = false,
  showThemeToggle = true,
  footer,
  testId = "full-approval-screen",
  children,
}: FullReviewScaffoldProps) {
  return (
    <div
      data-testid={testId}
      className="flex min-h-[100dvh] w-full flex-col bg-surface text-ink"
    >
      <header className="sticky top-0 z-30 shrink-0 border-b border-hairline bg-surface">
        <div className="mx-auto flex h-14 w-full max-w-[640px] min-w-0 items-center justify-between gap-2 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                disabled={backDisabled}
                aria-label={backLabel}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-ink transition-colors hover:bg-container-high disabled:opacity-40"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : (
              <BrandLogo size={24} showWordmark={false} />
            )}
            <span className="truncate text-xs font-semibold text-ink">{headerLabel}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full bg-well px-2.5 py-1 text-[11px] font-medium text-muted sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              Testnet
            </span>
            {accountAddress && (
              <span
                translate="no"
                className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-well px-2.5 py-1 font-mono text-[11px] text-ink"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                {truncateStrKey(accountAddress, 4, 4)}
              </span>
            )}
            {showThemeToggle && <ThemeToggle />}
          </div>
        </div>
      </header>

      <main
        id="main-workspace"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-[500px] flex-1 flex-col gap-4 px-4 pb-8 pt-6"
      >
        <div className="flex flex-col items-center text-center">
          <BrandLogo size={32} showWordmark={false} />
          {statusBadge && <div className="mt-2.5">{statusBadge}</div>}
          <h1 className="mt-3 text-xl font-semibold tracking-tight text-ink break-words [overflow-wrap:anywhere] sm:text-2xl">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1.5 max-w-[40ch] text-xs leading-relaxed text-muted break-words [overflow-wrap:anywhere]">
              {subtitle}
            </p>
          )}
        </div>

        <div className="min-w-0 space-y-4">{children}</div>
      </main>

      {footer && (
        <footer className="sticky bottom-0 z-30 shrink-0 border-t border-hairline bg-card/95 px-4 pb-[calc(0.875rem+env(safe-area-inset-bottom))] pt-3.5 backdrop-blur">
          <div className="mx-auto w-full max-w-[500px]">{footer}</div>
        </footer>
      )}
    </div>
  );
}

interface RecordingSimulationState {
  assembledXdrB64: string;
  latestLedger: number;
  expirationLedger: number;
  minResourceFeeStroops: string;
  returnValue: unknown;
}

export function FullTxApprovalView() {
  const {
    identity,
    relayerGAddress,
    modalTarget,
    closeApprovalModal,
    completeUserApproval,
    announceNotice,
  } = useWallet();

  if (!modalTarget || modalTarget.mode !== "user" || !identity) return null;

  const screenKey = `user:${modalTarget.contractId}:${modalTarget.method}:${modalTarget.summary}`;
  return (
    <FullTxApprovalInner
      key={screenKey}
      identity={identity}
      relayerGAddress={relayerGAddress}
      target={modalTarget}
      closeApprovalModal={closeApprovalModal}
      completeUserApproval={completeUserApproval}
      announceNotice={announceNotice}
    />
  );
}

function FullTxApprovalInner({
  identity,
  relayerGAddress,
  target,
  closeApprovalModal,
  completeUserApproval,
  announceNotice,
}: {
  identity: PublicWalletIdentity;
  relayerGAddress: string | null;
  target: Extract<ApprovalModalTarget, { mode: "user" }>;
  closeApprovalModal: () => void;
  completeUserApproval: (
    res: Parameters<ReturnType<typeof useWallet>["completeUserApproval"]>[0],
  ) => Promise<void>;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
}) {
  const [simLoading, setSimLoading] = useState(true);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<RecordingSimulationState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  useEffect(() => {
    let active = true;
    const { rpcUrl, relayerG } = getApprovalDefaults(relayerGAddress);

    void runRecordingSimulation({
      rpcUrl,
      sourceGAddress: relayerG,
      contractId: target.contractId,
      method: target.method,
      args: target.args,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })
      .then((res) => {
        if (active) setSimResult(res);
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
  }, [target, relayerGAddress]);

  const riskFlags: RiskFlag[] = target.riskFlags ?? [];

  const handleConfirm = async () => {
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);

    try {
      const rpcUrl = getStellarRpcUrl();
      const activeSim =
        simResult ??
        (await runRecordingSimulation({
          rpcUrl,
          sourceGAddress: getApprovalDefaults(relayerGAddress).relayerG,
          contractId: target.contractId,
          method: target.method,
          args: target.args,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        }));

      const signAndEnforce = () =>
        signAndEnforceEnvelope({
          rpcUrl,
          assembledXdrB64: activeSim.assembledXdrB64,
          walletCAddress: identity.c_address,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          expirationLedger: activeSim.expirationLedger,
          signPayloadHex: (payloadHex) => cryptoWorker.signSorobanAuth(payloadHex),
        });

      let enforced;
      try {
        enforced = await signAndEnforce();
      } catch (firstErr) {
        const msg = formatActionableError(firstErr).toLowerCase();
        if (msg.includes("missing") || msg.includes("not found") || msg.includes("non-existing")) {
          await turqApi.deployAccount(identity.public_key_hex);
          enforced = await signAndEnforce();
        } else {
          throw firstErr;
        }
      }

      const receipt = await turqApi.sponsorTx(enforced.enforcingTxXdr);
      announceNotice("success", "Transaction completed on Stellar Testnet.", {
        action: {
          label: "View receipt",
          href: stellarLabTxUrl(receipt.tx_hash),
          external: true,
        },
      });
      await completeUserApproval(receipt);
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FullReviewScaffold
      headerLabel="Transaction Review"
      title="Confirm transaction"
      subtitle={target.originLabel}
      accountAddress={identity.c_address}
      onBack={closeApprovalModal}
      backLabel="Cancel transaction review"
      backDisabled={submitting}
      testId="full-approval-screen"
      footer={
        <ReviewTwoButtonFooter
          cancelLabel="Cancel"
          onCancel={closeApprovalModal}
          confirmLabel={submitting ? "Signing…" : "Approve & Sign"}
          onConfirm={() => void handleConfirm()}
          cancelDisabled={submitting}
          confirmDisabled={submitting || simLoading || Boolean(simError)}
          confirmTestId="approval-confirm-btn"
        />
      }
    >
      <div className="rounded-2xl border border-hairline bg-well p-4 text-center">
        <p className="text-xs font-medium text-muted">Estimated balance impact</p>
        <p className="mt-1 text-xl font-semibold tabular-nums text-ink">
          {target.balanceDeltaLabel}
        </p>
      </div>

      <ReviewSummaryWell>
        <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
          {target.summary}
        </p>
        <ReviewRow label="Action" value={target.method} mono />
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
          Checking transaction details on Stellar Testnet…
        </p>
      )}

      {simError && (
        <ReviewErrorBox title="Transaction check failed">{simError}</ReviewErrorBox>
      )}

      <TechDetails label="View technical details">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="min-w-0">
            <span className="text-muted">Contract</span>
            <p className="mt-0.5 break-all font-mono text-ink" translate="no">
              {target.contractId}
            </p>
          </div>
          <div className="min-w-0">
            <span className="text-muted">Method</span>
            <p className="mt-0.5 break-all font-mono text-primary">{target.method}</p>
          </div>
          <div className="min-w-0">
            <span className="text-muted">Verification</span>
            <p className="mt-0.5 font-mono text-ink">CAP-0087, ML-DSA-65 (3,309 B)</p>
          </div>
          <div className="min-w-0">
            <span className="text-muted">Sponsored resource fee</span>
            <p className="mt-0.5 font-mono tabular-nums text-ink">
              {simResult
                ? `${formatStroopsToUnits7(simResult.minResourceFeeStroops)} XLM`
                : "Metered on confirmation"}
            </p>
          </div>
        </div>
      </TechDetails>
    </FullReviewScaffold>
  );
}

export function FullPauseApprovalView() {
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

  return (
    <FullPauseApprovalInner
      key={String(accountInfo?.is_frozen ?? false)}
      identity={identity}
      isFrozen={accountInfo?.is_frozen ?? false}
      relayerGAddress={relayerGAddress}
      closeFreezeModal={closeFreezeModal}
      refreshWalletState={refreshWalletState}
      announceNotice={announceNotice}
    />
  );
}

function FullPauseApprovalInner({
  identity,
  isFrozen,
  relayerGAddress,
  closeFreezeModal,
  refreshWalletState,
  announceNotice,
}: {
  identity: PublicWalletIdentity;
  isFrozen: boolean;
  relayerGAddress: string | null;
  closeFreezeModal: () => void;
  refreshWalletState: () => Promise<void>;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
}) {
  const targetFreezeState = !isFrozen;
  const [syncOnChain, setSyncOnChain] = useState(true);
  const [busy, setBusy] = useState(false);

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
          `Wallet paused. Cancelled ${res.cancelled_approvals} pending AI request(s).`,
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
    <FullReviewScaffold
      headerLabel="Wallet Safety"
      title={targetFreezeState ? "Pause wallet activity" : "Unpause wallet"}
      subtitle="Control outgoing transfers and AI assistant access."
      accountAddress={identity.c_address}
      onBack={closeFreezeModal}
      backLabel="Cancel wallet pause"
      backDisabled={busy}
      testId="full-pause-screen"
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
          confirmTestId="pause-confirm-btn"
        />
      }
    >
      <ReviewWarningBox
        title={
          targetFreezeState
            ? "Outgoing activity stops immediately"
            : "Restore normal wallet activity"
        }
      >
        {targetFreezeState
          ? "Pausing blocks AI assistants, cancels pending approval requests, and stops outgoing transfers until you unpause."
          : "Resuming lets you send tokens and approve AI assistant requests normally again."}
      </ReviewWarningBox>

      <label
        htmlFor="sync-onchain-freeze"
        className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-hairline bg-well p-4 text-xs text-ink"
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
    </FullReviewScaffold>
  );
}
