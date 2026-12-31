"use client";

import { AlertCircle, Check, Copy } from "lucide-react";
import { type ComponentProps, type ReactNode, useCallback, useState } from "react";
import {
  type CopyStatus,
  DEFAULT_COPY_RESET_MS,
  useCopyToClipboard,
} from "../lib/use-copy-to-clipboard";

export interface CopyButtonLiveStatus {
  copiedMessage: string;
  errorMessage: string;
  testId?: string;
  className?: string;
}

export interface CopyButtonProps extends Omit<
  ComponentProps<"button">,
  "type" | "onClick" | "onCopy" | "children"
> {
  "data-testid"?: string;
  /** Text written to the clipboard when using internal copy state. */
  text?: string;
  /** Optional externally managed status (e.g. from keyed `useCopyToClipboard`). */
  status?: CopyStatus;
  /** Optional external copy handler when managing state outside `CopyButton`. */
  onCopy?: () => Promise<boolean> | void;
  /** Timeout in milliseconds before resetting visual state back to idle. */
  resetMs?: number;
  /** Callback fired after clipboard write succeeds (internal state mode). */
  onCopySuccess?: () => void;
  /** Callback fired when clipboard write fails or is unavailable (internal state mode). */
  onCopyError?: (error: Error) => void;
  /** Visible label shown in the idle state. */
  label?: ReactNode;
  /** Visible label shown in the copied state (defaults to `label`). */
  copiedLabel?: ReactNode;
  /** Visible label shown in the error state (defaults to `"Copy failed"` when `label` is set). */
  errorLabel?: ReactNode;
  /** Optional HTML `translate` attribute applied to the visible idle/copied label wrapper only (leaving `srOnlyLabel` and `errorLabel` translatable). */
  labelTranslate?: "yes" | "no";
  /** Screen-reader-only suffix appended after the visible label inside `<button>`. */
  srOnlyLabel?: string;
  /** Optional decorative content rendered before the label/icon (e.g. status dot). */
  leadingContent?: ReactNode;
  /** Where to place the copy/check/error icon relative to the label. */
  iconPosition?: "start" | "end";
  /** Shared icon className (size/spacing). */
  iconClassName?: string;
  /** Extra icon className in idle state. */
  idleIconClassName?: string;
  /** Extra icon className in copied state. */
  copiedIconClassName?: string;
  /** Extra icon className in error state. */
  errorIconClassName?: string;
  /** Optional className appended to `<button>` while in error state. */
  errorClassName?: string;
  /**
   * Optional sibling `role="status" aria-live="polite" aria-atomic="true"` element
   * rendered outside `<button>` for surfaces without a global toast announcer or
   * modal dialogs whose top layer isolates global live regions.
   */
  liveStatus?: CopyButtonLiveStatus;
  /** Optional custom button content; if provided, overrides `label`/`copiedLabel`/`errorLabel`. */
  children?: ReactNode | ((status: CopyStatus) => ReactNode);
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

export function CopyButton({
  text = "",
  status: controlledStatus,
  onCopy,
  resetMs = DEFAULT_COPY_RESET_MS,
  onCopySuccess,
  onCopyError,
  label,
  copiedLabel,
  errorLabel,
  labelTranslate,
  srOnlyLabel,
  leadingContent,
  iconPosition = "start",
  iconClassName = "h-3.5 w-3.5",
  idleIconClassName,
  copiedIconClassName,
  errorIconClassName,
  errorClassName,
  liveStatus,
  children,
  className,
  ...buttonProps
}: CopyButtonProps) {
  const [announcementSeq, setAnnouncementSeq] = useState(0);

  const handleSuccess = useCallback(() => {
    if (liveStatus) {
      setAnnouncementSeq((prev) => prev + 1);
    }
    onCopySuccess?.();
  }, [liveStatus, onCopySuccess]);

  const handleError = useCallback(
    (error: Error) => {
      if (liveStatus) {
        setAnnouncementSeq((prev) => prev + 1);
      }
      onCopyError?.(error);
    },
    [liveStatus, onCopyError],
  );

  const internal = useCopyToClipboard({
    resetMs,
    onSuccess: handleSuccess,
    onError: handleError,
  });

  const status: CopyStatus = controlledStatus ?? internal.status;

  const handleClick = () => {
    if (onCopy) {
      if (liveStatus) {
        setAnnouncementSeq((prev) => prev + 1);
      }
      void onCopy();
      return;
    }
    if (!text) return;
    void internal.copy(text);
  };

  const icon =
    status === "copied" ? (
      <Check className={joinClasses(iconClassName, copiedIconClassName)} aria-hidden="true" />
    ) : status === "error" ? (
      <AlertCircle className={joinClasses(iconClassName, errorIconClassName)} aria-hidden="true" />
    ) : (
      <Copy className={joinClasses(iconClassName, idleIconClassName)} aria-hidden="true" />
    );

  const resolvedErrorLabel =
    errorLabel !== undefined ? errorLabel : label !== undefined ? "Copy failed" : undefined;

  const visibleLabel =
    typeof children === "function"
      ? children(status)
      : children !== undefined
        ? children
        : status === "copied"
          ? (copiedLabel ?? label)
          : status === "error"
            ? resolvedErrorLabel
            : label;

  const rawLiveText =
    liveStatus === undefined
      ? ""
      : status === "copied"
        ? liveStatus.copiedMessage
        : status === "error"
          ? liveStatus.errorMessage
          : "";

  // Toggle trailing no-break space on repeat clicks so VoiceOver re-announces identical status text.
  const liveText =
    rawLiveText && announcementSeq > 1 && announcementSeq % 2 === 0
      ? `${rawLiveText}\u00A0`
      : rawLiveText;

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        data-copy-status={status}
        className={joinClasses(className, status === "error" && errorClassName)}
        {...buttonProps}
      >
        {leadingContent}
        {iconPosition === "start" && icon}
        {visibleLabel !== undefined && visibleLabel !== null && (
          <span translate={status === "error" ? undefined : labelTranslate}>{visibleLabel}</span>
        )}
        {srOnlyLabel ? <span className="sr-only">{srOnlyLabel}</span> : null}
        {iconPosition === "end" && icon}
      </button>
      {liveStatus ? (
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid={liveStatus.testId}
          className={liveStatus.className ?? "sr-only"}
        >
          {liveText}
        </span>
      ) : null}
    </>
  );
}
