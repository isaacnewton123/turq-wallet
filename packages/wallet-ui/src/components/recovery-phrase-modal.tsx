"use client";

import { AlertTriangle, Clock, EyeOff, KeyRound, Pause, Play, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { AnnounceNoticeOptions, ToastKind } from "../types";
import { AccessibleDialog } from "./accessible-dialog";
import { fluidButtonClassName } from "./fluid-button";
import { RecoveryPhraseGrid } from "./recovery-phrase-grid";
import { StatusMessage } from "./status-message";

export const DEFAULT_RECOVERY_PHRASE_AUTO_HIDE_SECONDS = 60;
export const RECOVERY_PHRASE_EXTEND_SECONDS = 60;
export const RECOVERY_PHRASE_WARNING_SECONDS = 20;

function getWarningThreshold(autoHideSeconds: number): number {
  if (autoHideSeconds <= 0) return 0;
  return Math.min(RECOVERY_PHRASE_WARNING_SECONDS, Math.floor(autoHideSeconds / 2));
}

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
  const isTimerDisabled = autoHideSeconds <= 0;
  const initialSeconds = Math.max(0, autoHideSeconds);
  const warningThreshold = getWarningThreshold(autoHideSeconds);

  const [prevAutoHideSeconds, setPrevAutoHideSeconds] = useState(autoHideSeconds);
  const [secondsLeft, setSecondsLeft] = useState(initialSeconds);
  const [isPaused, setIsPaused] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const secondsLeftRef = useRef(initialSeconds);
  const hasWarnedRef = useRef(false);

  if (autoHideSeconds !== prevAutoHideSeconds) {
    setPrevAutoHideSeconds(autoHideSeconds);
    setSecondsLeft(initialSeconds);
    setIsPaused(false);
    setStatusMessage("");
  }

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    secondsLeftRef.current = initialSeconds;
    hasWarnedRef.current = false;
  }, [initialSeconds]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        onCloseRef.current();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, []);

  useEffect(() => {
    if (isTimerDisabled || isPaused) {
      return;
    }

    const timer = setInterval(() => {
      const nextSeconds = secondsLeftRef.current - 1;
      if (nextSeconds <= 0) {
        clearInterval(timer);
        secondsLeftRef.current = 0;
        setSecondsLeft(0);
        onCloseRef.current();
        return;
      }

      secondsLeftRef.current = nextSeconds;
      setSecondsLeft(nextSeconds);

      if (warningThreshold > 0 && nextSeconds <= warningThreshold && !hasWarnedRef.current) {
        hasWarnedRef.current = true;
        setStatusMessage(
          `Recovery phrase will auto-hide in ${nextSeconds} seconds. Extend or pause the timer if you need more time.`,
        );
      }
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [autoHideSeconds, isPaused, isTimerDisabled, warningThreshold]);

  const handleExtend = () => {
    if (isTimerDisabled) return;
    const nextSeconds = secondsLeftRef.current + RECOVERY_PHRASE_EXTEND_SECONDS;
    secondsLeftRef.current = nextSeconds;
    setSecondsLeft(nextSeconds);
    if (nextSeconds > warningThreshold) {
      hasWarnedRef.current = false;
    }
    setStatusMessage(
      isPaused
        ? `Auto-hide timer extended by ${RECOVERY_PHRASE_EXTEND_SECONDS} seconds. ${nextSeconds} seconds remaining (paused).`
        : `Auto-hide timer extended by ${RECOVERY_PHRASE_EXTEND_SECONDS} seconds. ${nextSeconds} seconds remaining.`,
    );
  };

  const handleTogglePause = () => {
    if (isTimerDisabled) return;
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    setStatusMessage(
      nextPaused
        ? `Auto-hide timer paused with ${secondsLeftRef.current} seconds remaining.`
        : `Auto-hide timer resumed with ${secondsLeftRef.current} seconds remaining.`,
    );
  };

  const isWarningActive =
    !isTimerDisabled &&
    !isPaused &&
    warningThreshold > 0 &&
    secondsLeft > 0 &&
    secondsLeft <= warningThreshold;

  const countdownLabel = isTimerDisabled
    ? "Auto-hide off"
    : isPaused
      ? `Auto-hide paused (${secondsLeft}s left)`
      : `Auto-hides in ${secondsLeft}s`;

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

          <RecoveryPhraseGrid
            mnemonic={mnemonic}
            testId="recovery-phrase-grid"
            copyLabel="Copy phrase"
            copiedNotice="Recovery phrase copied."
            announceNotice={announceNotice}
            responsiveMode="dialog"
            leadingActions={
              <div className="flex flex-wrap items-center gap-2">
                <span
                  role="timer"
                  data-testid="recovery-phrase-countdown"
                  data-warning={isWarningActive ? "true" : "false"}
                  className={`inline-flex items-center gap-1.5 rounded-full border bg-well px-3 py-1 text-xs tabular-nums ${
                    isWarningActive
                      ? "border-caution/60 font-semibold text-caution"
                      : "border-transparent font-medium text-muted"
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0 text-caution" aria-hidden="true" />
                  {countdownLabel}
                </span>
                {!isTimerDisabled ? (
                  <>
                    <button
                      type="button"
                      data-testid="recovery-phrase-extend-btn"
                      onClick={handleExtend}
                      className={fluidButtonClassName(
                        "sm",
                        "gap-1 rounded-full bg-well px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
                      )}
                    >
                      <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Extend +60s
                    </button>
                    <button
                      type="button"
                      data-testid="recovery-phrase-pause-btn"
                      aria-pressed={isPaused}
                      onClick={handleTogglePause}
                      className={fluidButtonClassName(
                        "sm",
                        `gap-1 rounded-full px-3 text-xs font-semibold transition-colors duration-150 ${
                          isPaused
                            ? "bg-secondary-container text-on-secondary-container hover:opacity-90"
                            : "bg-well text-ink hover:bg-container-high"
                        }`,
                      )}
                    >
                      {isPaused ? (
                        <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Pause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      {isPaused ? "Resume timer" : "Pause timer"}
                    </button>
                  </>
                ) : null}
              </div>
            }
          />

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

      <StatusMessage
        politeness="polite"
        data-testid="recovery-phrase-timer-status"
        className="sr-only"
      >
        {statusMessage}
      </StatusMessage>
    </AccessibleDialog>
  );
}
