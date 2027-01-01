"use client";

import {
  formatActionableErrorDetail,
  isUndeployedAccountError,
} from "@turq/wallet-core/api-client";
import type { InspectedSorobanTransaction } from "@turq/wallet-core/stellar-xdr";
import { ArrowLeft, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import {
  type ApprovalModalTarget,
  type WalletActionsContextValue,
  getApprovalDefaults,
  useWalletActions,
  useWalletAuth,
  useWalletData,
  useWalletUi,
} from "../context/wallet-context";
import { hasOpenTopLayerDismissibleOverlay, moveFocusToDialog } from "../lib/dialog-focus";
import { useStickyFooterScrollPadding } from "../lib/use-scroll-padding";
import type { AnnounceNoticeOptions, PublicWalletIdentity, RiskFlag, ToastKind } from "../types";
import { ApprovalReviewShell, useApprovalSimulation } from "./approval-review-shell";
import { BrandLogo } from "./brand-logo";
import {
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "./review-card";
import {
  extractBundledActionsFromTransaction,
  summarizeContractAction,
  summarizeSorobanTransaction,
} from "./soroban-auth-review";
import { TechDetailsList, TechDetailsRow } from "./tech-details";
import { TestnetBadge } from "./testnet-badge";

interface FullReviewScaffoldProps {
  headerLabel: string;
  title: string;
  subtitle?: string;
  accountAddress?: string | null;
  statusBadge?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  compact?: boolean;
  footer?: ReactNode;
  testId?: string;
  autoFocusOnMount?: boolean;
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
  compact,
  footer,
  testId = "full-approval-screen",
  autoFocusOnMount = false,
  children,
}: FullReviewScaffoldProps) {
  const { services } = usePlatformServices();
  const { surface, isCompact } = useWalletAuth();
  const isPopup = surface === "popup";
  const effectiveCompact = compact ?? isCompact;
  const mainRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const onBackRef = useRef(onBack);
  const hasOnBack = Boolean(onBack);

  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    if (!autoFocusOnMount) return;
    const mainEl = mainRef.current;
    if (!mainEl) return;
    moveFocusToDialog(mainEl, headingRef.current);
  }, [autoFocusOnMount]);

  useEffect(() => {
    if (!hasOnBack || backDisabled) return;
    const doc =
      mainRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (hasOpenTopLayerDismissibleOverlay(doc)) return;
      event.preventDefault();
      event.stopPropagation();
      onBackRef.current?.();
    };

    doc.addEventListener("keydown", onKeyDown);
    return () => {
      doc.removeEventListener("keydown", onKeyDown);
    };
  }, [hasOnBack, backDisabled]);

  useStickyFooterScrollPadding({
    footerRef,
    enabled: !isPopup && Boolean(footer),
  });

  return (
    <div
      data-testid={testId}
      data-compact={effectiveCompact ? "true" : undefined}
      className={`@container/wallet flex w-full flex-col bg-surface text-ink ${
        isPopup ? "h-[600px] overflow-clip" : "min-h-[100dvh]"
      }`}
    >
      <header className="sticky top-0 z-30 shrink-0 border-b border-hairline bg-surface">
        <div
          className={`mx-auto flex w-full max-w-[640px] min-w-0 items-center justify-between gap-2 ${
            effectiveCompact ? "min-h-11 px-3 py-1.5" : "min-h-14 px-4 py-2"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2 @sm/wallet:gap-2.5">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                disabled={backDisabled}
                aria-label={backLabel}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-ink transition-colors hover:bg-container-high disabled:opacity-40"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <span className="truncate text-xs font-semibold text-ink">{headerLabel}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 @sm/wallet:gap-2">
            {!effectiveCompact && (
              <span className="hidden @sm/wallet:inline-flex">
                <TestnetBadge data-testid="approval-testnet-badge" className="py-1" />
              </span>
            )}
            {accountAddress && (
              <span
                translate="no"
                className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-well px-2.5 py-1 font-mono text-caption text-ink"
              >
                <span
                  className="turq-status-dot-accent h-1.5 w-1.5 rounded-full bg-primary"
                  aria-hidden="true"
                />
                {services.stroops.truncateStrKey(accountAddress, 4, 4)}
              </span>
            )}
          </div>
        </div>
      </header>

      <main
        ref={mainRef}
        id="main-workspace"
        tabIndex={-1}
        className={`@container/wallet mx-auto flex w-full max-w-[500px] flex-1 flex-col ${
          isPopup
            ? effectiveCompact
              ? "turq-scroll gap-2.5 overflow-y-auto px-3 pb-3 pt-2.5"
              : "turq-scroll gap-3.5 overflow-y-auto px-4 pb-5 pt-4"
            : effectiveCompact
              ? "gap-2.5 px-3 pb-4 pt-3"
              : "gap-4 px-4 pb-8 pt-6"
        }`}
      >
        <div className="flex flex-col items-center text-center">
          <BrandLogo size={effectiveCompact ? 24 : 32} showWordmark={false} />
          {statusBadge && (
            <div className={effectiveCompact ? "mt-1.5" : "mt-2 @sm/wallet:mt-2.5"}>
              {statusBadge}
            </div>
          )}
          <h1
            ref={headingRef}
            tabIndex={autoFocusOnMount ? -1 : undefined}
            className={
              effectiveCompact
                ? "mt-1.5 text-base font-semibold tracking-tight text-ink wrap-anywhere"
                : "mt-2.5 text-lg font-semibold tracking-tight text-ink wrap-anywhere @sm/wallet:mt-3 @sm/wallet:text-xl @md/wallet:text-2xl"
            }
          >
            {title}
          </h1>
          {subtitle && (
            <p
              className={
                effectiveCompact
                  ? "mt-0.5 max-w-[40ch] text-caption leading-snug text-muted wrap-anywhere"
                  : "mt-1 max-w-[40ch] text-xs leading-relaxed text-muted wrap-anywhere @sm/wallet:mt-1.5"
              }
            >
              {subtitle}
            </p>
          )}
        </div>

        <div
          className={
            effectiveCompact ? "min-w-0 space-y-2.5" : "min-w-0 space-y-3.5 @sm/wallet:space-y-4"
          }
        >
          {children}
        </div>
      </main>

      {footer && (
        <footer
          ref={footerRef}
          className={`turq-sticky-footer sticky bottom-0 z-30 shrink-0 border-t border-hairline ${
            effectiveCompact
              ? "px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2"
              : "px-4 pb-[calc(0.875rem+env(safe-area-inset-bottom))] pt-3.5"
          }`}
        >
          <div className="@container/wallet mx-auto w-full max-w-[500px]">{footer}</div>
        </footer>
      )}
    </div>
  );
}

export interface FullReviewGateScaffoldProps {
  status: "loading" | "no_vault" | "locked" | "unlocked";
  headerLabel: string;
  noVaultSubtitle: string;
  lockedSubtitle: string;
  lockedTitle?: string;
  loadingText?: string;
  compact?: boolean;
}

export function FullReviewGateScaffold({
  status,
  headerLabel,
  noVaultSubtitle,
  lockedSubtitle,
  lockedTitle = "Unlock your wallet",
  loadingText,
  compact,
}: FullReviewGateScaffoldProps) {
  const title =
    status === "no_vault"
      ? "Set up your wallet first"
      : status === "loading"
        ? "Loading request…"
        : lockedTitle;
  const subtitle =
    status === "no_vault" ? noVaultSubtitle : status === "loading" ? undefined : lockedSubtitle;

  return (
    <FullReviewScaffold
      headerLabel={headerLabel}
      title={title}
      subtitle={subtitle}
      compact={compact}
    >
      <ReviewInlineGateCard status={status} embedded loadingText={loadingText} compact={compact} />
    </FullReviewScaffold>
  );
}

interface RecordingSimulationState {
  assembledXdrB64: string;
  latestLedger: number;
  expirationLedger: number;
  minResourceFeeStroops: string;
  returnValue: unknown;
  inspectedTx: InspectedSorobanTransaction | null;
}

export function FullTxApprovalView() {
  const { identity, relayerGAddress } = useWalletAuth();
  const { modalTarget } = useWalletUi();
  const { closeApprovalModal, completeUserApproval, announceNotice } = useWalletActions();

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
    res: Parameters<WalletActionsContextValue["completeUserApproval"]>[0],
  ) => Promise<void>;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
}) {
  const { services } = usePlatformServices();
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  const simulationKey = `${identity.c_address}:${relayerGAddress ?? ""}:${target.contractId}:${target.method}:${target.summary}`;
  const simulation = useApprovalSimulation<RecordingSimulationState>(
    simulationKey,
    async () => {
      const { rpcUrl, relayerG } = getApprovalDefaults(
        relayerGAddress,
        services.runtime.getStellarRpcUrl(),
      );
      const stellarXdr = await services.loadStellarXdr();
      const res = await stellarXdr.runRecordingSimulation({
        rpcUrl,
        sourceGAddress: relayerG,
        contractId: target.contractId,
        method: target.method,
        args: target.args,
        networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
      });
      let inspectedTx: InspectedSorobanTransaction | null = null;
      if (typeof stellarXdr.inspectSorobanTransactionEnvelopeXdr === "function") {
        const inspected = stellarXdr.inspectSorobanTransactionEnvelopeXdr(res.assembledXdrB64, {
          walletCAddress: identity.c_address,
          networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
          expectedNetworkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
        });
        if (inspected.ok) {
          inspectedTx = inspected.data;
        }
      }
      return { ...res, inspectedTx };
    },
    services.formatActionableErrorDetail ?? formatActionableErrorDetail,
  );

  const simLoading = simulation.loading;
  const simError = simulation.error;
  const simErrorTechnicalDetail = simulation.errorTechnicalDetail;
  const simResult = simulation.data;
  const inspectedTx = simResult?.inspectedTx ?? null;
  const plainSummary = inspectedTx
    ? summarizeSorobanTransaction(inspectedTx, identity.c_address)
    : summarizeContractAction({
        contractId: target.contractId,
        method: target.method,
        walletCAddress: identity.c_address,
      });
  const bundledActions = inspectedTx
    ? extractBundledActionsFromTransaction(inspectedTx, identity.c_address)
    : [];

  const riskFlags: RiskFlag[] = target.riskFlags ?? [];

  const handleConfirm = async () => {
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);

    try {
      const stellarXdr = await services.loadStellarXdr();
      const rpcUrl = services.runtime.getStellarRpcUrl();
      const activeSim =
        simResult ??
        (await stellarXdr.runRecordingSimulation({
          rpcUrl,
          sourceGAddress: getApprovalDefaults(relayerGAddress, rpcUrl).relayerG,
          contractId: target.contractId,
          method: target.method,
          args: target.args,
          networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
        }));

      const signAndEnforce = () =>
        stellarXdr.signAndEnforceEnvelope({
          rpcUrl,
          assembledXdrB64: activeSim.assembledXdrB64,
          walletCAddress: identity.c_address,
          networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
          expirationLedger: activeSim.expirationLedger,
          signPayloadHex: (payloadHex) => services.cryptoWorker.signSorobanAuth(payloadHex),
        });

      let enforced;
      try {
        enforced = await signAndEnforce();
      } catch (firstErr) {
        if (isUndeployedAccountError(firstErr)) {
          await services.api.deployAccount(identity.public_key_hex);
          enforced = await signAndEnforce();
        } else {
          throw firstErr;
        }
      }

      const receipt = await services.api.sponsorTx(enforced.enforcingTxXdr);
      announceNotice("success", "Transaction completed on Stellar Testnet.", {
        action: {
          label: "View receipt",
          href: services.stroops.stellarLabTxUrl(receipt.tx_hash),
          external: true,
        },
      });
      await completeUserApproval(receipt);
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <ApprovalReviewShell
      headerLabel="Transaction Review"
      title="Confirm transaction"
      subtitle={target.originLabel}
      accountAddress={identity.c_address}
      onBack={closeApprovalModal}
      backLabel="Cancel transaction review"
      backDisabled={submitting}
      testId="full-approval-screen"
      autoFocusOnMount
      actions={{
        cancelLabel: "Cancel",
        onCancel: closeApprovalModal,
        confirmLabel: submitting ? "Signing…" : "Approve & Sign",
        onConfirm: () => void handleConfirm(),
        cancelDisabled: submitting,
        confirmDisabled: submitting || simLoading || Boolean(simError),
        confirmDanger: Boolean(inspectedTx?.risks.isHighRisk),
        confirmTestId: "approval-confirm-btn",
      }}
      statusMessage={{
        className: "text-center text-xs text-muted",
        text: simLoading ? "Checking transaction details on Stellar Testnet…" : null,
      }}
      errorBox={{
        title: "Transaction check failed",
        message: simError || null,
        technicalDetail: simErrorTechnicalDetail,
        onRetry: simulation.retry,
        retryLabel: "Retry check",
        retryDisabled: simLoading || submitting,
        retryTestId: "approval-retry-check-btn",
      }}
      review={{
        hero: {
          label: "Estimated balance impact",
          value: target.balanceDeltaLabel,
        },
        summaryHeader: (
          <p className="py-2.5 text-xs font-medium text-ink wrap-anywhere @sm/wallet:py-3 @sm/wallet:text-sm">
            {target.summary}
          </p>
        ),
        actionLabel: plainSummary.actionLabel,
        actionTestId: "full-approval-action",
        verifiedRecipient: plainSummary.recipientAddress,
        verifiedRecipientTestId: "full-approval-recipient",
        additionalActionsCount: plainSummary.additionalActionsCount,
        additionalActionsTestId: "full-approval-additional-actions",
        bundledActions,
        network: inspectedTx
          ? {
              name: inspectedTx.networkName,
              matchesExpected: inspectedTx.networkMatchesExpected,
              testId: "full-approval-network",
            }
          : {
              name: "Stellar Testnet",
              matchesExpected: true,
              testId: "full-approval-network",
            },
        networkFeeLabel: "Free (Sponsored)",
        riskWarnings: inspectedTx?.risks.warnings ?? [],
        riskBannersContainerTestId: "full-approval-risk-banners",
        riskBannersItemTestIdPrefix: "full-approval-risk",
        riskFlags,
      }}
      techDetails={{
        label: "View technical details",
        testId: "full-approval-tech-details",
        content: (
          <TechDetailsList layout="grid">
            <TechDetailsRow label="Contract" value={target.contractId} code breakAll />
            <TechDetailsRow
              label="Method"
              value={target.method}
              code
              breakAll
              valueClassName="text-primary"
            />
            <TechDetailsRow label="Verification" value="CAP-0087, ML-DSA-65 (3,309 B)" code />
            <TechDetailsRow
              label="Sponsored resource fee"
              value={
                simResult
                  ? `${services.stroops.formatStroopsToUnits7(simResult.minResourceFeeStroops)} XLM`
                  : "Metered on confirmation"
              }
              mono
              translateNo={Boolean(simResult)}
              valueClassName="tabular-nums text-ink"
            />
          </TechDetailsList>
        ),
      }}
    />
  );
}

export function FullPauseApprovalView() {
  const { identity, relayerGAddress } = useWalletAuth();
  const { accountInfo } = useWalletData();
  const { freezeModalOpen } = useWalletUi();
  const { closeFreezeModal, refreshWalletState, announceNotice } = useWalletActions();

  if (!freezeModalOpen || !identity) return null;

  return (
    <FullPauseApprovalInner
      key={String(accountInfo?.is_frozen ?? false)}
      identity={identity}
      isFrozen={accountInfo?.is_frozen ?? false}
      isDeployed={accountInfo?.deployed ?? false}
      relayerGAddress={relayerGAddress}
      closeFreezeModal={closeFreezeModal}
      refreshWalletState={refreshWalletState}
      announceNotice={announceNotice}
    />
  );
}

interface PauseSubmitErrorState {
  summary: string;
  technicalDetail: string | null;
}

interface OnChainFreezeResult {
  txHash?: string;
  fellBackToServerOnly: boolean;
}

function FullPauseApprovalInner({
  identity,
  isFrozen,
  isDeployed,
  relayerGAddress,
  closeFreezeModal,
  refreshWalletState,
  announceNotice,
}: {
  identity: PublicWalletIdentity;
  isFrozen: boolean;
  isDeployed: boolean;
  relayerGAddress: string | null;
  closeFreezeModal: () => void;
  refreshWalletState: () => Promise<void>;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
}) {
  const { services } = usePlatformServices();
  const targetFreezeState = !isFrozen;
  const [syncOnChain, setSyncOnChain] = useState(isDeployed);
  const [busy, setBusy] = useState(false);
  const [pendingTxHash, setPendingTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<PauseSubmitErrorState | null>(null);
  const submitLockRef = useRef(false);
  const effectiveSyncOnChain = isDeployed && syncOnChain;

  const submitOnChainFreeze = async (frozen: boolean): Promise<OnChainFreezeResult> => {
    try {
      const stellarXdr = await services.loadStellarXdr();
      const rpcUrl = services.runtime.getStellarRpcUrl();
      const { relayerG } = getApprovalDefaults(relayerGAddress, rpcUrl);
      const recording = await stellarXdr.runRecordingSimulation({
        rpcUrl,
        sourceGAddress: relayerG,
        contractId: identity.c_address,
        method: "set_frozen",
        args: [stellarXdr.encodeTypedScVal("bool", frozen)],
        networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
      });
      const enforced = await stellarXdr.signAndEnforceEnvelope({
        rpcUrl,
        assembledXdrB64: recording.assembledXdrB64,
        walletCAddress: identity.c_address,
        networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
        expirationLedger: recording.expirationLedger,
        signPayloadHex: (payloadHex) => services.cryptoWorker.signSorobanAuth(payloadHex),
      });
      const receipt = await services.api.sponsorTx(enforced.enforcingTxXdr);
      return { txHash: receipt.tx_hash, fellBackToServerOnly: false };
    } catch (err) {
      if (isUndeployedAccountError(err)) {
        setSyncOnChain(false);
        try {
          await refreshWalletState();
        } catch {
          // Proceed with server-only fallback even if state refresh fails.
        }
        return { fellBackToServerOnly: true };
      }
      throw err;
    }
  };

  const handleConfirm = async () => {
    if (submitLockRef.current || busy) return;
    submitLockRef.current = true;
    setBusy(true);
    setSubmitError(null);

    try {
      let txHash = pendingTxHash ?? undefined;
      let fellBackToServerOnly = false;

      if (effectiveSyncOnChain && !txHash) {
        const onChainResult = await submitOnChainFreeze(targetFreezeState);
        fellBackToServerOnly = onChainResult.fellBackToServerOnly;
        if (onChainResult.txHash) {
          txHash = onChainResult.txHash;
          setPendingTxHash(txHash);
        }
      }

      const res = await services.api.freezeWallet(
        identity.c_address,
        targetFreezeState,
        txHash,
        (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
      );
      setPendingTxHash(null);
      setSubmitError(null);
      await refreshWalletState();

      if (targetFreezeState) {
        announceNotice(
          "info",
          fellBackToServerOnly
            ? `Wallet paused on the server (account not deployed on-chain yet). Cancelled ${res.cancelled_approvals} pending AI request(s).`
            : `Wallet paused. Cancelled ${res.cancelled_approvals} pending AI request(s).`,
        );
      } else {
        announceNotice(
          "success",
          fellBackToServerOnly
            ? "Wallet activity resumed on the server (account not deployed on-chain yet)."
            : "Wallet activity resumed.",
        );
      }

      closeFreezeModal();
    } catch (err) {
      const detail = services.formatActionableErrorDetail
        ? services.formatActionableErrorDetail(err)
        : formatActionableErrorDetail(err);
      setSubmitError({
        summary: detail.summary || services.formatActionableError(err),
        technicalDetail: detail.technicalDetail ?? null,
      });
      try {
        await refreshWalletState();
      } catch {
        // Keep the inline error visible even if refreshing wallet state fails.
      }
    } finally {
      submitLockRef.current = false;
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
      backLabel={targetFreezeState ? "Cancel wallet pause" : "Cancel wallet unpause"}
      backDisabled={busy}
      testId="full-pause-screen"
      autoFocusOnMount
      footer={
        <ReviewTwoButtonFooter
          cancelLabel="Cancel"
          onCancel={closeFreezeModal}
          confirmLabel={
            busy ? "Updating…" : targetFreezeState ? "Pause wallet now" : "Unpause wallet"
          }
          onConfirm={() => void handleConfirm()}
          cancelDisabled={busy}
          confirmDisabled={busy}
          confirmDanger={targetFreezeState}
          confirmTestId="pause-confirm-btn"
        />
      }
    >
      <ReviewErrorBox
        title={targetFreezeState ? "Could not pause wallet" : "Could not unpause wallet"}
        technicalDetail={submitError?.technicalDetail}
        testId="pause-error-box"
      >
        {submitError ? (
          <div className="space-y-2">
            <div>{submitError.summary}</div>
            {pendingTxHash ? (
              <p className="text-caption opacity-90">
                The Stellar network transaction already succeeded. Retrying will finish updating the
                server without sending a second transaction.
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => void handleConfirm()}
              disabled={busy}
              data-testid="pause-retry-btn"
              className="inline-flex items-center gap-1.5 rounded-full border border-danger/40 bg-card px-3 py-1 text-caption font-semibold text-ink transition-colors hover:bg-well disabled:opacity-45"
            >
              <RotateCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{pendingTxHash ? "Retry server update" : "Try again"}</span>
            </button>
          </div>
        ) : null}
      </ReviewErrorBox>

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

      {isDeployed ? (
        <label
          htmlFor="sync-onchain-freeze"
          className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-hairline bg-well p-3.5 text-xs text-ink @sm/wallet:p-4"
        >
          <input
            id="sync-onchain-freeze"
            type="checkbox"
            checked={syncOnChain}
            disabled={busy || Boolean(pendingTxHash)}
            onChange={(e) => setSyncOnChain(e.target.checked)}
            className="mt-0.5 h-4 w-4"
          />
          <span>
            {targetFreezeState
              ? "Also enforce this pause directly on the Stellar network (recommended)."
              : "Also unpause directly on the Stellar network (recommended)."}
          </span>
        </label>
      ) : (
        <p
          data-testid="pause-undeployed-note"
          className="rounded-2xl border border-hairline bg-well p-3.5 text-xs text-muted @sm/wallet:p-4"
        >
          This wallet is not deployed on-chain yet. Server-level pause protection applies
          immediately until your first on-chain deployment.
        </p>
      )}
    </FullReviewScaffold>
  );
}
