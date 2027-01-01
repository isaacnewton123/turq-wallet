"use client";

import { AlertTriangle, KeyRound, Trash2, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { AccessibleDialog } from "./accessible-dialog";
import { CompactCheckbox } from "./compact-target";
import { StatusBanner } from "./status-banner";

export interface ResetWalletModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  onViewRecoveryPhrase?: () => void;
  title?: string;
  confirmLabel?: string;
  busyLabel?: string;
  closeAriaLabel?: string;
  testId?: string;
  checkboxId?: string;
  confirmTestId?: string;
}

export function ResetWalletModal(props: ResetWalletModalProps) {
  if (!props.open) return null;

  return <ResetWalletDialog {...props} />;
}

function ResetWalletDialog({
  onClose,
  onConfirm,
  onViewRecoveryPhrase,
  title = "Reset wallet on this device?",
  confirmLabel = "Confirm reset",
  busyLabel = "Resetting…",
  closeAriaLabel = "Close reset wallet confirmation",
  testId = "reset-wallet-modal",
  checkboxId,
  confirmTestId = "confirm-wipe-vault-btn",
}: Omit<ResetWalletModalProps, "open">) {
  const [ack, setAck] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const titleId = useId();
  const descId = useId();
  const generatedCheckboxId = useId();
  const ackErrorId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const ackRef = useRef<HTMLInputElement>(null);

  const resolvedCheckboxId = checkboxId ?? generatedCheckboxId;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleViewRecoveryPhrase = () => {
    if (busy || !onViewRecoveryPhrase) return;
    onViewRecoveryPhrase();
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (!ack) {
      setAckError(
        "Confirm that you have your 24-word recovery phrase before resetting this wallet.",
      );
      ackRef.current?.focus();
      return;
    }
    setAckError(null);
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AccessibleDialog
      modal={true}
      dismissible={!busy}
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descId}
      initialFocusRef={cancelBtnRef}
      testId={testId}
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-md min-w-0 overflow-y-auto sm:w-[calc(100dvw-2rem)]"
    >
      <div className="p-5 @sm/dialog:p-7">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-danger-container text-on-danger-container">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <h1 id={titleId} className="text-base font-semibold text-ink @sm/dialog:text-lg">
              {title}
            </h1>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            aria-label={closeAriaLabel}
            className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div
            id={descId}
            className="rounded-2xl border border-danger/35 bg-danger-container p-3.5 text-xs leading-relaxed text-on-danger-container"
          >
            <p className="font-semibold">
              Without your 24-word recovery phrase, your funds will be permanently lost.
            </p>
            <p className="mt-1">
              Resetting removes your encrypted wallet from this browser. Nobody at Turq can recover
              your password or restore your account without those 24 words.
            </p>
          </div>

          {onViewRecoveryPhrase && (
            <div>
              <button
                type="button"
                onClick={handleViewRecoveryPhrase}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-well px-3.5 py-2 text-xs font-semibold text-primary transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                View recovery phrase
              </button>
            </div>
          )}

          <div className="space-y-1">
            <CompactCheckbox
              ref={ackRef}
              id={resolvedCheckboxId}
              checked={ack}
              required
              disabled={busy}
              aria-invalid={Boolean(ackError)}
              aria-describedby={ackError ? ackErrorId : undefined}
              onChange={(e) => {
                setAck(e.target.checked);
                if (ackError) setAckError(null);
              }}
              labelClassName="text-xs text-ink"
            >
              I have my 24-word recovery phrase and understand my funds will be permanently lost
              without it.
            </CompactCheckbox>
            <StatusBanner tone="alert" id={ackErrorId} className="text-xs font-medium text-danger">
              {ackError}
            </StatusBanner>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              ref={cancelBtnRef}
              type="button"
              autoFocus
              onClick={handleClose}
              disabled={busy}
              className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid={confirmTestId}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full bg-danger px-4 py-2 text-xs font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </AccessibleDialog>
  );
}
