"use client";

import type { SorobanAuthRiskWarning } from "@turq/wallet-core/stellar-xdr";
import {
  friendlyKnownContractLabel,
  friendlyRiskMeta,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import { CheckCircle2, ChevronDown, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveAnnouncer } from "../context/live-announcer";
import { useOptionalPlatformNavigation } from "../context/platform-adapter";
import type { ApprovalKind, RiskFlag } from "../types";
import { fluidButtonClassName } from "./fluid-button";
import { FullReviewScaffold } from "./full-approval-screen";
import { InspectableAddress } from "./inspectable-address";
import {
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "./review-card";
import { ScrollableRegion } from "./scrollable-region";
import {
  RiskBannerList,
  formatNetworkStatus,
  type ApprovalBundledActionItem,
} from "./soroban-auth-review";
import { StatusMessage } from "./status-message";
import { TechDetails } from "./tech-details";

function RecipientAddressValue({
  address,
  label,
  className = "text-ink",
  align = "end",
}: {
  address: string;
  label: string;
  className?: string;
  align?: "start" | "end";
}) {
  const knownLabel = friendlyKnownContractLabel(address);
  if (!knownLabel) {
    return <InspectableAddress value={address} label={label} className={className} align={align} />;
  }
  return (
    <span
      className={`inline-flex max-w-full flex-col ${
        align === "end" ? "items-end" : "items-start"
      } gap-0.5`}
    >
      <span className="font-sans font-semibold text-ink">{knownLabel}</span>
      <InspectableAddress
        value={address}
        label={`${knownLabel} address`}
        className={className}
        align={align}
      />
    </span>
  );
}

const defaultFormatError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Resolves a human-readable AI assistant label from server metadata, falling back cleanly to a truncated token ID. */
export function resolveAssistantRequesterLabel(
  tokenLabel: string | null | undefined,
  tokenId: string,
  fallbackLabel?: string | null,
): string {
  const direct = tokenLabel?.trim();
  if (direct) return direct;
  const fallback = fallbackLabel?.trim();
  if (fallback) return fallback;
  return truncateStrKey(tokenId, 10, 4);
}

/** Returns true when an approval is a contract_call with a zero stroop amount (no direct token transfer). */
export function isZeroValueContractCall(kind: ApprovalKind, amountStroops: string): boolean {
  if (kind !== "contract_call") return false;
  try {
    return BigInt(amountStroops.trim() || "0") === 0n;
  } catch {
    return false;
  }
}

export interface ApprovalSimulationState<T> {
  loading: boolean;
  error: string | null;
  errorTechnicalDetail: string | null;
  data: T | null;
  attempt: number;
  retry: () => void;
}

export type ApprovalSimulationErrorFormatter = (
  err: unknown,
) => string | { summary: string; technicalDetail?: string };

export function useApprovalSimulation<T>(
  simulationKey: string | null,
  runSimulation: () => Promise<T>,
  formatError: ApprovalSimulationErrorFormatter = defaultFormatError,
): ApprovalSimulationState<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    key: string;
    attempt: number;
    data: T | null;
    error: string | null;
    errorTechnicalDetail: string | null;
  } | null>(null);

  const runRef = useRef(runSimulation);
  const formatErrorRef = useRef(formatError);

  useEffect(() => {
    runRef.current = runSimulation;
    formatErrorRef.current = formatError;
  }, [runSimulation, formatError]);

  useEffect(() => {
    if (!simulationKey) return;
    let active = true;

    void runRef
      .current()
      .then((res) => {
        if (!active) return;
        setState({
          key: simulationKey,
          attempt,
          data: res,
          error: null,
          errorTechnicalDetail: null,
        });
      })
      .catch((err) => {
        if (!active) return;
        const formatted = formatErrorRef.current(err);
        const error = typeof formatted === "string" ? formatted : formatted.summary;
        const errorTechnicalDetail =
          typeof formatted === "string" ? null : (formatted.technicalDetail ?? null);
        setState({
          key: simulationKey,
          attempt,
          data: null,
          error,
          errorTechnicalDetail,
        });
      });

    return () => {
      active = false;
    };
  }, [simulationKey, attempt]);

  const retry = useCallback(() => {
    setAttempt((prev) => prev + 1);
  }, []);

  if (!simulationKey) {
    return {
      loading: false,
      error: null,
      errorTechnicalDetail: null,
      data: null,
      attempt,
      retry,
    };
  }

  const isCurrent = state !== null && state.key === simulationKey && state.attempt === attempt;
  return {
    loading: !isCurrent,
    error: isCurrent ? state.error : null,
    errorTechnicalDetail: isCurrent ? state.errorTechnicalDetail : null,
    data: isCurrent ? state.data : null,
    attempt,
    retry,
  };
}

export interface ApprovalReviewModel {
  hero?: {
    label: string;
    value: string;
    valueClassName?: string;
  } | null;
  origin?: {
    label?: string;
    value: string;
    testId?: string;
  } | null;
  actionLabel?: string | null;
  actionLabelText?: string;
  actionTestId?: string;
  balanceImpactLabel?: string | null;
  balanceImpactTestId?: string;
  verifiedRecipient?: string | null;
  verifiedRecipientTestId?: string;
  unverifiedRecipient?: string | null;
  unverifiedRecipientTestId?: string;
  additionalActionsCount?: number;
  additionalActionsTestId?: string;
  bundledActions?: ApprovalBundledActionItem[];
  network?: {
    name: string;
    matchesExpected: boolean;
    testId?: string;
  } | null;
  networkFeeLabel?: string | null;
  networkFeeTestId?: string;
  summaryHeader?: ReactNode;
  summaryFooter?: ReactNode;
  extraSummaryRows?: ReactNode;
  riskWarnings?: SorobanAuthRiskWarning[];
  riskBannersContainerTestId?: string;
  riskBannersItemTestIdPrefix?: string;
  defaultWarning?: {
    title: string;
    body: ReactNode;
  } | null;
  hideWarningBanner?: boolean;
  riskFlags?: RiskFlag[];
}

export interface ApprovalShellErrorBox {
  title?: string;
  message?: ReactNode;
  technicalDetail?: string | null;
  testId?: string;
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  retryTestId?: string;
}

export interface ApprovalShellStatusMessage {
  text: string | null;
  testId?: string;
  className?: string;
}

export interface ApprovalShellActions {
  cancelLabel: string;
  onCancel: () => void;
  confirmLabel: string;
  onConfirm: () => void;
  cancelDisabled?: boolean;
  confirmDisabled?: boolean;
  confirmDanger?: boolean;
  cancelTestId?: string;
  confirmTestId?: string;
}

export interface ApprovalTerminalState {
  outcome: "approved" | "rejected";
  title?: string;
  subtitle?: string;
  message: string;
  /**
   * Whether `ApprovalReviewShell` should announce approved outcomes politely
   * via `useLiveAnnouncer` (defaults to `true`). Set to `false` when the
   * caller already announces approval via `announceNotice`.
   */
  announceApproval?: boolean;
  resultTestId?: string;
  signedOutput?: unknown;
  returnUrl?: string | null;
  returnLabel?: string;
  backToWalletHref?: string | null;
  backToWalletLabel?: string;
  onCloseWindow?: () => void;
  closeWindowLabel?: string;
  autoCloseMs?: number;
}

export interface ApprovalReviewShellProps {
  headerLabel: string;
  title: string;
  subtitle?: string;
  accountAddress?: string | null;
  statusBadge?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  compact?: boolean;
  testId?: string;
  autoFocusOnMount?: boolean;
  review?: ApprovalReviewModel | null;
  statusMessage?: ApprovalShellStatusMessage | null;
  errorBox?: ApprovalShellErrorBox | null;
  techDetails?: {
    label?: string;
    testId?: string;
    content: ReactNode;
  } | null;
  actions?: ApprovalShellActions | null;
  footer?: ReactNode;
  terminalState?: ApprovalTerminalState | null;
  rejectedStatusTestId?: string;
  beforeReview?: ReactNode;
  afterReview?: ReactNode;
}

function ApprovalTerminalFooter({
  terminalState,
  primaryActionRef,
}: {
  terminalState: ApprovalTerminalState;
  primaryActionRef?: (el: HTMLElement | null) => void;
}) {
  const navigation = useOptionalPlatformNavigation();
  const LinkComponent = navigation?.Link;
  const returnLabel = terminalState.returnLabel ?? "Return to app";
  const closeWindowLabel = terminalState.closeWindowLabel ?? "Close window";
  const backToWalletLabel = terminalState.backToWalletLabel ?? "Back to Wallet";

  const secondaryClass = fluidButtonClassName(
    "lg-to-xl-wallet",
    "w-full rounded-full border border-hairline bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
  );
  const primaryClass = fluidButtonClassName(
    "lg-to-xl-wallet",
    "w-full rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
  );

  const renderBackLink = (className: string) => {
    if (!terminalState.backToWalletHref) return null;
    if (LinkComponent) {
      return (
        <LinkComponent
          href={terminalState.backToWalletHref}
          data-testid="approval-terminal-back-link"
          className={className}
        >
          {backToWalletLabel}
        </LinkComponent>
      );
    }
    return (
      <a
        href={terminalState.backToWalletHref}
        data-testid="approval-terminal-back-link"
        className={className}
      >
        {backToWalletLabel}
      </a>
    );
  };

  if (terminalState.returnUrl && terminalState.backToWalletHref) {
    return (
      <div
        className="grid grid-cols-2 gap-2.5 @sm/wallet:gap-3"
        data-testid="approval-terminal-footer"
      >
        {renderBackLink(secondaryClass)}
        <a
          ref={primaryActionRef}
          href={terminalState.returnUrl}
          data-testid="approval-terminal-return-link"
          className={primaryClass}
        >
          {returnLabel}
        </a>
      </div>
    );
  }

  if (terminalState.returnUrl) {
    return (
      <div data-testid="approval-terminal-footer">
        <a
          ref={primaryActionRef}
          href={terminalState.returnUrl}
          data-testid="approval-terminal-return-link"
          className={primaryClass}
        >
          {returnLabel}
        </a>
      </div>
    );
  }

  if (terminalState.onCloseWindow && terminalState.backToWalletHref) {
    return (
      <div
        className="grid grid-cols-2 gap-2.5 @sm/wallet:gap-3"
        data-testid="approval-terminal-footer"
      >
        {renderBackLink(secondaryClass)}
        <button
          ref={primaryActionRef}
          type="button"
          onClick={terminalState.onCloseWindow}
          data-testid="approval-terminal-close-btn"
          className={primaryClass}
        >
          {closeWindowLabel}
        </button>
      </div>
    );
  }

  if (terminalState.onCloseWindow) {
    return (
      <div data-testid="approval-terminal-footer">
        <button
          ref={primaryActionRef}
          type="button"
          onClick={terminalState.onCloseWindow}
          data-testid="approval-terminal-close-btn"
          className={primaryClass}
        >
          {closeWindowLabel}
        </button>
      </div>
    );
  }

  if (terminalState.backToWalletHref) {
    return <div data-testid="approval-terminal-footer">{renderBackLink(secondaryClass)}</div>;
  }

  return null;
}

export function ApprovalReviewShell({
  headerLabel,
  title,
  subtitle,
  accountAddress,
  statusBadge,
  onBack,
  backLabel,
  backDisabled,
  compact = false,
  testId,
  autoFocusOnMount,
  review,
  statusMessage,
  errorBox,
  techDetails,
  actions,
  footer,
  terminalState,
  rejectedStatusTestId,
  beforeReview,
  afterReview,
}: ApprovalReviewShellProps) {
  const [autoCloseCancelled, setAutoCloseCancelled] = useState(false);
  const { announceLive } = useLiveAnnouncer();
  const onCloseWindowRef = useRef(terminalState?.onCloseWindow);
  const primaryTerminalActionRef = useRef<HTMLElement | null>(null);
  const setPrimaryTerminalAction = useCallback((el: HTMLElement | null) => {
    primaryTerminalActionRef.current = el;
  }, []);
  const lastAnnouncedApprovalRef = useRef<string | null>(null);

  useEffect(() => {
    onCloseWindowRef.current = terminalState?.onCloseWindow;
  }, [terminalState?.onCloseWindow]);

  const approvedAnnouncement =
    terminalState?.outcome === "approved" && terminalState.announceApproval !== false
      ? terminalState.message.trim() || null
      : null;

  useEffect(() => {
    if (!approvedAnnouncement) {
      lastAnnouncedApprovalRef.current = null;
      return;
    }
    if (lastAnnouncedApprovalRef.current === approvedAnnouncement) {
      return;
    }
    lastAnnouncedApprovalRef.current = approvedAnnouncement;
    announceLive("polite", approvedAnnouncement);
  }, [announceLive, approvedAnnouncement]);

  const autoCloseActive = Boolean(
    terminalState &&
    terminalState.autoCloseMs &&
    terminalState.autoCloseMs > 0 &&
    terminalState.onCloseWindow &&
    !autoCloseCancelled,
  );

  useEffect(() => {
    if (!autoCloseActive || !terminalState?.autoCloseMs) return;
    const timer = setTimeout(() => {
      try {
        onCloseWindowRef.current?.();
      } catch {
        // Ignore browser close restrictions
      }
    }, terminalState.autoCloseMs);
    return () => clearTimeout(timer);
  }, [autoCloseActive, terminalState?.autoCloseMs]);

  const isTerminal = Boolean(terminalState);
  const effectiveTitle = terminalState?.title ?? title;
  const effectiveSubtitle = terminalState?.subtitle ?? subtitle;

  const hasVisibleError = Boolean(
    errorBox &&
    errorBox.message !== null &&
    errorBox.message !== undefined &&
    errorBox.message !== false &&
    (typeof errorBox.message !== "string" || errorBox.message.trim().length > 0),
  );

  const riskWarnings = review?.riskWarnings ?? [];
  const additionalActionsCount = review?.additionalActionsCount ?? 0;
  const bundledActions = review?.bundledActions ?? [];
  const hasBundledRiskWarning = riskWarnings.some(
    (warning) =>
      warning.code === "NESTED_SUB_INVOCATIONS" || warning.code === "MULTIPLE_WALLET_AUTHS",
  );
  const showBundledActions =
    additionalActionsCount > 0 || hasBundledRiskWarning || bundledActions.length > 1;
  const shouldAutoOpenBundledActions = additionalActionsCount > 0 || hasBundledRiskWarning;

  const effectiveFooter = terminalState ? (
    <ApprovalTerminalFooter
      terminalState={terminalState}
      primaryActionRef={setPrimaryTerminalAction}
    />
  ) : actions ? (
    <ReviewTwoButtonFooter
      cancelLabel={actions.cancelLabel}
      onCancel={actions.onCancel}
      confirmLabel={actions.confirmLabel}
      onConfirm={actions.onConfirm}
      cancelDisabled={actions.cancelDisabled}
      confirmDisabled={actions.confirmDisabled}
      confirmDanger={actions.confirmDanger}
      cancelTestId={actions.cancelTestId}
      confirmTestId={actions.confirmTestId}
    />
  ) : (
    footer
  );

  const showRiskBanners = Boolean(review && !hasVisibleError && !review.hideWarningBanner);
  const activeRiskWarnings = showRiskBanners ? riskWarnings : [];

  return (
    <FullReviewScaffold
      headerLabel={headerLabel}
      title={effectiveTitle}
      subtitle={effectiveSubtitle}
      accountAddress={accountAddress}
      statusBadge={statusBadge}
      onBack={onBack}
      backLabel={backLabel}
      backDisabled={backDisabled}
      compact={compact}
      testId={testId}
      autoFocusOnMount={autoFocusOnMount}
      footer={effectiveFooter}
    >
      {!isTerminal ? (
        <div
          className={compact ? "min-w-0 space-y-2.5" : "min-w-0 space-y-3.5 @sm/wallet:space-y-4"}
        >
          {beforeReview}

          <ReviewErrorBox
            title={errorBox?.title}
            technicalDetail={hasVisibleError ? errorBox?.technicalDetail : null}
            compact={compact}
            testId={errorBox?.testId}
          >
            {hasVisibleError && errorBox ? (
              <div className="space-y-2">
                <div>{errorBox.message}</div>
                {errorBox.onRetry && (
                  <button
                    type="button"
                    onClick={errorBox.onRetry}
                    disabled={errorBox.retryDisabled}
                    data-testid={errorBox.retryTestId ?? "approval-retry-check-btn"}
                    className="inline-flex items-center gap-1.5 rounded-full border border-danger/40 bg-card px-3 py-1 text-caption font-semibold text-ink transition-colors hover:bg-well disabled:opacity-45"
                  >
                    <RotateCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{errorBox.retryLabel ?? "Retry check"}</span>
                  </button>
                )}
              </div>
            ) : null}
          </ReviewErrorBox>

          <RiskBannerList
            warnings={activeRiskWarnings}
            containerTestId={review?.riskBannersContainerTestId ?? "approval-risk-banners"}
            itemTestIdPrefix={review?.riskBannersItemTestIdPrefix ?? "approval-risk"}
            compact={compact}
          />

          {showRiskBanners && activeRiskWarnings.length === 0 && review?.defaultWarning ? (
            <ReviewWarningBox title={review.defaultWarning.title} compact={compact}>
              {review.defaultWarning.body}
            </ReviewWarningBox>
          ) : null}

          {review && showBundledActions && bundledActions.length > 0 && (
            <details
              open={shouldAutoOpenBundledActions}
              data-testid="approval-bundled-actions"
              className="group w-full min-w-0 max-w-full rounded-2xl border border-caution/35 bg-well text-xs"
            >
              <summary
                className={`flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-ink [&::-webkit-details-marker]:hidden ${
                  compact ? "px-3 py-2" : "px-3.5 py-2.5 @sm/wallet:px-4"
                }`}
              >
                <span>Bundled actions ({bundledActions.length})</span>
                <ChevronDown
                  className="h-3.5 w-3.5 shrink-0 text-muted motion-safe:transition-transform motion-safe:duration-150 group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <div
                className={`border-t border-hairline ${
                  compact ? "px-3 py-2" : "px-3.5 py-2.5 @sm/wallet:px-4"
                }`}
              >
                <ul role="list" className="space-y-2" data-testid="approval-bundled-actions-list">
                  {bundledActions.map((item, idx) => (
                    <li
                      key={item.id}
                      data-testid={`approval-bundled-action-${idx}`}
                      className="rounded-xl border border-hairline bg-card p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={`font-semibold ${
                            item.isSelfCall ? "text-danger" : "text-ink"
                          }`}
                        >
                          {item.actionLabel}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.balanceImpactLabel && (
                            <span
                              className={`font-semibold tabular-nums ${
                                item.balanceImpactLabel.startsWith("+")
                                  ? "text-success"
                                  : "text-ink"
                              }`}
                            >
                              {item.balanceImpactLabel}
                            </span>
                          )}
                          {item.authIndex !== undefined ? (
                            <span className="rounded-full border border-hairline bg-well px-2 py-0.5 text-2xs font-medium text-muted">
                              Step {item.authIndex}
                            </span>
                          ) : item.depth > 0 ? (
                            <span className="rounded-full border border-hairline bg-well px-2 py-0.5 text-2xs font-medium text-caution">
                              Follow-up action
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {item.recipientAddress && (
                        <div className="mt-1 flex flex-wrap items-start gap-1 text-caption text-muted">
                          <span>Recipient:</span>
                          <RecipientAddressValue
                            address={item.recipientAddress}
                            label="Recipient address"
                            className="text-caption text-ink"
                            align="start"
                          />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          )}

          {review?.hero && (
            <div className="rounded-2xl border border-hairline bg-well p-3.5 text-center @sm/wallet:p-4">
              <p className="text-caption font-medium text-muted @sm/wallet:text-xs">
                {review.hero.label}
              </p>
              <p
                className={
                  review.hero.valueClassName ??
                  "mt-0.5 text-lg font-semibold tabular-nums text-ink @sm/wallet:mt-1 @sm/wallet:text-xl"
                }
              >
                {review.hero.value}
              </p>
            </div>
          )}

          <StatusMessage
            data-testid={statusMessage?.testId}
            className={
              statusMessage?.className ??
              (compact
                ? "rounded-2xl border border-hairline bg-well p-2.5 text-center text-xs text-muted"
                : "rounded-2xl border border-hairline bg-well p-3 text-center text-xs text-muted @sm/wallet:p-3.5")
            }
          >
            {review && statusMessage ? statusMessage.text : null}
          </StatusMessage>

          {review && (
            <>
              <ReviewSummaryWell
                compact={compact}
                header={review.summaryHeader}
                footer={review.summaryFooter}
              >
                {review.origin && (
                  <ReviewRow
                    label={review.origin.label ?? "Website"}
                    value={review.origin.value}
                    valueClassName="text-primary"
                    breakAll
                    compact={compact}
                    testId={review.origin.testId}
                  />
                )}
                {review.actionLabel && (
                  <ReviewRow
                    label={review.actionLabelText ?? "Action"}
                    value={review.actionLabel}
                    compact={compact}
                    testId={review.actionTestId}
                  />
                )}
                {review.balanceImpactLabel && (
                  <ReviewRow
                    label="Balance impact"
                    value={review.balanceImpactLabel}
                    valueClassName={
                      review.balanceImpactLabel.startsWith("+")
                        ? "tabular-nums text-success"
                        : "tabular-nums text-ink"
                    }
                    compact={compact}
                    testId={review.balanceImpactTestId}
                  />
                )}
                {review.verifiedRecipient && (
                  <ReviewRow
                    label="Verified recipient"
                    value={
                      <RecipientAddressValue
                        address={review.verifiedRecipient}
                        label="Verified recipient"
                        className="text-ink"
                      />
                    }
                    compact={compact}
                    testId={review.verifiedRecipientTestId ?? "approval-verified-recipient"}
                  />
                )}
                {review.unverifiedRecipient &&
                  review.unverifiedRecipient !== review.verifiedRecipient && (
                    <ReviewRow
                      label={
                        review.verifiedRecipient
                          ? "App-provided recipient (unverified)"
                          : "Recipient (unverified)"
                      }
                      value={
                        <RecipientAddressValue
                          address={review.unverifiedRecipient}
                          label={
                            review.verifiedRecipient
                              ? "App-provided recipient"
                              : "Unverified recipient"
                          }
                          className={review.verifiedRecipient ? "text-caution" : "text-ink"}
                        />
                      }
                      compact={compact}
                      testId={review.unverifiedRecipientTestId ?? "approval-unverified-recipient"}
                    />
                  )}
                {additionalActionsCount > 0 && (
                  <ReviewRow
                    label="Bundled actions"
                    value={`+${additionalActionsCount} additional ${
                      additionalActionsCount === 1 ? "action" : "actions"
                    }`}
                    valueClassName="text-caution"
                    compact={compact}
                    testId={review.additionalActionsTestId ?? "approval-additional-actions"}
                  />
                )}
                {review.network && (
                  <ReviewRow
                    label="Network"
                    value={formatNetworkStatus(review.network.name, review.network.matchesExpected)}
                    valueClassName={review.network.matchesExpected ? "text-ink" : "text-danger"}
                    compact={compact}
                    testId={review.network.testId}
                  />
                )}
                {review.networkFeeLabel && (
                  <ReviewRow
                    label="Network fee"
                    value={review.networkFeeLabel}
                    valueClassName="text-success"
                    compact={compact}
                    testId={review.networkFeeTestId}
                  />
                )}
                {review.extraSummaryRows}
              </ReviewSummaryWell>

              {review.riskFlags && review.riskFlags.length > 0 && (
                <ReviewWarningBox title="Things to check" compact={compact}>
                  <ul role="list" className="space-y-1">
                    {review.riskFlags.map((flag) => {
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

              {techDetails && (
                <TechDetails
                  label={techDetails.label ?? "View technical details"}
                  testId={techDetails.testId ?? "approval-tech-details"}
                >
                  {techDetails.content}
                </TechDetails>
              )}
            </>
          )}

          {afterReview}
        </div>
      ) : null}

      <StatusMessage
        data-testid={rejectedStatusTestId ?? "approval-terminal-rejected"}
        className="rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution"
      >
        {terminalState?.outcome === "rejected" ? terminalState.message : null}
      </StatusMessage>

      {terminalState?.outcome === "approved" && (
        <div
          data-testid={terminalState.resultTestId ?? "approval-terminal-approved"}
          className="min-w-0 space-y-3 overflow-clip rounded-2xl border border-success/30 bg-secondary-container p-4 text-xs text-on-secondary-container"
        >
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{terminalState.message}</span>
          </div>

          {terminalState.signedOutput !== undefined && (
            <TechDetails label="View signed response" testId="approval-signed-response-details">
              <ScrollableRegion
                as="pre"
                code
                label="Signed response JSON"
                className="max-h-40 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-ink"
              >
                {JSON.stringify(terminalState.signedOutput, null, 2)}
              </ScrollableRegion>
            </TechDetails>
          )}
        </div>
      )}

      <StatusMessage
        politeness="polite"
        data-testid="approval-autoclose-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs text-muted"
        restoreFocusTo={() => primaryTerminalActionRef.current}
      >
        {terminalState && autoCloseActive ? (
          <>
            <span>Closing window automatically…</span>
            <button
              type="button"
              onClick={() => setAutoCloseCancelled(true)}
              data-testid="approval-cancel-autoclose-btn"
              className="rounded-full border border-hairline bg-card px-3 py-1 text-caption font-semibold text-ink transition-colors hover:bg-container-high"
            >
              Stay open
            </button>
          </>
        ) : null}
      </StatusMessage>
    </FullReviewScaffold>
  );
}
