"use client";

import { Check, Copy, KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { STELLAR_TESTNET_PASSPHRASE, truncateStrKey } from "@/lib/stroops";
import type { PublicWalletIdentity } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

type TabMode = "create" | "restore";

export function OnboardingStudio() {
  const { factoryContractId, refreshHealth, createOrRestoreAndDeploy } = useWallet();

  const [tab, setTab] = useState<TabMode>("create");
  const [generatedMnemonic, setGeneratedMnemonic] = useState<string>("");
  const [restorePhrase, setRestorePhrase] = useState<string>("");
  const [backedUp, setBackedUp] = useState(false);
  const [copiedPhrase, setCopiedPhrase] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [previewState, setPreviewState] = useState<{
    key: string;
    identity: PublicWalletIdentity | null;
    error: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadNewMnemonic = async () => {
    setErrorMsg(null);
    setBackedUp(false);
    try {
      const phrase = await cryptoWorker.generateMnemonic();
      setGeneratedMnemonic(phrase);
    } catch (err) {
      setErrorMsg(formatActionableError(err));
    }
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const phrase = await cryptoWorker.generateMnemonic();
        if (active) setGeneratedMnemonic(phrase);
      } catch (err) {
        if (active) setErrorMsg(formatActionableError(err));
      }
      await refreshHealth();
    })();
    return () => {
      active = false;
    };
  }, [refreshHealth]);

  const activeMnemonic = useMemo(
    () => (tab === "create" ? generatedMnemonic : restorePhrase.trim().replace(/\s+/g, " ")),
    [generatedMnemonic, restorePhrase, tab],
  );

  const activeWords = useMemo(
    () => (generatedMnemonic ? generatedMnemonic.split(/\s+/) : []),
    [generatedMnemonic],
  );

  const previewKey = `${factoryContractId ?? ""}::${activeMnemonic}`;
  const valid24AndFactory =
    Boolean(factoryContractId) && activeMnemonic.split(/\s+/).filter(Boolean).length === 24;

  useEffect(() => {
    if (!valid24AndFactory || !factoryContractId) {
      return;
    }

    let cancelled = false;
    void cryptoWorker
      .previewIdentity(activeMnemonic, factoryContractId, STELLAR_TESTNET_PASSPHRASE)
      .then((id) => {
        if (!cancelled) {
          setPreviewState({ key: previewKey, identity: id, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewState({ key: previewKey, identity: null, error: formatActionableError(err) });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeMnemonic, factoryContractId, previewKey, valid24AndFactory]);

  const preview = valid24AndFactory && previewState?.key === previewKey ? previewState.identity : null;
  const previewError = valid24AndFactory && previewState?.key === previewKey ? previewState.error : null;

  const handleCopyMnemonic = async () => {
    if (!generatedMnemonic) return;
    try {
      await navigator.clipboard.writeText(generatedMnemonic);
      setCopiedPhrase(true);
      setTimeout(() => setCopiedPhrase(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg(null);

    if (tab === "create" && !backedUp) {
      setErrorMsg("Confirm offline backup of your 24-word recovery phrase before continuing.");
      return;
    }
    const wordCount = activeMnemonic.split(/\s+/).filter(Boolean).length;
    if (wordCount !== 24) {
      setErrorMsg(`Expected exactly 24 BIP-39 words (got ${wordCount}).`);
      return;
    }
    if (passphrase.length < 8) {
      setErrorMsg("Vault encryption passphrase must be at least 8 characters.");
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setErrorMsg("Passphrase confirmation does not match.");
      return;
    }

    setBusy(true);
    try {
      await createOrRestoreAndDeploy({
        mnemonicPhrase: activeMnemonic,
        passphrase,
      });
    } catch (err) {
      setErrorMsg(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-4xl flex-col justify-center px-4 py-10">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Image
            src="/brand/dark-mode-logo.png"
            alt="Turq Wallet emblem"
            width={40}
            height={40}
            className="rounded-lg border border-turq/30"
          />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-ink">
              Turq Post-Quantum Wallet
            </h1>
            <p className="text-sm text-muted">
              Client-Side NIST FIPS 204 ML-DSA-65 Custody · Stellar Protocol 30 (CAP-0087)
            </p>
          </div>
        </div>
        <span className="rounded-full border border-turq/40 bg-turq/10 px-3 py-1 font-mono text-xs text-turq">
          Zero Server Key Custody
        </span>
      </div>

      <div className="rounded-2xl border border-hairline bg-slate-panel p-6 shadow-xl sm:p-8">
        <div
          role="tablist"
          aria-label="Wallet onboarding mode"
          className="inline-flex rounded-lg border border-hairline bg-obsidian p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "create"}
            onClick={() => {
              setTab("create");
              setErrorMsg(null);
            }}
            className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
              tab === "create"
                ? "bg-elevated text-turq"
                : "text-muted hover:text-ink"
            }`}
          >
            Create Quantum Wallet
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "restore"}
            onClick={() => {
              setTab("restore");
              setErrorMsg(null);
            }}
            className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
              tab === "restore"
                ? "bg-elevated text-turq"
                : "text-muted hover:text-ink"
            }`}
          >
            Restore with 24 Words
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-6">
          {tab === "create" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Your 24-Word Post-Quantum Recovery Phrase
                  </h2>
                  <p className="text-xs text-muted">
                    Generated strictly inside your browser WASM worker. Never transmitted to any server.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-turq/60"
                  >
                    {copiedPhrase ? (
                      <Check className="h-3.5 w-3.5 text-turq" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    )}
                    {copiedPhrase ? "Copied" : "Copy Phrase"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadNewMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-turq/60"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    Regenerate
                  </button>
                </div>
              </div>

              <div
                data-testid="mnemonic-grid"
                className="grid grid-cols-2 gap-2.5 rounded-xl border border-hairline bg-obsidian/80 p-4 sm:grid-cols-4 md:grid-cols-6"
              >
                {activeWords.map((word, idx) => (
                  <div
                    key={`${idx}-${word}`}
                    className="flex items-center gap-2 rounded-md border border-hairline bg-elevated/70 px-2.5 py-1.5 font-mono text-xs"
                    translate="no"
                  >
                    <span className="w-5 text-right text-[11px] text-muted">{idx + 1}.</span>
                    <span className="font-medium text-ink">{word}</span>
                  </div>
                ))}
              </div>

              <label
                htmlFor="confirm-mnemonic-backup"
                className="flex cursor-pointer items-center gap-2.5 text-xs text-ink"
              >
                <input
                  id="confirm-mnemonic-backup"
                  type="checkbox"
                  checked={backedUp}
                  onChange={(e) => setBackedUp(e.target.checked)}
                  className="h-4 w-4 accent-[#14D8C4]"
                />
                <span>
                  I have backed up my 24-word recovery phrase offline and understand Turq Server cannot recover it.
                </span>
              </label>
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor="restore-mnemonic-input" className="block text-sm font-medium text-ink">
                Enter 24-Word BIP-39 Recovery Phrase
              </label>
              <textarea
                id="restore-mnemonic-input"
                rows={4}
                value={restorePhrase}
                onChange={(e) => setRestorePhrase(e.target.value)}
                placeholder="word1 word2 word3 … word24"
                spellCheck={false}
                autoComplete="off"
                className="w-full rounded-xl border border-hairline bg-obsidian p-3 font-mono text-sm text-ink placeholder:text-muted/60"
              />
              <p className="text-xs text-muted">
                Restoring deterministically re-derives your identical ML-DSA-65 keypair and{" "}
                <code className="font-mono text-turq">C…</code> Smart Account via HKDF-SHA256.
              </p>
            </div>
          )}

          <div className="rounded-xl border border-hairline bg-elevated/50 p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-ink">
              <span className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-turq" aria-hidden="true" />
                Deterministic Counterfactual Identity Preview
              </span>
              <span className="font-mono text-muted">1,952 B ML-DSA-65 PK</span>
            </div>
            {preview ? (
              <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-muted">Predicted Smart Account (C…)</span>
                  <p
                    data-testid="preview-c-address"
                    className="mt-0.5 break-all font-mono text-turq"
                    translate="no"
                  >
                    {preview.c_address}
                  </p>
                </div>
                <div>
                  <span className="text-muted">Verifying Key SHA-256 Fingerprint</span>
                  <p className="mt-0.5 font-mono text-ink" translate="no">
                    {truncateStrKey(preview.public_key_sha256_hex, 12, 12)}
                  </p>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted">
                {previewError
                  ? previewError
                  : factoryContractId
                    ? "Enter all 24 valid BIP-39 words to preview your deterministic C… Smart Account."
                    : "Waiting for turq-server health endpoint to resolve TurqFactory…"}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="vault-passphrase" className="block text-sm font-medium text-ink">
                Local Vault Passphrase (Argon2id)
              </label>
              <input
                id="vault-passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Minimum 8 characters…"
                autoComplete="new-password"
                required
                className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 text-sm text-ink placeholder:text-muted/60"
              />
            </div>
            <div>
              <label htmlFor="vault-passphrase-confirm" className="block text-sm font-medium text-ink">
                Confirm Passphrase
              </label>
              <input
                id="vault-passphrase-confirm"
                type="password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder="Re-enter passphrase…"
                autoComplete="new-password"
                required
                className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 text-sm text-ink placeholder:text-muted/60"
              />
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
            <p className="text-xs text-muted">
              Encrypted locally with Argon2id + AES-256-GCM in IndexedDB.
            </p>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2.5 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {busy
                ? "Deploying Smart Account…"
                : tab === "create"
                  ? "Deploy Smart Account on Testnet"
                  : "Restore Smart Account on Testnet"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
