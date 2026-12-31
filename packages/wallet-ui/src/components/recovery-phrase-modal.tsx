"use client";

import { AlertTriangle, Clock, EyeOff, KeyRound, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AnnounceNoticeOptions, ToastKind } from "../types";
import { AccessibleDialog } from "./accessible-dialog";
import { CopyButton } from "./copy-button";

export const DEFAULT_RECOVERY_PHRASE_AUTO_HIDE_SECONDS = 60;

export interface RecoveryPhraseModalProps {
  mnemonic: string | null;
  onClose: () => void;
  announceNotice?: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
  autoHideSeconds?: number;
}

export function RecoveryPhraseModal({
  mnemonic,
  onClose,
  announceNotice,
  autoHideSeconds = DEFAULT_RECOVERY_PHRASE_AUTO_HIDE_SECONDS,
}: RecoveryPhraseModalProps) {
  if (!mnemonic) return null;

  return (
    <RecoveryPhraseDialog
      key={mnemonic}
      mnemonic={mnemonic}
      onClose={onClose}
      announceNotice={announceNotice}
      autoHideSeconds={autoHideSeconds}
    />
  );
}

function RecoveryPhraseDialog({
  mnemonic,
  onClose,
  announceNotice,
  autoHideSeconds,
}: {
  mnemonic: string;
  onClose: () => void;
  announceNotice?: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
  autoHideSeconds: number;
}) {
  const titleId = useId();
  const warningId = useId();
  const hideBtnRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const [secondsLeft, setSecondsLeft] = useState(autoHideSeconds);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (autoHideSeconds <= 0) {
      onCloseRef.current();
      return;
    }

    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          onCloseRef.current();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        onCloseRef.current();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [autoHideSeconds]);

  const words = useMemo(() => mnemonic.trim().split(/\s+/).filter(Boolean), [mnemonic]);

  return (
    <AccessibleDialog
      modal={true}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={warningId}
      initialFocusRef={hideBtnRef}
      testId="recovery-phrase-modal"
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-lg min-w-0 overflow-y-auto sm:w-[calc(100dvw-2rem)]"
    >
      <div className="p-5 @sm/dialog:p-7">
        <div className="flex items-start justify-between gap-3 @sm/dialog:gap-4">
          <div className="flex items-center gap-2.5 @sm/dialog:gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container @sm/dialog:h-10 @sm/dialog:w-10">
              <KeyRound className="h-4 w-4 @sm/dialog:h-5 @sm/dialog:w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id={titleId} className="text-base font-semibold text-ink @sm/dialog:text-lg">
                Your recovery phrase
              </h2>
              <p className="text-xs text-muted">24-word backup key</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recovery phrase modal"
            className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink @sm/dialog:p-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-4 @sm/dialog:mt-5">
          <div
            id={warningId}
            data-testid="recovery-phrase-privacy-warning"
            className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-caution/40 bg-well p-3 text-xs text-ink @sm/dialog:p-3.5"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden="true" />
            <p className="min-w-0 flex-1 leading-relaxed">
              Make sure nobody is looking at your screen or recording. Anyone with these 24 words
              can access your wallet and move your funds.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              data-testid="recovery-phrase-countdown"
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1 text-xs font-medium tabular-nums text-muted"
            >
              <Clock className="h-3.5 w-3.5 text-caution" aria-hidden="true" />
              Auto-hides in {secondsLeft}s
            </span>
            <CopyButton
              text={mnemonic}
              label="Copy phrase"
              copiedLabel="Copied"
              errorLabel="Copy failed"
              iconClassName="h-3.5 w-3.5"
              idleIconClassName="text-muted"
              copiedIconClassName="text-success"
              errorIconClassName="text-danger"
              errorClassName="text-danger"
              onCopySuccess={() =>
                announceNotice?.("success", "Recovery phrase copied.", { durationMs: 2400 })
              }
              onCopyError={() =>
                announceNotice?.(
                  "error",
                  "Could not copy recovery phrase. Write down or select the words manually.",
                )
              }
              liveStatus={{
                copiedMessage: "Recovery phrase copied.",
                errorMessage:
                  "Could not copy recovery phrase. Write down or select the words manually.",
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/dialog:px-3.5"
            />
          </div>

          <ol
            data-testid="recovery-phrase-grid"
            className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 @sm/dialog:grid-cols-3 @md/dialog:grid-cols-4"
          >
            {words.map((word, idx) => (
              <li
                key={`${idx}-${word}`}
                className="flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/dialog:gap-1.5 @sm/dialog:px-2.5 @sm/dialog:py-2 @sm/dialog:text-xs"
                translate="no"
              >
                <span
                  aria-hidden="true"
                  className="shrink-0 text-2xs text-muted @sm/dialog:text-caption"
                >
                  {idx + 1}.
                </span>
                <span className="min-w-0 truncate font-medium text-ink">{word}</span>
              </li>
            ))}
          </ol>

          <div className="flex justify-end pt-1">
            <button
              ref={hideBtnRef}
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
            >
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              Hide recovery phrase
            </button>
          </div>
        </div>
      </div>
    </AccessibleDialog>
  );
}
