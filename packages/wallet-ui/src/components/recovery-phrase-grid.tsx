"use client";

import { type ReactNode, useMemo } from "react";
import type { AnnounceNoticeOptions, ToastKind } from "../types";
import { CopyButton } from "./copy-button";

const DEFAULT_COPY_LABEL = "Copy phrase";
const DEFAULT_COPIED_NOTICE = "Recovery phrase copied.";
const DEFAULT_COPY_ERROR_NOTICE =
  "Could not copy recovery phrase. Write down or select the words manually.";
const DEFAULT_LOADING_MESSAGE = "Generating a fresh 24-word recovery phrase…";

export type RecoveryPhraseGridResponsiveMode = "viewport" | "container" | "dialog";

export interface RecoveryPhraseGridProps {
  mnemonic: string;
  testId: string;
  copyLabel?: string;
  copiedNotice?: string;
  copyErrorNotice?: string;
  announceNotice?: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
  leadingActions?: ReactNode;
  trailingActions?: ReactNode;
  loading?: boolean;
  loadingMessage?: string;
  responsiveMode?: RecoveryPhraseGridResponsiveMode;
}

const INTRINSIC_GRID_CLASS =
  "m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-1.5 p-0";

const RESPONSIVE_CLASSES: Record<
  RecoveryPhraseGridResponsiveMode,
  {
    wrapper: string;
    copyButton: string;
    grid: string;
    item: string;
    index: string;
  }
> = {
  viewport: {
    wrapper: "space-y-4",
    copyButton:
      "inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50 sm:px-3.5",
    grid: INTRINSIC_GRID_CLASS,
    item: "flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption sm:gap-1.5 sm:px-2.5 sm:py-2 sm:text-xs",
    index: "shrink-0 text-2xs text-muted sm:text-caption",
  },
  container: {
    wrapper: "space-y-4 @sm/wallet:space-y-5",
    copyButton:
      "inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50 @sm/wallet:px-3.5",
    grid: INTRINSIC_GRID_CLASS,
    item: "flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/wallet:gap-1.5 @sm/wallet:px-2.5 @sm/wallet:py-2 @sm/wallet:text-xs",
    index: "shrink-0 text-2xs text-muted @sm/wallet:text-caption",
  },
  dialog: {
    wrapper: "space-y-4",
    copyButton:
      "inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50 @sm/dialog:px-3.5",
    grid: INTRINSIC_GRID_CLASS,
    item: "flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/dialog:gap-1.5 @sm/dialog:px-2.5 @sm/dialog:py-2 @sm/dialog:text-xs",
    index: "shrink-0 text-2xs text-muted @sm/dialog:text-caption",
  },
};

export function RecoveryPhraseGrid({
  mnemonic,
  testId,
  copyLabel = DEFAULT_COPY_LABEL,
  copiedNotice = DEFAULT_COPIED_NOTICE,
  copyErrorNotice = DEFAULT_COPY_ERROR_NOTICE,
  announceNotice,
  leadingActions,
  trailingActions,
  loading = false,
  loadingMessage = DEFAULT_LOADING_MESSAGE,
  responsiveMode = "viewport",
}: RecoveryPhraseGridProps) {
  const words = useMemo(() => mnemonic.trim().split(/\s+/).filter(Boolean), [mnemonic]);
  const isCopyDisabled = loading || words.length === 0;
  const classes = RESPONSIVE_CLASSES[responsiveMode];

  const copyButton = (
    <CopyButton
      text={mnemonic}
      disabled={isCopyDisabled}
      label={copyLabel}
      copiedLabel="Copied"
      errorLabel="Copy failed"
      iconClassName="h-3.5 w-3.5"
      idleIconClassName="text-muted"
      copiedIconClassName="text-success"
      errorIconClassName="text-danger"
      errorClassName="text-danger"
      onCopySuccess={() => announceNotice?.("success", copiedNotice, { durationMs: 2400 })}
      onCopyError={() => announceNotice?.("error", copyErrorNotice)}
      liveStatus={{
        copiedMessage: copiedNotice,
        errorMessage: copyErrorNotice,
      }}
      className={classes.copyButton}
    />
  );

  return (
    <div className={classes.wrapper}>
      <div
        className={
          leadingActions
            ? "flex flex-wrap items-center justify-between gap-2"
            : "flex flex-wrap items-center justify-end gap-2"
        }
      >
        {leadingActions}
        {leadingActions && trailingActions ? (
          <div className="flex items-center gap-2">
            {copyButton}
            {trailingActions}
          </div>
        ) : (
          <>
            {copyButton}
            {trailingActions}
          </>
        )}
      </div>

      {loading ? (
        <p className="rounded-2xl bg-well p-4 text-center text-xs text-muted">{loadingMessage}</p>
      ) : (
        <ol role="list" data-testid={testId} className={classes.grid}>
          {words.map((word, idx) => (
            <li key={`${idx}-${word}`} className={classes.item} translate="no">
              <span aria-hidden="true" className={classes.index}>
                {idx + 1}.
              </span>
              <span className="min-w-0 whitespace-normal break-words font-medium text-ink">
                {word}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
