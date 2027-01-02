"use client";

import type { HTMLAttributes } from "react";
import { useFocusTransition } from "../lib/use-focus-transition";
import { fluidButtonClassName } from "./fluid-button";
import { StatusBanner, type StatusBannerTone } from "./status-banner";
import { isEmptyStatusContent, type StatusMessageFocusTarget } from "./status-message";

export const ACTION_RETRY_BANNER_BASE_CLASS =
  "flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4";

export const ACTION_RETRY_BANNER_DIALOG_CLASS =
  "flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/dialog:flex-row @sm/dialog:items-center @sm/dialog:justify-between @sm/dialog:p-4";

export interface ActionRetryBannerProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /**
   * Error or status message to display. Passing `null`, `undefined`, or a blank
   * string collapses the banner while keeping `ActionRetryBanner` mounted so
   * focus can be restored to `restoreFocusTo`.
   */
  message: string | null | undefined;
  /** Optional raw technical diagnostic rendered inside a collapsible disclosure. */
  technicalDetail?: string | null;
  /** Handler invoked when the user activates the retry button. */
  onRetry: () => void;
  /**
   * Required focus target (or resolver) to receive focus if the banner collapses
   * while its retry button holds focus (WCAG 2.2 SC 2.4.3 Focus Order).
   */
  restoreFocusTo: StatusMessageFocusTarget;
  /** Visible label for the retry button (default `"Retry"`). */
  retryLabel?: string;
  /** Disables the retry button while a retry request is in flight. */
  retryDisabled?: boolean;
  /** Optional `data-testid` applied to the retry button. */
  retryTestId?: string;
  /** Banner semantic tone (default `"alert"`). */
  tone?: StatusBannerTone;
  /**
   * Container-query namespace for responsive layout and button sizing
   * (default `"wallet"` for main wallet views; use `"dialog"` inside modal dialogs).
   */
  responsiveMode?: "wallet" | "dialog";
  /**
   * Whether the banner itself exposes an ARIA live region (default `false` so
   * views paired with `announceNotice` or `announceLive` do not double-announce).
   */
  live?: boolean;
  "data-testid"?: string;
}

export function ActionRetryBanner({
  message,
  technicalDetail,
  onRetry,
  restoreFocusTo,
  retryLabel = "Retry",
  retryDisabled = false,
  retryTestId,
  tone = "alert",
  responsiveMode = "wallet",
  live = false,
  className,
  "data-testid": testId,
  ...rest
}: ActionRetryBannerProps) {
  const hasMessage = !isEmptyStatusContent(message);
  const trimmedTechnicalDetail = technicalDetail?.trim() || null;
  const baseClassName =
    responsiveMode === "dialog" ? ACTION_RETRY_BANNER_DIALOG_CLASS : ACTION_RETRY_BANNER_BASE_CLASS;
  const buttonSize = responsiveMode === "dialog" ? "md" : "md-to-lg-wallet";

  useFocusTransition({
    transitionKey: hasMessage,
    enabled: !hasMessage,
    requireArmed: false,
    resolveTarget: () => (typeof restoreFocusTo === "function" ? restoreFocusTo() : restoreFocusTo),
  });

  // focus-guardrail-allow: ActionRetryBanner stays mounted and restores focus via useFocusTransition
  return (
    <StatusBanner
      tone={tone}
      live={live}
      data-testid={testId}
      className={className ? `${baseClassName} ${className}` : baseClassName}
      {...rest}
    >
      {hasMessage ? (
        <>
          <div className="min-w-0 space-y-1">
            <p className="min-w-0 leading-relaxed">{message}</p>
            {trimmedTechnicalDetail ? (
              <details className="text-caption">
                <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                  Technical details
                </summary>
                <p className="mt-1 break-words font-mono">{trimmedTechnicalDetail}</p>
              </details>
            ) : null}
          </div>
          <button
            type="button"
            data-testid={retryTestId}
            onClick={onRetry}
            disabled={retryDisabled}
            className={fluidButtonClassName(
              buttonSize,
              "shrink-0 rounded-full bg-surface px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50",
            )}
          >
            {retryLabel}
          </button>
        </>
      ) : null}
    </StatusBanner>
  );
}
