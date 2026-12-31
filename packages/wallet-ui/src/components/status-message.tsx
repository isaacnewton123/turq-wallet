"use client";

import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";

export type StatusMessagePoliteness = "polite" | "assertive";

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
