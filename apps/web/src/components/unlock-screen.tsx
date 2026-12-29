"use client";

import { KeyRound, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { BrandLogo } from "@/components/brand-logo";
import { CompactTextButton } from "@/components/compact-target";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatActionableError } from "@/lib/api-client";
import { useWallet } from "@/context/wallet-context";

export function UnlockScreen() {
  const { identity, unlock, wipeVault } = useWallet();
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const errorId = useId();
  const passphraseInputRef = useRef<HTMLInputElement>(null);

  const handleUnlock = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !passphrase) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await unlock(passphrase);
      setPassphrase("");
    } catch (err) {
      setErrorMsg(formatActionableError(err));
      passphraseInputRef.current?.focus();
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

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      <header className="mx-auto flex h-16 w-full max-w-[1040px] items-center justify-between px-4 sm:px-6">
        <BrandLogo size={26} />
        <ThemeToggle />
      </header>

      <main
        id="main-workspace"
        tabIndex={-1}
        className="flex flex-1 items-center justify-center px-4 py-8 sm:px-6"
      >
        <article className="surface-sheet w-full max-w-[420px] min-w-0 overflow-hidden p-7 sm:p-9">
          <header className="flex flex-col items-center space-y-2.5 text-center">
            <BrandLogo size={38} />
            <h1 className="pt-1 text-2xl font-semibold text-ink">Welcome back</h1>
            <p className="text-sm text-muted">Enter your password to unlock Turq</p>
          </header>

          {identity?.c_address && (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-well px-4 py-2.5 text-xs">
              <span className="font-medium text-muted">Main Wallet</span>
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            </div>
          )}

          <form onSubmit={(e) => void handleUnlock(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="unlock-passphrase" className="block text-xs font-medium text-ink">
                Password
              </label>
              <input
                ref={passphraseInputRef}
                id="unlock-passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="Enter password"
                autoComplete="current-password"
                autoFocus
                required
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? errorId : undefined}
                className={`mt-1.5 w-full rounded-2xl border bg-well px-4 py-3 text-sm text-ink placeholder:text-muted ${
                  errorMsg ? "border-danger" : "border-input-border"
                }`}
              />
            </div>

            {errorMsg && (
              <div
                id={errorId}
                role="alert"
                className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !passphrase}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {busy ? "Unlocking…" : "Unlock wallet"}
            </button>
          </form>

          <div className="mt-6 border-t border-hairline pt-4">
            {!confirmReset ? (
              <CompactTextButton
                onClick={() => setConfirmReset(true)}
                className="rounded-md text-left text-xs text-muted hover:text-danger"
              >
                Forgot password? Reset wallet on this device
              </CompactTextButton>
            ) : (
              <div className="space-y-3 rounded-2xl border border-danger/30 bg-danger-container p-4 text-xs text-on-danger-container">
                <p className="leading-relaxed">
                  This removes your wallet from this browser only. You can re-import anytime using your 24-word recovery phrase.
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
                    type="button"
                    onClick={() => setConfirmReset(false)}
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
