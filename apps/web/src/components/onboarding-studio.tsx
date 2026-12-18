"use client";

import { ArrowLeft, Check, CheckCircle2, Copy, KeyRound, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { BrandLogo } from "@/components/brand-logo";
import { TechDetails } from "@/components/tech-details";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { STELLAR_TESTNET_PASSPHRASE, truncateStrKey } from "@/lib/stroops";
import type { PublicWalletIdentity } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

type FlowMode = "create" | "import";

export function OnboardingStudio() {
  const {
    identity,
    factoryContractId,
    onboardingCompletePending,
    refreshHealth,
    createOrRestoreAndDeploy,
    finishOnboarding,
  } = useWallet();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [flow, setFlow] = useState<FlowMode>("create");

  const [generatedMnemonic, setGeneratedMnemonic] = useState("");
  const [restorePhrase, setRestorePhrase] = useState("");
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

  const effectiveStep: 1 | 2 | 3 | 4 = onboardingCompletePending ? 4 : step;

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

  const activeMnemonic = useMemo(
    () => (flow === "create" ? generatedMnemonic : restorePhrase.trim().replace(/\s+/g, " ")),
    [flow, generatedMnemonic, restorePhrase],
  );

  const generatedWords = useMemo(
    () => (generatedMnemonic ? generatedMnemonic.split(/\s+/) : []),
    [generatedMnemonic],
  );

  const importWordCount = useMemo(
    () => (restorePhrase.trim() ? restorePhrase.trim().split(/\s+/).filter(Boolean).length : 0),
    [restorePhrase],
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

  const preview =
    valid24AndFactory && previewState?.key === previewKey ? previewState.identity : null;
  const previewError =
    valid24AndFactory && previewState?.key === previewKey ? previewState.error : null;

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

  const handlePasswordContinue = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (passphrase.length < 8) {
      setErrorMsg("Choose a password with at least 8 characters.");
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setErrorMsg("Your passwords do not match yet.");
      return;
    }
    if (flow === "create") {
      setStep(3);
    } else {
      void handleFinalDeploy();
    }
  };

  const handleImportPhraseContinue = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (importWordCount !== 24) {
      setErrorMsg(`Enter all 24 recovery words (${importWordCount} entered so far).`);
      return;
    }
    if (previewError) {
      setErrorMsg(previewError);
      return;
    }
    setStep(3);
  };

  const handleFinalDeploy = async () => {
    if (busy) return;
    setErrorMsg(null);

    if (flow === "create" && !backedUp) {
      setErrorMsg("Confirm you saved your 24-word recovery phrase before creating your wallet.");
      return;
    }
    const wordCount = activeMnemonic.split(/\s+/).filter(Boolean).length;
    if (wordCount !== 24) {
      setErrorMsg(`Expected 24 recovery words (found ${wordCount}).`);
      return;
    }
    if (passphrase.length < 8 || passphrase !== confirmPassphrase) {
      setErrorMsg("Check your password before continuing.");
      return;
    }

    setBusy(true);
    try {
      await createOrRestoreAndDeploy({
        mnemonicPhrase: activeMnemonic,
        passphrase,
        holdReadyStep: true,
      });
      setStep(4);
    } catch (err) {
      setErrorMsg(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  const startFlow = (nextFlow: FlowMode) => {
    setFlow(nextFlow);
    setErrorMsg(null);
    setStep(2);
  };

  const goBack = () => {
    setErrorMsg(null);
    setStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3) : 1));
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      {/* Minimalist Top Bar (Stitch Setup Pattern) */}
      <header className="flex h-16 items-center justify-between px-4 sm:px-6">
        <span className="text-xs font-semibold text-muted">Set up Turq Wallet</span>
        <div className="flex items-center gap-2">
          <span className="rounded-full border border-hairline bg-container px-2.5 py-1 text-xs font-medium text-muted">
            Step {effectiveStep} of 4
          </span>
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-8 sm:px-6">
        <div className="w-full max-w-[520px] space-y-5">
          {/* Progress bar */}
          <div aria-hidden="true" className="grid grid-cols-4 gap-2">
            {[1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className={`h-1.5 rounded-full transition-colors duration-100 ${
                  idx <= effectiveStep ? "bg-primary" : "bg-hairline"
                }`}
              />
            ))}
          </div>

          <article className="rounded-xl border border-hairline bg-card p-6 sm:p-8">
            {effectiveStep === 1 && (
              <div className="space-y-6">
                <header className="flex flex-col items-center space-y-2.5 text-center">
                  <BrandLogo size={36} subtitle="QUANTUM" />
                  <h1 className="pt-1 font-display text-2xl font-semibold tracking-tight text-ink">
                    Your quantum-safe Stellar wallet
                  </h1>
                  <p className="text-sm leading-relaxed text-muted">
                    Send tokens, explore Stellar apps, and set safe spending rules for AI assistants. Your keys never leave this device.
                  </p>
                </header>

                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => startFlow("create")}
                    className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
                  >
                    Create a new wallet
                  </button>
                  <button
                    type="button"
                    onClick={() => startFlow("import")}
                    className="w-full rounded-lg border border-hairline bg-well px-5 py-3 text-sm font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
                  >
                    I already have a recovery phrase
                  </button>
                </div>

                <TechDetails label="How Turq protects your funds">
                  <p className="leading-relaxed">
                    Your 24-word recovery phrase stays encrypted inside this browser with Argon2id and AES-256-GCM, and your account signs transactions with post-quantum FIPS 204 ML-DSA-65 on Stellar Protocol 30 (CAP-0087).
                  </p>
                </TechDetails>
              </div>
            )}

            {/* Create Path Step 2 OR Import Path Step 3: Create Password */}
            {((flow === "create" && effectiveStep === 2) ||
              (flow === "import" && effectiveStep === 3)) && (
              <form onSubmit={handlePasswordContinue} className="space-y-5">
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-100 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="font-display text-xl font-semibold text-ink">
                    {flow === "create" ? "Create a password" : "Create a password for this device"}
                  </h1>
                  <p className="mt-1 text-sm text-muted">
                    This locks your wallet on this browser so nobody else using your device can open it.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="onboard-password" className="block text-sm font-medium text-ink">
                      Password
                    </label>
                    <input
                      id="onboard-password"
                      type="password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="At least 8 characters…"
                      autoComplete="new-password"
                      required
                      className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/60"
                    />
                  </div>
                  <div>
                    <label htmlFor="onboard-password-confirm" className="block text-sm font-medium text-ink">
                      Confirm password
                    </label>
                    <input
                      id="onboard-password-confirm"
                      type="password"
                      value={confirmPassphrase}
                      onChange={(e) => setConfirmPassphrase(e.target.value)}
                      placeholder="Re-enter your password…"
                      autoComplete="new-password"
                      required
                      className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/60"
                    />
                  </div>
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
                  disabled={busy}
                  className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
                >
                  {flow === "create"
                    ? "Continue"
                    : busy
                      ? "Restoring your wallet…"
                      : "Import wallet"}
                </button>
              </form>
            )}

            {/* Create Path Step 3: Save 24-Word Phrase */}
            {flow === "create" && effectiveStep === 3 && (
              <div className="space-y-5">
                <button
                  type="button"
                  onClick={goBack}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-100 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="font-display text-xl font-semibold text-ink">
                    Save your recovery phrase
                  </h1>
                  <p className="mt-1 text-sm text-muted">
                    Write these 24 words down somewhere safe. Nobody at Turq can reset or recover them if lost.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
                  >
                    {copiedPhrase ? (
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    )}
                    {copiedPhrase ? "Copied" : "Copy phrase"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadNewMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-100 hover:bg-container-high"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    New phrase
                  </button>
                </div>

                <div
                  data-testid="mnemonic-grid"
                  className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
                >
                  {generatedWords.map((word, idx) => (
                    <div
                      key={`${idx}-${word}`}
                      className="flex items-center gap-1.5 rounded-lg border border-hairline bg-well px-2.5 py-1.5 font-mono text-xs"
                      translate="no"
                    >
                      <span className="text-[11px] text-muted">{idx + 1}.</span>
                      <span className="truncate font-medium text-ink">{word}</span>
                    </div>
                  ))}
                </div>

                <label
                  htmlFor="confirm-mnemonic-backup"
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-hairline bg-well p-3 text-xs text-ink"
                >
                  <input
                    id="confirm-mnemonic-backup"
                    type="checkbox"
                    checked={backedUp}
                    onChange={(e) => setBackedUp(e.target.checked)}
                    className="h-4 w-4 accent-[var(--primary)]"
                  />
                  <span>I saved my 24-word recovery phrase in a safe place</span>
                </label>

                <TechDetails label="View technical details">
                  {preview ? (
                    <div className="space-y-1.5">
                      <p>
                        <span className="text-ink">Account address:</span>{" "}
                        <code
                          data-testid="preview-c-address"
                          className="break-all font-mono text-primary"
                          translate="no"
                        >
                          {preview.c_address}
                        </code>
                      </p>
                      <p>
                        <span className="text-ink">Post-quantum key fingerprint:</span>{" "}
                        <code className="font-mono" translate="no">
                          {truncateStrKey(preview.public_key_sha256_hex, 10, 10)}
                        </code>
                      </p>
                    </div>
                  ) : (
                    <p>{previewError ?? "Connecting to Testnet server to compute wallet preview…"}</p>
                  )}
                </TechDetails>

                {errorMsg && (
                  <div
                    role="alert"
                    className="rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleFinalDeploy()}
                  disabled={busy}
                  className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? "Setting up your wallet…" : "Create wallet"}
                </button>
              </div>
            )}

            {/* Import Path Step 2: Paste 24 Words */}
            {flow === "import" && effectiveStep === 2 && (
              <form onSubmit={handleImportPhraseContinue} className="space-y-5">
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-100 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="font-display text-xl font-semibold text-ink">Import your wallet</h1>
                  <p className="mt-1 text-sm text-muted">
                    Enter your 24-word recovery phrase separated by spaces. Your existing Stellar balance and settings will load automatically.
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="restore-mnemonic-input" className="text-sm font-medium text-ink">
                      24-word recovery phrase
                    </label>
                    <span className="font-mono text-xs text-muted">{importWordCount} / 24 words</span>
                  </div>
                  <textarea
                    id="restore-mnemonic-input"
                    rows={4}
                    value={restorePhrase}
                    onChange={(e) => setRestorePhrase(e.target.value)}
                    placeholder="Paste or type your 24 words…"
                    spellCheck={false}
                    autoComplete="off"
                    className="mt-1.5 w-full rounded-lg border border-hairline bg-well p-3 font-mono text-sm text-ink placeholder:text-muted/60"
                  />
                </div>

                <TechDetails label="View technical details">
                  {preview ? (
                    <p>
                      <span className="text-ink">Matched wallet address:</span>{" "}
                      <code
                        data-testid="preview-c-address"
                        className="break-all font-mono text-primary"
                        translate="no"
                      >
                        {preview.c_address}
                      </code>
                    </p>
                  ) : (
                    <p>{previewError ?? "Enter all 24 valid words to verify the matching wallet address."}</p>
                  )}
                </TechDetails>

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
                  className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
                >
                  Continue
                </button>
              </form>
            )}

            {/* Step 4: Ready */}
            {effectiveStep === 4 && identity && (
              <div className="space-y-6 text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-hairline bg-secondary-container text-on-secondary-container">
                  {flow === "import" ? (
                    <KeyRound className="h-7 w-7" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-7 w-7" aria-hidden="true" />
                  )}
                </div>

                <div>
                  <h1 className="font-display text-2xl font-semibold text-ink">
                    {flow === "import" ? "Wallet restored" : "Your wallet is ready"}
                  </h1>
                  <p className="mt-1.5 text-sm text-muted">
                    {flow === "import"
                      ? "Your account and balances have been restored to this device."
                      : "You can now receive tokens, try free Testnet XLM, and explore apps."}
                  </p>
                </div>

                <div className="rounded-lg border border-hairline bg-well p-4 text-left">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-muted">Your wallet address</span>
                    <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
                  </div>
                  <p
                    data-testid="ready-c-address"
                    className="mt-2 break-all font-mono text-xs text-ink"
                    translate="no"
                  >
                    {identity.c_address}
                  </p>
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    data-testid="open-wallet-btn"
                    onClick={() => finishOnboarding({ startTour: flow === "create" })}
                    className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
                  >
                    Open wallet
                  </button>
                  {flow === "create" && (
                    <button
                      type="button"
                      onClick={() => finishOnboarding({ startTour: false })}
                      className="w-full rounded-lg py-2 text-xs font-semibold text-muted transition-colors duration-100 hover:text-ink"
                    >
                      Skip welcome tour
                    </button>
                  )}
                </div>
              </div>
            )}
          </article>
        </div>
      </main>
    </div>
  );
}
