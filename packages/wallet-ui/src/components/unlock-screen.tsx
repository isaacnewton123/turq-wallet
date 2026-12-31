"use client";

import { AlertTriangle, KeyRound, Maximize2, Trash2, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useLiveAnnouncer } from "../context/live-announcer";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../context/wallet-context";
import { AccessibleDialog } from "./accessible-dialog";
import { AddressPill } from "./address-pill";
import { BrandLogo } from "./brand-logo";
import { CompactCheckbox, CompactTextButton } from "./compact-target";
import { fluidButtonClassName } from "./fluid-button";
import { PasswordInput } from "./password-input";
import { StatusBanner } from "./status-banner";
import { ThemeToggle } from "./theme-toggle";

export function UnlockScreen() {
  const { extension, services } = usePlatformServices();
  const { surface, isCompact, identity } = useWalletAuth();
  const { unlock, wipeVault } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();
  const [passphrase, setPassphrase] = useState("");
  const [passphraseDirty, setPassphraseDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetAck, setResetAck] = useState(false);
  const [resetAckError, setResetAckError] = useState<string | null>(null);
  const errorId = useId();
  const resetTitleId = useId();
  const resetDescId = useId();
  const resetAckErrorId = useId();
  const passphraseRef = useRef<HTMLInputElement>(null);
  const resetTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const cancelResetBtnRef = useRef<HTMLButtonElement>(null);
  const resetAckRef = useRef<HTMLInputElement>(null);

  const handleUnlock = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (!passphrase) {
      const message = "Enter your password to unlock your wallet.";
      setErrorMsg(message);
      announceLive("assertive", message);
      passphraseRef.current?.focus();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await unlock(passphrase);
      setPassphrase("");
    } catch (err) {
      const message = services.formatActionableError(err);
      setErrorMsg(message);
      announceLive("assertive", message);
      passphraseRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const handleCloseResetModal = () => {
    if (busy) return;
    setConfirmReset(false);
    setResetAck(false);
    setResetAckError(null);
  };

  const handleWipe = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (!resetAck) {
      setResetAckError(
        "Confirm that you have your 24-word recovery phrase before resetting this wallet.",
      );
      resetAckRef.current?.focus();
      return;
    }
    setResetAckError(null);
    setBusy(true);
    try {
      await wipeVault();
      setConfirmReset(false);
      setResetAck(false);
    } finally {
      setBusy(false);
    }
  };

  const showOpenFullView = Boolean(extension?.openFullTab && surface !== "tab");

  return (
    <div
      className={`flex flex-col bg-surface text-ink ${
        surface === "popup" ? "h-[600px] overflow-y-auto turq-scroll" : "min-h-dvh"
      }`}
    >
      <header className="mx-auto flex min-h-14 w-full max-w-[1040px] shrink-0 items-center justify-between px-4 py-1.5 sm:min-h-16 sm:px-6 sm:py-2">
        <BrandLogo size={isCompact ? 24 : 26} />
        <div className="flex items-center gap-2">
          {showOpenFullView && (
            <button
              type="button"
              onClick={() => void extension?.openFullTab?.("/")}
              aria-label="Open in full tab"
              title="Open in full tab"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main
        id="main-workspace"
        tabIndex={-1}
        className="@container/wallet flex flex-1 items-center justify-center px-4 py-4 sm:px-6 sm:py-8"
      >
        <article className="surface-sheet w-full max-w-[420px] min-w-0 overflow-clip p-5 @sm/wallet:p-7 @md/wallet:p-9">
          <header className="flex flex-col items-center space-y-2 text-center @sm/wallet:space-y-2.5">
            <h1 className="text-xl font-semibold text-ink @sm/wallet:text-2xl">Welcome back</h1>
            <p className="text-xs text-muted @sm/wallet:text-sm">
              Enter your password to unlock Turq
            </p>
          </header>

          {identity?.c_address && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-well px-3.5 py-2.5 text-xs @sm/wallet:mt-6 @sm/wallet:px-4">
              <span className="font-medium text-muted">Main Wallet</span>
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            </div>
          )}

          <form
            noValidate
            onSubmit={(e) => void handleUnlock(e)}
            className="mt-4 space-y-3.5 @sm/wallet:mt-5 @sm/wallet:space-y-4"
          >
            <div>
              <label htmlFor="unlock-passphrase" className="block text-xs font-medium text-ink">
                Password
              </label>
              <PasswordInput
                ref={passphraseRef}
                id="unlock-passphrase"
                name="password"
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  setPassphraseDirty(true);
                  if (errorMsg) setErrorMsg(null);
                }}
                onBlur={() => {
                  if (passphraseDirty && !passphrase) {
                    setErrorMsg("Enter your password to unlock your wallet.");
                  }
                }}
                placeholder="Enter password"
                autoComplete="current-password"
                enterKeyHint="go"
                autoFocus
                required
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? errorId : undefined}
                wrapperClassName="mt-1.5"
                className={`w-full rounded-2xl border bg-well px-4 py-2.5 text-sm text-ink placeholder:text-muted @sm/wallet:py-3 ${
                  errorMsg ? "border-danger" : "border-input-border"
                }`}
              />
            </div>

            {errorMsg && (
              <div
                id={errorId}
                className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container wrap-anywhere @sm/wallet:p-3.5"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className={fluidButtonClassName(
                "xl",
                "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
              )}
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {busy ? "Unlocking…" : "Unlock wallet"}
            </button>
          </form>

          <div className="mt-5 border-t border-hairline pt-4 @sm/wallet:mt-6">
            <CompactTextButton
              ref={resetTriggerBtnRef}
              onClick={() => {
                setResetAck(false);
                setResetAckError(null);
                setConfirmReset(true);
              }}
              className="rounded-md text-left text-xs text-muted hover:text-danger"
            >
              Forgot password? Reset wallet on this device
            </CompactTextButton>
          </div>
        </article>
      </main>

      {confirmReset && (
        <AccessibleDialog
          modal={true}
          onClose={handleCloseResetModal}
          labelledBy={resetTitleId}
          describedBy={resetDescId}
          initialFocusRef={cancelResetBtnRef}
          testId="unlock-reset-modal"
          className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-md min-w-0 overflow-y-auto p-5 sm:w-[calc(100dvw-2rem)] sm:p-7"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-danger-container text-on-danger-container">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </div>
              <h2 id={resetTitleId} className="text-base font-semibold text-ink sm:text-lg">
                Reset wallet on this device?
              </h2>
            </div>
            <button
              type="button"
              onClick={handleCloseResetModal}
              disabled={busy}
              aria-label="Close reset wallet confirmation"
              className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink disabled:opacity-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <form noValidate onSubmit={(e) => void handleWipe(e)} className="mt-4 space-y-4">
            <div
              id={resetDescId}
              className="rounded-2xl border border-danger/35 bg-danger-container p-3.5 text-xs leading-relaxed text-on-danger-container"
            >
              <p className="font-semibold">
                Without your 24-word recovery phrase, your funds will be permanently lost.
              </p>
              <p className="mt-1">
                Resetting removes your encrypted wallet from this browser. Nobody at Turq can
                recover your password or restore your account without those 24 words.
              </p>
            </div>

            <div className="space-y-1">
              <CompactCheckbox
                ref={resetAckRef}
                id="unlock-reset-ack"
                checked={resetAck}
                required
                aria-invalid={Boolean(resetAckError)}
                aria-describedby={resetAckError ? resetAckErrorId : undefined}
                onChange={(e) => {
                  setResetAck(e.target.checked);
                  if (resetAckError) setResetAckError(null);
                }}
                labelClassName="text-xs text-ink"
              >
                I have my 24-word recovery phrase and understand my funds will be permanently lost
                without it.
              </CompactCheckbox>
              <StatusBanner
                tone="alert"
                id={resetAckErrorId}
                className="text-xs font-medium text-danger"
              >
                {resetAckError}
              </StatusBanner>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                ref={cancelResetBtnRef}
                type="button"
                onClick={handleCloseResetModal}
                disabled={busy}
                className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-full bg-danger px-4 py-2 text-xs font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? "Resetting…" : "Confirm reset"}
              </button>
            </div>
          </form>
        </AccessibleDialog>
      )}
    </div>
  );
}
