"use client";

import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import type { InspectSorobanTxAuthResult } from "@turq/wallet-core/stellar-xdr";
import { CheckCircle2, ExternalLink, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveAnnouncer } from "../../context/live-announcer";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import type { ApprovalItemResponse, ApprovalStatus } from "../../types";
import {
  ApprovalReviewShell,
  isZeroValueContractCall,
  resolveAssistantRequesterLabel,
} from "../approval-review-shell";
import { fluidButtonClassName } from "../fluid-button";
import { FullReviewGateScaffold, FullReviewScaffold } from "../full-approval-screen";
import { InspectableAddress } from "../inspectable-address";
import { ReviewErrorBox } from "../review-card";
import { ScrollableRegion } from "../scrollable-region";
import {
  SorobanTxAuthReview,
  extractBundledActionsFromTxAuth,
  summarizeSorobanTxAuth,
} from "../soroban-auth-review";
import { StatusBanner } from "../status-banner";
import { StatusMessage } from "../status-message";
import { TechDetailsList, TechDetailsRow } from "../tech-details";

export interface ApprovalDetailHeaderCopy {
  title: string;
  subtitle: string;
}

export function getApprovalDetailHeaderCopy(status: ApprovalStatus): ApprovalDetailHeaderCopy {
  switch (status) {
    case "PENDING_APPROVAL":
      return {
        title: "Approve AI assistant action",
        subtitle: "Review this AI assistant request before you approve or decline it.",
      };
    case "SUBMITTING":
      return {
        title: "Submitting AI assistant action",
        subtitle: "This approved request is being submitted to Stellar Testnet.",
      };
    case "APPROVED_SETTLED":
      return {
        title: "Approved & Signed",
        subtitle: "This AI assistant action was approved and completed on Stellar Testnet.",
      };
    case "REJECTED":
      return {
        title: "Request declined",
        subtitle: "You declined this AI assistant request. Nothing was signed.",
      };
    case "EXPIRED":
      return {
        title: "Request expired",
        subtitle: "This AI assistant request expired before it was approved. Nothing was signed.",
      };
    case "FAILED_ONCHAIN":
      return {
        title: "Transaction failed",
        subtitle:
          "This AI assistant action failed on Stellar Testnet. Review the error below for details.",
      };
    case "CANCELLED_BY_FREEZE":
      return {
        title: "Request cancelled",
        subtitle: "This AI assistant request was cancelled because your wallet was paused.",
      };
  }
}

export function ApproveDetailView() {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const approvalId =
    navigation.params?.approvalId?.trim() || navigation.searchParams.get("id")?.trim() || "";
  const Link = navigation.Link;
  const { status, identity } = useWalletAuth();
  const { approvals } = useWalletData();
  const { refreshWalletState, announceNotice } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();

  const [item, setItem] = useState<ApprovalItemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inspectedAuthState, setInspectedAuthState] = useState<{
    xdr: string;
    wallet: string;
    result: InspectSorobanTxAuthResult;
  } | null>(null);
  const appliedDetailRef = useRef<{
    approvalId: string;
    cAddress: string;
    status: ApprovalItemResponse["status"];
    updatedAt: string;
  } | null>(null);
  const lastAnnouncedMismatchKeyRef = useRef<string | null>(null);

  const activeCAddress = identity?.c_address ?? null;
  const matchingApproval = approvalId
    ? approvals.find((entry) => entry.approval_id === approvalId)
    : undefined;
  const matchingStatus = matchingApproval?.status ?? null;
  const matchingUpdatedAt = matchingApproval?.updated_at ?? null;

  useEffect(() => {
    if (!approvalId) {
      return;
    }
    if (status !== "unlocked" || !activeCAddress) return;
    const applied = appliedDetailRef.current;
    if (
      applied &&
      applied.approvalId === approvalId &&
      applied.cAddress === activeCAddress &&
      matchingStatus !== null &&
      matchingUpdatedAt !== null &&
      applied.status === matchingStatus &&
      applied.updatedAt === matchingUpdatedAt
    ) {
      return;
    }
    const controller = new AbortController();
    void services.api
      .getApprovalItem(
        approvalId,
        (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          appliedDetailRef.current = {
            approvalId,
            cAddress: activeCAddress,
            status: res.status,
            updatedAt: res.updated_at,
          };
          setItem(res);
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        const message = services.formatActionableError(err);
        setLoadError(message);
        announceLive("assertive", message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [
    approvalId,
    activeCAddress,
    announceLive,
    matchingStatus,
    matchingUpdatedAt,
    services,
    status,
  ]);

  useEffect(() => {
    if (!item || !identity) return;
    let active = true;
    const xdrB64 = item.unsigned_xdr;
    const walletCAddress = identity.c_address;
    const networkPassphrase =
      item.network_passphrase || services.stroops.STELLAR_TESTNET_PASSPHRASE;
    void services
      .loadStellarXdr()
      .then((stellarXdr) => {
        if (!active) return;
        const result = stellarXdr.inspectSorobanTransactionAuthXdr(xdrB64, {
          walletCAddress,
          networkPassphrase,
          expectedNetworkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
        });
        setInspectedAuthState({ xdr: xdrB64, wallet: walletCAddress, result });
      })
      .catch((err) => {
        if (!active) return;
        setInspectedAuthState({
          xdr: xdrB64,
          wallet: walletCAddress,
          result: { ok: false, error: services.formatActionableError(err) },
        });
      });
    return () => {
      active = false;
    };
  }, [identity, item, services]);

  const isUnlocked = status === "unlocked" && Boolean(identity);
  const effectiveLoading = isUnlocked && Boolean(approvalId) && loading;
  const effectiveLoadError = approvalId ? loadError : "Missing approval request ID.";

  const mismatchKey =
    isUnlocked && identity && item && item.c_address !== identity.c_address
      ? `${item.approval_id}:${item.c_address}:${identity.c_address}`
      : null;

  useEffect(() => {
    if (!mismatchKey || !item || !identity) {
      lastAnnouncedMismatchKeyRef.current = null;
      return;
    }
    if (lastAnnouncedMismatchKeyRef.current === mismatchKey) return;
    lastAnnouncedMismatchKeyRef.current = mismatchKey;
    announceLive(
      "assertive",
      `Wrong unlocked wallet. This request belongs to ${item.c_address}, while your current unlocked wallet is ${identity.c_address}.`,
    );
  }, [announceLive, identity, item, mismatchKey]);

  let view: ReactNode;

  if (!isUnlocked || !identity) {
    view = (
      <FullReviewGateScaffold
        status={status}
        headerLabel="Approve AI Request"
        noVaultSubtitle="Create or import a Turq wallet before reviewing AI requests."
        lockedSubtitle="Unlock your wallet to review and approve this AI assistant request."
        loadingText="Loading AI request…"
      />
    );
  } else if (effectiveLoading) {
    view = (
      <FullReviewScaffold
        headerLabel="Approve AI Request"
        title="Loading request…"
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
      >
        <div
          aria-hidden="true"
          className="rounded-2xl border border-hairline bg-well p-5 text-center text-xs text-muted @sm/wallet:p-6"
        >
          Fetching AI assistant request details…
        </div>
      </FullReviewScaffold>
    );
  } else if (effectiveLoadError || !item) {
    view = (
      <FullReviewScaffold
        headerLabel="Approve AI Request"
        title="Request unavailable"
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
        footer={
          <Link
            href="/agents"
            className={fluidButtonClassName(
              "lg-to-xl",
              "w-full rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high",
            )}
          >
            Back to AI Assistants
          </Link>
        }
      >
        <ReviewErrorBox live={false}>
          {effectiveLoadError ?? "Approval request not found."}
        </ReviewErrorBox>
      </FullReviewScaffold>
    );
  } else {
    const handleApproveAndSign = async () => {
      if (busy) return;
      setBusy(true);

      try {
        const stellarXdr = await services.loadStellarXdr();
        const networkPassphrase =
          item.network_passphrase || services.stroops.STELLAR_TESTNET_PASSPHRASE;
        const inspection = stellarXdr.inspectSorobanTransactionAuthXdr(item.unsigned_xdr, {
          walletCAddress: identity.c_address,
          networkPassphrase,
          expectedNetworkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
        });
        if (!inspection.ok) {
          throw new Error(inspection.error);
        }
        const rpcUrl = services.runtime.getStellarRpcUrl();
        const expirationLedger = await stellarXdr.resolveExpirationLedger(rpcUrl);

        const enforced = await stellarXdr.signAndEnforceEnvelope({
          rpcUrl,
          assembledXdrB64: item.unsigned_xdr,
          walletCAddress: identity.c_address,
          networkPassphrase,
          expirationLedger,
          signPayloadHex: (payloadHex) => services.cryptoWorker.signSorobanAuth(payloadHex),
        });

        const res = await services.api.submitApproval(item.approval_id, enforced.enforcingTxXdr);
        appliedDetailRef.current = {
          approvalId: res.approval.approval_id,
          cAddress: identity.c_address,
          status: res.approval.status,
          updatedAt: res.approval.updated_at,
        };
        setItem((prev) => (prev ? { ...prev, ...res.approval } : null));
        await refreshWalletState();
        announceNotice(
          "success",
          "Request approved and completed on Stellar Testnet.",
          res.approval.tx_hash
            ? {
                action: {
                  label: "View receipt",
                  href: services.stroops.stellarLabTxUrl(res.approval.tx_hash),
                  external: true,
                },
              }
            : undefined,
        );
      } catch (err) {
        announceNotice("error", services.formatActionableError(err));
      } finally {
        setBusy(false);
      }
    };

    const handleReject = async () => {
      if (busy) return;
      setBusy(true);
      try {
        const updated = await services.api.rejectApproval(
          item.approval_id,
          "Declined by wallet owner",
          (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
        );
        appliedDetailRef.current = {
          approvalId: updated.approval_id,
          cAddress: identity.c_address,
          status: updated.status,
          updatedAt: updated.updated_at,
        };
        setItem((prev) => (prev ? { ...prev, ...updated } : null));
        await refreshWalletState();
        announceNotice("info", "Request declined.");
      } catch (err) {
        announceNotice("error", services.formatActionableError(err));
      } finally {
        setBusy(false);
      }
    };

    const addressMismatch = item.c_address !== identity.c_address;
    const isPending = item.status === "PENDING_APPROVAL";
    const headerCopy = getApprovalDetailHeaderCopy(item.status);
    const receiptLink = item.tx_hash ? (
      <a
        href={services.stroops.stellarLabTxUrl(item.tx_hash)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-semibold underline"
      >
        View receipt <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    ) : null;

    let settledBanner: ReactNode = null;
    if (item.status === "APPROVED_SETTLED") {
      settledBanner = (
        <StatusBanner
          tone="status"
          live={false}
          data-testid="approval-settled-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-success/30 bg-secondary-container p-3.5 text-xs text-on-secondary-container @sm/wallet:p-4"
        >
          <span className="inline-flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            Completed on Stellar Testnet
          </span>
          {receiptLink}
        </StatusBanner>
      );
    } else if (item.status === "REJECTED") {
      settledBanner = (
        <StatusBanner
          tone="status"
          live={false}
          data-testid="approval-settled-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution @sm/wallet:p-4"
        >
          <span className="inline-flex items-start gap-2.5 font-semibold">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Request declined. Nothing was signed.</span>
          </span>
          {receiptLink}
        </StatusBanner>
      );
    } else if (item.status === "EXPIRED") {
      settledBanner = (
        <ReviewErrorBox title="Request expired" live={false} testId="approval-settled-banner">
          <div className="space-y-1.5">
            <p>This approval request expired before it was signed.</p>
            {receiptLink}
          </div>
        </ReviewErrorBox>
      );
    } else if (item.status === "FAILED_ONCHAIN") {
      settledBanner = (
        <ReviewErrorBox
          title="Transaction failed on Stellar Testnet"
          live={false}
          testId="approval-settled-banner"
        >
          <div className="space-y-1.5">
            <p>
              {item.error_message?.trim() ||
                "The transaction could not be completed on Stellar Testnet."}
            </p>
            {receiptLink}
          </div>
        </ReviewErrorBox>
      );
    } else if (item.status === "CANCELLED_BY_FREEZE") {
      settledBanner = (
        <StatusBanner
          tone="status"
          live={false}
          data-testid="approval-settled-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution @sm/wallet:p-4"
        >
          <span className="inline-flex items-start gap-2.5 font-semibold">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Request cancelled because your wallet was paused. Nothing was signed.</span>
          </span>
          {receiptLink}
        </StatusBanner>
      );
    }
    const assetMeta = services.stroops.friendlyAssetMeta(item.asset_or_contract);
    const assistantLabel = resolveAssistantRequesterLabel(
      item.token_label,
      item.token_id,
      matchingApproval?.token_label,
    );
    const hideZeroAmountHero = isZeroValueContractCall(item.kind, item.amount_stroops);
    const inspectedTxAuth =
      inspectedAuthState &&
      inspectedAuthState.xdr === item.unsigned_xdr &&
      inspectedAuthState.wallet === identity.c_address
        ? inspectedAuthState.result
        : null;
    const inspectingAuth = inspectedTxAuth === null;
    const authDecodeFailed = Boolean(inspectedTxAuth && !inspectedTxAuth.ok);
    const authIsHighRisk = Boolean(inspectedTxAuth?.ok && inspectedTxAuth.data.risks.isHighRisk);
    const plainSummary = inspectedTxAuth?.ok
      ? summarizeSorobanTxAuth(inspectedTxAuth.data, identity.c_address)
      : null;
    const bundledActions = inspectedTxAuth?.ok
      ? extractBundledActionsFromTxAuth(inspectedTxAuth.data, identity.c_address)
      : [];

    view = (
      <ApprovalReviewShell
        headerLabel="Approve AI Request"
        title={headerCopy.title}
        subtitle={headerCopy.subtitle}
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
        backLabel="Back to AI Assistants"
        backDisabled={busy}
        statusBadge={
          <span
            data-testid="approval-detail-status"
            className={`inline-flex rounded-full border border-hairline bg-well px-2.5 py-0.5 text-caption font-semibold @sm/wallet:px-3 @sm/wallet:py-1 @sm/wallet:text-xs ${
              item.status === "APPROVED_SETTLED"
                ? "text-success"
                : item.status === "PENDING_APPROVAL" || item.status === "SUBMITTING"
                  ? "text-caution"
                  : "text-danger"
            }`}
          >
            {services.stroops.friendlyApprovalStatus(item.status)}
          </span>
        }
        actions={
          isPending
            ? {
                cancelLabel: "Decline",
                onCancel: () => void handleReject(),
                confirmLabel: busy ? "Signing…" : inspectingAuth ? "Inspecting…" : "Approve & Sign",
                onConfirm: () => void handleApproveAndSign(),
                cancelDisabled: busy || addressMismatch,
                confirmDisabled: busy || addressMismatch || inspectingAuth || authDecodeFailed,
                confirmDanger: authIsHighRisk,
                confirmTestId: "approve-detail-sign-btn",
              }
            : null
        }
        footer={
          !isPending ? (
            <Link
              href="/agents"
              className={fluidButtonClassName(
                "lg-to-xl",
                "w-full rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high",
              )}
            >
              Back to AI Assistants
            </Link>
          ) : undefined
        }
        beforeReview={
          addressMismatch || settledBanner ? (
            <>
              {addressMismatch && (
                <ReviewErrorBox title="Wrong unlocked wallet" live={false}>
                  <span>This request belongs to </span>
                  <InspectableAddress
                    value={item.c_address}
                    label="Requested wallet address"
                    align="start"
                    className="text-inherit"
                  />
                  <span>, while your current unlocked wallet is </span>
                  <InspectableAddress
                    value={identity.c_address}
                    label="Unlocked wallet address"
                    align="start"
                    className="text-inherit"
                  />
                  <span>.</span>
                </ReviewErrorBox>
              )}
              {settledBanner}
            </>
          ) : null
        }
        errorBox={{
          title: "Could not read transaction details",
          testId: "approval-auth-decode-error",
          message:
            inspectedTxAuth && !inspectedTxAuth.ok
              ? "We could not verify what this transaction does. Signing is disabled until the request can be read. Open Technical details below to inspect the parser error."
              : null,
        }}
        statusMessage={{
          testId: "approval-auth-loading",
          className:
            "rounded-2xl border border-hairline bg-well p-3.5 text-center text-xs text-muted",
          text: inspectingAuth ? "Checking transaction details…" : null,
        }}
        review={{
          hero: hideZeroAmountHero
            ? null
            : {
                label: "Requested amount",
                value: `${services.stroops.formatFriendlyAmount(item.amount_stroops)} ${assetMeta.symbol}`,
                valueClassName:
                  "mt-0.5 text-xl font-semibold tabular-nums text-primary @sm/wallet:mt-1 @sm/wallet:text-2xl",
              },
          origin: {
            label: "AI Assistant",
            value: assistantLabel,
            testId: "approval-detail-origin",
          },
          summaryHeader: (
            <p className="py-2.5 text-xs font-medium text-ink wrap-anywhere @sm/wallet:py-3 @sm/wallet:text-sm">
              {item.summary}
            </p>
          ),
          actionLabel: plainSummary?.actionLabel ?? null,
          actionLabelText: "Verified action",
          actionTestId: "approval-detail-verified-action",
          balanceImpactLabel: plainSummary?.balanceImpactLabel ?? null,
          balanceImpactTestId: "approval-detail-balance-impact",
          verifiedRecipient: plainSummary?.recipientAddress ?? null,
          verifiedRecipientTestId: "approval-detail-verified-recipient",
          unverifiedRecipient: item.recipient ?? null,
          unverifiedRecipientTestId: "approval-detail-unverified-recipient",
          additionalActionsCount: plainSummary?.additionalActionsCount ?? 0,
          additionalActionsTestId: "approval-detail-additional-actions",
          bundledActions,
          network: inspectedTxAuth?.ok
            ? {
                name: inspectedTxAuth.data.networkName,
                matchesExpected: inspectedTxAuth.data.networkMatchesExpected,
                testId: "approval-detail-network",
              }
            : null,
          networkFeeLabel: "Free (Sponsored)",
          riskWarnings: inspectedTxAuth?.ok ? inspectedTxAuth.data.risks.warnings : [],
          riskBannersContainerTestId: "approval-auth-risk-banners",
          riskBannersItemTestIdPrefix: "approval-auth-risk",
          riskFlags: item.risk_flags,
        }}
        techDetails={{
          label: "View technical details",
          testId: "approval-detail-tech-details",
          content: (
            <div className="min-w-0 space-y-3">
              {inspectedTxAuth?.ok && (
                <SorobanTxAuthReview
                  inspected={inspectedTxAuth.data}
                  walletCAddress={identity.c_address}
                  showRiskBanners={false}
                />
              )}
              <div className="min-w-0 space-y-2">
                <TechDetailsList layout="inline">
                  {inspectedTxAuth && !inspectedTxAuth.ok && (
                    <TechDetailsRow
                      label="Parser error"
                      value={inspectedTxAuth.error}
                      code
                      breakAll
                      testId="approval-auth-decode-error-detail"
                    />
                  )}
                  <TechDetailsRow label="Request ID" value={item.approval_id} code breakAll />
                  <TechDetailsRow
                    label="Contract / Method"
                    value={`${item.asset_or_contract} (${item.method})`}
                    code
                    breakAll
                  />
                  <TechDetailsRow label="Verification" value="CAP-0087, ML-DSA-65 (3,309 B)" code />
                </TechDetailsList>
                <ScrollableRegion
                  as="pre"
                  code
                  label="Approval arguments JSON"
                  className="max-h-36 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-ink @sm/wallet:p-3"
                >
                  {JSON.stringify(item.args_json, null, 2)}
                </ScrollableRegion>
              </div>
            </div>
          ),
        }}
        afterReview={null}
      />
    );
  }

  return (
    <>
      <StatusMessage className="sr-only">
        {effectiveLoading ? "Fetching AI assistant request details…" : null}
      </StatusMessage>
      {view}
    </>
  );
}
