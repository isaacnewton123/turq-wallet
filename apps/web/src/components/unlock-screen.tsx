"use client";

import { KeyRound, Trash2 } from "lucide-react";
import { useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { BrandLogo } from "@/components/brand-logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatActionableError } from "@/lib/api-client";
import { useWallet } from "@/context/wallet-context";

export function UnlockScreen() {
  const { identity, unlock, wipeVault } = useWallet();
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !passphrase) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await unlock(passphrase);
      setPassphrase("");
    } catch (err) {
      setErrorMsg(formatActionableError(err));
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
      <header className="flex h-16 items-center justify-between px-4 sm:px-6">
        <span className="text-xs font-semibold text-muted">Unlock Turq Wallet</span>
        <ThemeToggle />
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-8 sm:px-6">
        <article className="w-full max-w-[440px] rounded-xl border border-hairline bg-card p-6 sm:p-8">
          <header className="flex flex-col items-center space-y-2 text-center">
            <BrandLogo size={36} />
            <h1 className="pt-1 font-display text-2xl font-semibold text-ink">Welcome back</h1>
            <p className="text-sm text-muted">Enter your password to unlock Turq</p>
          </header>

          {identity?.c_address && (
            <div className="mt-5 flex items-center justify-between rounded-lg border border-hairline bg-well px-3.5 py-2.5 text-xs">
              <span className="font-medium text-muted">Main Wallet</span>
              <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
            </div>
          )}

          <form onSubmit={(e) => void handleUnlock(e)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="unlock-passphrase" className="block text-sm font-medium text-ink">
                Password
              </label>
              <input
                id="unlock-passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Enter password…"
                autoComplete="current-password"
                autoFocus
                required
                className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !passphrase}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {busy ? "Unlocking…" : "Unlock wallet"}
            </button>
          </form>

          <div className="mt-6 border-t border-hairline pt-4">
            {!confirmReset ? (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="text-xs text-muted transition-colors duration-100 hover:text-danger"
              >
                Forgot password? Reset wallet on this device
              </button>
            ) : (
              <div className="space-y-2.5 rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container">
                <p>
                  This removes your wallet from this browser only. You can re-import anytime using your 24-word recovery phrase.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleWipe()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-danger px-3 py-1.5 font-semibold text-on-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Confirm reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="rounded-lg border border-hairline bg-card px-3 py-1.5 font-medium text-ink"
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
