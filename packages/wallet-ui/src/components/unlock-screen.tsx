"use client";

import { KeyRound, Maximize2, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../context/wallet-context";
import { useFocusTransition } from "../lib/use-focus-transition";
import { AddressPill } from "./address-pill";
import { BrandLogo } from "./brand-logo";
import { CompactTextButton } from "./compact-target";
import { fluidButtonClassName } from "./fluid-button";
import { PasswordInput } from "./password-input";
import { ThemeToggle } from "./theme-toggle";

export function UnlockScreen() {
  const { extension, services } = usePlatformServices();
  const { surface, isCompact, identity } = useWalletAuth();
  const { unlock, wipeVault } = useWalletActions();
  const [passphrase, setPassphrase] = useState("");
  const [passphraseDirty, setPassphraseDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const errorId = useId();
  const passphraseRef = useRef<HTMLInputElement>(null);
  const resetTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const cancelResetBtnRef = useRef<HTMLButtonElement>(null);

  const { arm: armResetFocus } = useFocusTransition({
    transitionKey: confirmReset,
    requireArmed: true,
    resolveTarget: (confirming) =>
      confirming ? cancelResetBtnRef.current : resetTriggerBtnRef.current,
  });

  const handleUnlock = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (!passphrase) {
      setErrorMsg("Enter your password to unlock your wallet.");
      passphraseRef.current?.focus();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await unlock(passphrase);
      setPassphrase("");
    } catch (err) {
      setErrorMsg(services.formatActionableError(err));
      passphraseRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const handleWipe = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await wipeVault();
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
        <article className="surface-sheet w-full max-w-[420px] min-w-0 overflow-hidden p-5 @sm/wallet:p-7 @md/wallet:p-9">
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
                role="alert"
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
            {!confirmReset ? (
              <CompactTextButton
                ref={resetTriggerBtnRef}
                onClick={() => {
                  armResetFocus();
                  setConfirmReset(true);
                }}
                className="rounded-md text-left text-xs text-muted hover:text-danger"
              >
                Forgot password? Reset wallet on this device
              </CompactTextButton>
            ) : (
              <div className="space-y-3 rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container @sm/wallet:p-4">
                <p className="leading-relaxed">
                  This removes your wallet from this browser only. You can re-import anytime using
                  your 24-word recovery phrase.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleWipe()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-full bg-danger px-4 py-1.5 font-semibold text-on-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Confirm reset
                  </button>
                  <button
                    ref={cancelResetBtnRef}
                    type="button"
                    onClick={() => {
                      armResetFocus();
                      setConfirmReset(false);
                    }}
                    className="rounded-full bg-card px-4 py-1.5 font-medium text-ink"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </article>
      </main>
    </div>
  );
}
