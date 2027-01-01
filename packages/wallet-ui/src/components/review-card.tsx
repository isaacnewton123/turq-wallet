"use client";

import { AlertOctagon, AlertTriangle, KeyRound, ShieldCheck } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { useLiveAnnouncer } from "../context/live-announcer";
import { usePlatformNavigation, usePlatformServices } from "../context/platform-adapter";
import { useWalletActions } from "../context/wallet-context";
import { buildOnboardingSetupHref } from "../lib/return-to";
import { BrandLogo } from "./brand-logo";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
import { PasswordInput } from "./password-input";
import { ScrollableRegion } from "./scrollable-region";
import { isEmptyStatusContent, StatusMessage } from "./status-message";
import { TechDetails } from "./tech-details";

interface ReviewCardProps {
  title?: string;
  headingLevel?: "h1" | "h2";
  subtitle?: string;
  hideHeader?: boolean;
  compact?: boolean;
  maxWidthClass?: string;
  children: ReactNode;
}

export function ReviewCard({
  title,
  headingLevel = "h1",
  subtitle,
  hideHeader = false,
  compact = false,
  maxWidthClass = "max-w-[440px]",
  children,
}: ReviewCardProps) {
  const HeadingTag = headingLevel;
  const shouldRenderHeader = !hideHeader;

  return (
    <article
      className={`relative mx-auto w-full min-w-0 ${maxWidthClass} overflow-clip rounded-3xl border border-hairline bg-card ${
        compact ? "p-4" : "p-5 @sm/wallet:p-7"
      }`}
    >
      {shouldRenderHeader && (
        <header className="flex flex-col items-center text-center">
          <BrandLogo size={compact ? 28 : 32} showWordmark={false} />
          {title && (
            <HeadingTag className="mt-2.5 @sm/wallet:mt-3 text-lg font-semibold tracking-tight text-ink wrap-anywhere @sm/wallet:text-[1.375rem]">
              {title}
            </HeadingTag>
          )}
          {subtitle && (
            <p className="mt-1 max-w-[36ch] text-xs leading-relaxed text-muted wrap-anywhere @sm/wallet:mt-1.5">
              {subtitle}
            </p>
          )}
        </header>
      )}

      <div
        className={`${shouldRenderHeader ? (compact ? "mt-3" : "mt-4 @sm/wallet:mt-5") : ""} min-w-0 ${
          compact ? "space-y-3" : "space-y-3.5 @sm/wallet:space-y-4"
        }`}
      >
        {children}
      </div>
    </article>
  );
}

export function ReviewSummaryWell({
  header,
  footer,
  children,
  className = "",
  compact = false,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`min-w-0 divide-y divide-hairline overflow-clip rounded-2xl border border-hairline bg-well text-xs ${
        compact ? "px-3 py-0.5" : "px-3.5 py-1 @sm/wallet:px-4"
      } ${className}`}
    >
      {header}
      <dl className="m-0 divide-y divide-hairline">{children}</dl>
      {footer}
    </div>
  );
}

export function ReviewRow({
  label,
  value,
  valueClassName = "text-ink",
  mono = false,
  breakAll = false,
  compact = false,
  testId,
}: {
  label: string;
  value: ReactNode;
  valueClassName?: string;
  mono?: boolean;
  breakAll?: boolean;
  compact?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 ${
        compact ? "py-1.5" : "py-2.5 @sm/wallet:py-3"
      }`}
    >
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd
        data-testid={testId}
        translate={mono ? "no" : undefined}
        className={`m-0 min-w-0 text-right font-semibold ${mono ? "font-mono" : ""} ${
          breakAll ? "break-all" : "wrap-anywhere"
        } ${valueClassName}`}
      >
        {value}
      </dd>
    </div>
  );
}

export function ReviewWarningBox({
  title,
  children,
  compact = false,
  testId,
}: {
  title?: string;
  children: ReactNode;
  compact?: boolean;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={`flex min-w-0 items-start gap-2.5 rounded-2xl border border-caution/35 bg-well text-xs ${
        compact ? "p-2.5" : "p-3 @sm/wallet:p-3.5"
      }`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1 text-ink wrap-anywhere">
        {title && <p className="font-semibold text-caution">{title}</p>}
        <div className="text-muted">{children}</div>
      </div>
    </div>
  );
}

export function ReviewErrorBox({
  title,
  children,
  technicalDetail,
  compact = false,
  live = true,
  testId,
}: {
  title?: string;
  children?: ReactNode;
  technicalDetail?: string | null;
  compact?: boolean;
  live?: boolean;
  testId?: string;
}) {
  const diagnosticLabelId = useId();
  const hasVisibleContent = !isEmptyStatusContent(children);
  const trimmedTechnicalDetail = technicalDetail?.trim() ?? "";

  if (!live && !hasVisibleContent) {
    return null;
  }

  return (
    <div
      role={live ? "alert" : undefined}
      aria-live={live ? "assertive" : undefined}
      aria-atomic={live ? "true" : undefined}
      data-testid={hasVisibleContent ? testId : undefined}
      className={
        hasVisibleContent
          ? `flex min-w-0 items-start gap-2.5 rounded-2xl border border-danger/35 bg-danger-container text-xs text-on-danger-container ${
              compact ? "p-2.5" : "p-3 @sm/wallet:p-3.5"
            }`
          : "sr-only"
      }
    >
      {hasVisibleContent ? (
        <>
          <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
            {title && <p className="font-semibold">{title}</p>}
            <div>{children}</div>
            {trimmedTechnicalDetail ? (
              <div aria-live={live ? "off" : undefined}>
                <TechDetails
                  label="Technical details"
                  testId={testId ? `${testId}-tech-details` : "error-tech-details"}
                  className="pt-1"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span id={diagnosticLabelId} className="font-medium text-muted">
                        Diagnostic output
                      </span>
                      <CopyButton
                        text={trimmedTechnicalDetail}
                        label="Copy details"
                        copiedLabel="Copied"
                        errorLabel="Copy failed"
                        liveStatus={{
                          copiedMessage: "Diagnostic output copied.",
                          errorMessage:
                            "Could not copy diagnostic output. Select and copy it manually.",
                          testId: testId
                            ? `${testId}-copy-tech-detail-status`
                            : "error-copy-tech-detail-status",
                        }}
                        data-testid={
                          testId ? `${testId}-copy-tech-detail` : "error-copy-tech-detail"
                        }
                        className="inline-flex items-center justify-center touch-target-24 gap-1 rounded-full border border-hairline bg-card px-2.5 py-1 text-2xs font-medium text-ink transition-colors hover:bg-container-high"
                      />
                    </div>
                    <ScrollableRegion
                      as="pre"
                      code
                      labelledBy={diagnosticLabelId}
                      translate="no"
                      data-testid={testId ? `${testId}-tech-detail-text` : "error-tech-detail-text"}
                      className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-2xs text-ink"
                    >
                      {trimmedTechnicalDetail}
                    </ScrollableRegion>
                  </div>
                </TechDetails>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function ReviewTwoButtonFooter({
  cancelLabel,
  onCancel,
  confirmLabel,
  onConfirm,
  confirmForm,
  cancelDisabled = false,
  confirmDisabled = false,
  confirmDanger = false,
  cancelTestId,
  confirmTestId,
}: {
  cancelLabel: string;
  onCancel: () => void;
  confirmLabel: string;
  onConfirm?: () => void;
  confirmForm?: string;
  cancelDisabled?: boolean;
  confirmDisabled?: boolean;
  confirmDanger?: boolean;
  cancelTestId?: string;
  confirmTestId?: string;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5 @sm/wallet:gap-3">
      <button
        type="button"
        data-testid={cancelTestId}
        onClick={onCancel}
        disabled={cancelDisabled}
        className={fluidButtonClassName(
          "lg-to-xl-wallet",
          "min-w-0 rounded-full border border-hairline bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-40",
        )}
      >
        <span className="min-w-0 whitespace-normal break-words text-center">{cancelLabel}</span>
      </button>
      <button
        type={confirmForm ? "submit" : "button"}
        form={confirmForm}
        data-testid={confirmTestId}
        onClick={confirmForm ? undefined : onConfirm}
        disabled={confirmDisabled}
        className={fluidButtonClassName(
          "lg-to-xl-wallet",
          `min-w-0 gap-1.5 rounded-full px-4 text-xs font-semibold transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 ${
            confirmDanger
              ? "bg-danger-container text-on-danger-container"
              : "bg-primary text-on-primary"
          }`,
        )}
      >
        <ShieldCheck
          className="h-3.5 w-3.5 shrink-0 @sm/wallet:h-4 @sm/wallet:w-4"
          aria-hidden="true"
        />
        <span className="min-w-0 whitespace-normal break-words text-center">{confirmLabel}</span>
      </button>
    </div>
  );
}

export function ReviewInlineGateCard({
  status,
  loadingText = "Loading request…",
  embedded = false,
  compact = false,
}: {
  status: "loading" | "no_vault" | "locked" | "unlocked";
  loadingText?: string;
  embedded?: boolean;
  compact?: boolean;
}) {
  const navigation = usePlatformNavigation();
  const { extension, services } = usePlatformServices();
  const LinkComponent = navigation.Link;
  const { unlock } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();
  const [passphrase, setPassphrase] = useState("");
  const [passphraseDirty, setPassphraseDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  const passphraseRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (!passphrase) {
      const message = "Enter your password to unlock your wallet.";
      setError(message);
      announceLive("assertive", message);
      passphraseRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await unlock(passphrase);
      setPassphrase("");
    } catch (err) {
      const message = services.formatActionableError(err);
      setError(message);
      announceLive("assertive", message);
      passphraseRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  let gateCard: ReactNode = null;

  if (status === "no_vault") {
    const setupHref = buildOnboardingSetupHref(navigation.fullPath);
    gateCard = (
      <ReviewCard
        title={embedded ? undefined : "Set up your wallet first"}
        subtitle={
          embedded
            ? undefined
            : "Create or import a Turq wallet on this device before approving requests."
        }
        headingLevel="h2"
        hideHeader={embedded}
        compact={compact}
      >
        {extension?.openFullTab ? (
          <button
            type="button"
            onClick={() => void extension.openFullTab?.("/")}
            className={fluidButtonClassName(
              "xl",
              "w-full gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
            )}
          >
            Open Turq Wallet Setup
          </button>
        ) : (
          <LinkComponent
            href={setupHref}
            className={fluidButtonClassName(
              "xl",
              "w-full gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
            )}
          >
            Go to Turq Setup
          </LinkComponent>
        )}
      </ReviewCard>
    );
  } else if (status === "locked") {
    gateCard = (
      <ReviewCard
        title={embedded ? undefined : "Unlock your wallet"}
        subtitle={embedded ? undefined : "Unlock your wallet to continue reviewing this request."}
        headingLevel="h2"
        hideHeader={embedded}
        compact={compact}
      >
        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="review-unlock-passphrase"
              className="block text-xs font-medium text-ink"
            >
              Password
            </label>
            <PasswordInput
              ref={passphraseRef}
              id="review-unlock-passphrase"
              name="password"
              value={passphrase}
              onChange={(e) => {
                setPassphrase(e.target.value);
                setPassphraseDirty(true);
                if (error) setError(null);
              }}
              onBlur={() => {
                if (passphraseDirty && !passphrase) {
                  setError("Enter your password to unlock your wallet.");
                }
              }}
              required
              autoComplete="current-password"
              enterKeyHint="go"
              autoFocus
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              className={`w-full rounded-2xl border bg-well px-4 py-3 text-sm text-ink ${
                error ? "border-danger" : "border-input-border"
              }`}
            />
          </div>
          {error && (
            <p id={errorId} className="text-xs text-danger">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className={fluidButtonClassName(
              "xl",
              "w-full gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
            )}
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            {busy ? "Unlocking…" : "Unlock"}
          </button>
        </form>
      </ReviewCard>
    );
  }

  return (
    <>
      <StatusMessage className="mx-auto w-full max-w-[440px] rounded-3xl border border-hairline bg-card p-6 text-center text-sm text-muted">
        {status === "loading" ? loadingText : null}
      </StatusMessage>
      {gateCard}
    </>
  );
}
