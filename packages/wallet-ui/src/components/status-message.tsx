"use client";

import { AlertCircle } from "lucide-react";
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { useFocusTransition, type FocusTransitionTarget } from "../lib/use-focus-transition";
import { CompactTextButton } from "./compact-target";

export type StatusMessagePoliteness = "polite" | "assertive";

export type StatusMessageFocusTarget = FocusTransitionTarget | (() => FocusTransitionTarget);

export interface StatusMessageProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * Status message content to announce. Passing `null`, `undefined`,
   * a boolean, or an empty/whitespace-only string clears the message while
   * keeping the outer live region mounted with zero visible box chrome.
   */
  children?: ReactNode;
  /**
   * Live region politeness level (default `"polite"`). `"assertive"` renders
   * `role="alert"` with `aria-live="assertive"` for urgent errors; `"polite"`
   * renders `role="status"` with `aria-live="polite"`.
   */
  politeness?: StatusMessagePoliteness;
  /**
   * Optional debounce delay in milliseconds before updating the live region
   * content (default `0`; recommended `300` for live search filters).
   * Clearing to an empty message always applies immediately and cancels
   * pending timers.
   */
  debounceMs?: number;
  /**
   * Optional stability key (for example, the active search query) used to
   * avoid restarting debounce timers when JSX `children` are recreated on
   * unrelated parent re-renders.
   */
  messageKey?: string | number | boolean | null;
  /**
   * Optional focus target (or resolver) to receive focus if this live region
   * collapses from visible to empty while focus is lost (for example, when an
   * inline Dismiss or Try again button inside the banner unmounts).
   */
  restoreFocusTo?: StatusMessageFocusTarget;
  "data-testid"?: string;
}

export function isEmptyStatusContent(content: ReactNode): boolean {
  if (content === null || content === undefined || typeof content === "boolean") {
    return true;
  }
  if (typeof content === "string") {
    return content.trim().length === 0;
  }
  return false;
}

export function StatusMessage({
  children,
  className,
  politeness = "polite",
  debounceMs = 0,
  messageKey,
  restoreFocusTo,
  ...rest
}: StatusMessageProps) {
  const isEmpty = isEmptyStatusContent(children);
  const isAssertive = politeness === "assertive";
  const effectiveDebounceMs = Number.isFinite(debounceMs) && debounceMs > 0 ? debounceMs : 0;
  const effectiveKey = messageKey !== undefined ? messageKey : children;

  const latestChildrenRef = useRef<ReactNode>(children);
  useEffect(() => {
    latestChildrenRef.current = children;
  });

  const [settled, setSettled] = useState<{
    key: unknown;
    content: ReactNode;
  } | null>(() => (isEmpty ? null : { key: effectiveKey, content: children }));

  const [prevIsEmpty, setPrevIsEmpty] = useState(isEmpty);
  if (isEmpty !== prevIsEmpty) {
    setPrevIsEmpty(isEmpty);
    if (isEmpty) {
      setSettled(null);
    }
  }

  useEffect(() => {
    if (effectiveDebounceMs === 0 || isEmpty) {
      return;
    }

    const timer = setTimeout(() => {
      setSettled({
        key: effectiveKey,
        content: latestChildrenRef.current,
      });
    }, effectiveDebounceMs);

    return () => {
      clearTimeout(timer);
    };
  }, [effectiveDebounceMs, isEmpty, effectiveKey]);

  const displayedContent = isEmpty
    ? null
    : effectiveDebounceMs === 0
      ? children
      : (settled?.content ?? null);

  const hasVisibleContent = !isEmptyStatusContent(displayedContent);

  useFocusTransition({
    transitionKey: hasVisibleContent,
    enabled: !hasVisibleContent && Boolean(restoreFocusTo),
    requireArmed: false,
    resolveTarget: () => (typeof restoreFocusTo === "function" ? restoreFocusTo() : restoreFocusTo),
  });

  return (
    <div
      role={isAssertive ? "alert" : "status"}
      aria-live={isAssertive ? "assertive" : "polite"}
      aria-atomic="true"
      className={hasVisibleContent ? className : "sr-only"}
      {...rest}
    >
      {hasVisibleContent ? displayedContent : null}
    </div>
  );
}

export interface InlineErrorStatusProps {
  id?: string;
  message: string | null | undefined;
  technicalDetail?: string | null;
  actionLabel: string;
  onAction: () => void;
  restoreFocusTo: StatusMessageFocusTarget;
  className?: string;
  "data-testid"?: string;
}

const DEFAULT_INLINE_ERROR_CLASS =
  "flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container";

export function InlineErrorStatus({
  id,
  message,
  technicalDetail,
  actionLabel,
  onAction,
  restoreFocusTo,
  className,
  "data-testid": testId,
}: InlineErrorStatusProps) {
  const hasMessage = !isEmptyStatusContent(message);
  const trimmedTechnicalDetail = technicalDetail?.trim() || null;

  return (
    <StatusMessage
      id={id}
      politeness="assertive"
      data-testid={testId}
      restoreFocusTo={restoreFocusTo}
      className={className ?? DEFAULT_INLINE_ERROR_CLASS}
    >
      {hasMessage ? (
        <>
          <div className="flex min-w-0 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <span className="block break-words">{message}</span>
              {trimmedTechnicalDetail ? (
                <details className="text-caption">
                  <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                    Technical details
                  </summary>
                  <p className="mt-1 break-words font-mono">{trimmedTechnicalDetail}</p>
                </details>
              ) : null}
            </div>
          </div>
          <CompactTextButton
            onClick={onAction}
            className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
          >
            {actionLabel}
          </CompactTextButton>
        </>
      ) : null}
    </StatusMessage>
  );
}
