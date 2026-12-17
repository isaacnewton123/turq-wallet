"use client";

import { KeyRound, Lock, Trash2 } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { AddressPill } from "@/components/address-pill";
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
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-4 py-12">
      <div className="rounded-2xl border border-hairline bg-slate-panel p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <Image
            src="/brand/dark-mode-logo.png"
            alt="Turq Wallet emblem"
            width={36}
            height={36}
            className="rounded-lg border border-turq/30"
          />
          <div>
            <h1 className="text-lg font-bold text-ink">Unlock Quantum Vault</h1>
            <p className="text-xs text-muted">
              Decrypt ML-DSA-65 seed inside local WASM Web Worker
            </p>
          </div>
        </div>

        {identity?.c_address && (
          <div className="mt-5 flex items-center justify-between rounded-lg border border-hairline bg-obsidian/70 px-3 py-2 text-xs">
            <span className="text-muted">Bound Account</span>
            <AddressPill address={identity.c_address} labelPrefix="Bound Smart Account" />
          </div>
        )}

        <form onSubmit={(e) => void handleUnlock(e)} className="mt-5 space-y-4">
          <div>
            <label htmlFor="unlock-passphrase" className="block text-sm font-medium text-ink">
              Vault Passphrase
            </label>
            <input
              id="unlock-passphrase"
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Enter passphrase…"
              autoComplete="current-password"
              autoFocus
              required
              className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2.5 text-sm text-ink placeholder:text-muted/60"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger"
            >
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !passphrase}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-turq px-4 py-2.5 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            {busy ? "Decrypting Vault…" : "Unlock Quantum Vault"}
          </button>
        </form>

        <div className="mt-6 border-t border-hairline pt-4">
          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-danger"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Forgot passphrase? Reset local browser vault
            </button>
          ) : (
            <div className="space-y-2.5 rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs">
              <p className="text-danger">
                Wiping the local IndexedDB vault clears encrypted keys on this device. You can restore anytime with your 24-word phrase.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleWipe()}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded bg-danger px-3 py-1.5 font-semibold text-obsidian"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Confirm Reset Local Vault
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="rounded border border-hairline bg-elevated px-3 py-1.5 text-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
