import { ArrowLeft, Check, CheckCircle2, Copy, KeyRound, Maximize2, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { BrandLogo } from "@/components/brand-logo";
import { StatusBanner } from "@/components/status-banner";
import { ThemeToggle } from "@/components/theme-toggle";
import { useWallet } from "@/context/wallet-context";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  clearOnboardingDraft,
  openWalletInFullTab,
  readOnboardingDraft,
  saveOnboardingDraft,
} from "@/lib/extension-bridge";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core";
import type { PublicWalletIdentity } from "@turq/wallet-core";

type FlowMode = "create" | "import";

export function OnboardingStudio() {
  const {
    surface,
    isCompact,
    identity,
    factoryContractId,
    onboardingCompletePending,
    refreshHealth,
    createOrRestoreAndDeploy,
    finishOnboarding,
    announceNotice,
  } = useWallet();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [flow, setFlow] = useState<FlowMode>("create");
  const [draftHydrated, setDraftHydrated] = useState(false);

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
  const [errorTarget, setErrorTarget] = useState<
    "password" | "confirm" | "backup" | "restore" | null
  >(null);

  const passwordErrorId = useId();
  const backupErrorId = useId();
  const importErrorId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const backupCheckboxRef = useRef<HTMLInputElement>(null);
  const restoreTextareaRef = useRef<HTMLTextAreaElement>(null);

  const effectiveStep: 1 | 2 | 3 | 4 = onboardingCompletePending ? 4 : step;

  useEffect(() => {
    let active = true;
    void (async () => {
      const [draft] = await Promise.all([readOnboardingDraft(), refreshHealth()]);
      if (!active) return;

      if (draft) {
        setStep(draft.step);
        setFlow(draft.flow);
        setRestorePhrase(draft.restorePhrase ?? "");
        setBackedUp(Boolean(draft.backedUp));
        if (draft.generatedMnemonic) {
          setGeneratedMnemonic(draft.generatedMnemonic);
          setDraftHydrated(true);
          return;
        }
      }

      try {
        const phrase = await cryptoWorker.generateMnemonic();
        if (active) setGeneratedMnemonic(phrase);
      } catch (err) {
        if (active) setErrorMsg(formatActionableError(err));
      } finally {
        if (active) setDraftHydrated(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [refreshHealth]);

  useEffect(() => {
    if (!draftHydrated || effectiveStep === 4) return;
    void saveOnboardingDraft({
      step: effectiveStep as 1 | 2 | 3,
      flow,
      generatedMnemonic,
      restorePhrase,
      backedUp,
    });
  }, [backedUp, draftHydrated, effectiveStep, flow, generatedMnemonic, restorePhrase]);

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
      announceNotice("success", "Recovery phrase copied.", { durationMs: 2400 });
    } catch {
      // Ignore clipboard failures
    }
  };

  const handlePasswordContinue = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setErrorTarget(null);
    if (passphrase.length < 8) {
      setErrorMsg("Choose a password with at least 8 characters.");
      setErrorTarget("password");
      passwordRef.current?.focus();
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setErrorMsg("Your passwords do not match yet.");
      setErrorTarget("confirm");
      confirmPasswordRef.current?.focus();
      return;
    }
    if (flow === "create") {
      setStep(3);
    } else {
      void handleFinalDeploy();
    }
  };

  const handleImportPhraseContinue = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setErrorTarget(null);
    if (importWordCount !== 24) {
      setErrorMsg(`Enter all 24 recovery words (${importWordCount} entered so far).`);
      setErrorTarget("restore");
      restoreTextareaRef.current?.focus();
      return;
    }
    if (previewError) {
      setErrorMsg(previewError);
      setErrorTarget("restore");
      restoreTextareaRef.current?.focus();
      return;
    }
    setStep(3);
  };

  const handleFinalDeploy = async () => {
    if (busy) return;
    setErrorMsg(null);
    setErrorTarget(null);

    if (flow === "create" && !backedUp) {
      setErrorMsg("Confirm you saved your 24-word recovery phrase before creating your wallet.");
      setErrorTarget("backup");
      backupCheckboxRef.current?.focus();
      return;
    }
    const wordCount = activeMnemonic.split(/\s+/).filter(Boolean).length;
    if (wordCount !== 24) {
      setErrorMsg(`Expected 24 recovery words (found ${wordCount}).`);
      return;
    }
    if (passphrase.length < 8 || passphrase !== confirmPassphrase) {
      setErrorMsg("Check your password before continuing.");
      setErrorTarget("password");
      passwordRef.current?.focus();
      return;
    }

    setBusy(true);
    try {
      await createOrRestoreAndDeploy({
        mnemonicPhrase: activeMnemonic,
        passphrase,
        holdReadyStep: true,
      });
      await clearOnboardingDraft();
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
    setErrorTarget(null);
    setStep(2);
  };

  const goBack = () => {
    setErrorMsg(null);
    setErrorTarget(null);
    setStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3) : 1));
  };

  return (
    <div
      className={`flex flex-col bg-surface text-ink ${
        surface === "popup" ? "h-[600px] overflow-y-auto turq-scroll" : "min-h-screen"
      }`}
    >
      <header className="mx-auto flex h-14 w-full min-w-0 max-w-[1040px] shrink-0 items-center justify-between gap-2 px-4 sm:px-6">
        <BrandLogo size={24} />
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-full border border-hairline bg-well px-2.5 py-0.5 text-[11px] font-medium text-muted">
            Step {effectiveStep} of 4
          </span>
          {surface !== "tab" && (
            <button
              type="button"
              onClick={() => void openWalletInFullTab("/")}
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
        className="flex flex-1 items-center justify-center px-3.5 py-4 sm:px-6 sm:py-8"
      >
        <div className="w-full min-w-0 max-w-[500px] space-y-4">
          <div aria-hidden="true" className="grid grid-cols-4 gap-1.5 px-1">
            {[1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className={`h-1 rounded-full transition-colors duration-150 ${
                  idx <= effectiveStep ? "bg-primary" : "bg-hairline"
                }`}
              />
            ))}
          </div>

          <article
            className={`surface-sheet min-w-0 overflow-hidden ${isCompact ? "p-5" : "p-7 sm:p-9"}`}
          >
            {effectiveStep === 1 && (
              <div className="space-y-6">
                <header className="flex flex-col items-center space-y-2.5 text-center">
                  <BrandLogo size={38} />
                  <h1 className="pt-1 text-xl font-semibold tracking-tight text-ink sm:text-[26px]">
                    Your quantum-safe Stellar wallet
                  </h1>
                  <p className="max-w-sm text-xs leading-relaxed text-muted sm:text-sm">
                    Send tokens, connect to Stellar apps, and set safe spending rules for AI assistants. Your keys stay on this device.
                  </p>
                </header>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    data-testid="onboard-create-btn"
                    onClick={() => startFlow("create")}
                    className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                  >
                    Create a new wallet
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-import-btn"
                    onClick={() => startFlow("import")}
                    className="h-11 w-full rounded-full bg-well px-6 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                  >
                    I already have a recovery phrase
                  </button>
                </div>

                {surface === "popup" && (
                  <button
                    type="button"
                    onClick={() => void openWalletInFullTab("/")}
                    className="mx-auto flex items-center gap-1.5 text-xs font-medium text-muted transition-colors duration-150 hover:text-ink"
                  >
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Open setup in full tab</span>
                  </button>
                )}

                <p className="text-center text-xs text-muted">
                  Encrypted on this device. Testnet fees are sponsored.
                </p>
              </div>
            )}

            {((flow === "create" && effectiveStep === 2) ||
              (flow === "import" && effectiveStep === 3)) && (
              <form noValidate onSubmit={handlePasswordContinue} className="space-y-4">
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="text-lg font-semibold text-ink sm:text-xl">
                    {flow === "create" ? "Create a password" : "Create a password for this device"}
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted sm:text-sm">
                    This locks your wallet on this browser so nobody else using your device can open it.
                  </p>
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label htmlFor="onboard-password" className="block text-xs font-medium text-ink">
                      Password
                    </label>
                    <input
                      ref={passwordRef}
                      id="onboard-password"
                      type="password"
                      value={passphrase}
                      onChange={(e) => {
                        setPassphrase(e.target.value);
                        if (errorMsg) {
                          setErrorMsg(null);
                          setErrorTarget(null);
                        }
                      }}
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
                      required
                      aria-invalid={Boolean(errorMsg && errorTarget !== "confirm")}
                      aria-describedby={errorMsg ? passwordErrorId : undefined}
                      className={`mt-1.5 w-full rounded-2xl border bg-well px-4 py-2.5 text-sm text-ink placeholder:text-muted ${
                        errorMsg && errorTarget !== "confirm"
                          ? "border-danger"
                          : "border-input-border"
                      }`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="onboard-password-confirm"
                      className="block text-xs font-medium text-ink"
                    >
                      Confirm password
                    </label>
                    <input
                      ref={confirmPasswordRef}
                      id="onboard-password-confirm"
                      type="password"
                      value={confirmPassphrase}
                      onChange={(e) => {
                        setConfirmPassphrase(e.target.value);
                        if (errorMsg) {
                          setErrorMsg(null);
                          setErrorTarget(null);
                        }
                      }}
                      placeholder="Re-enter your password"
                      autoComplete="new-password"
                      required
                      aria-invalid={Boolean(errorMsg && errorTarget === "confirm")}
                      aria-describedby={errorMsg ? passwordErrorId : undefined}
                      className={`mt-1.5 w-full rounded-2xl border bg-well px-4 py-2.5 text-sm text-ink placeholder:text-muted ${
                        errorMsg && errorTarget === "confirm"
                          ? "border-danger"
                          : "border-input-border"
                      }`}
                    />
                  </div>
                </div>

                {errorMsg && (
                  <div
                    id={passwordErrorId}
                    role="alert"
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
                >
                  {flow === "create"
                    ? "Continue"
                    : busy
                      ? "Restoring your wallet…"
                      : "Import wallet"}
                </button>
              </form>
            )}

            {flow === "create" && effectiveStep === 3 && (
              <div className="space-y-4">
                <button
                  type="button"
                  onClick={goBack}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="text-lg font-semibold text-ink sm:text-xl">
                    Save your recovery phrase
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Write these 24 words down somewhere safe. Nobody at Turq can reset or recover them if lost.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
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
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    New phrase
                  </button>
                </div>

                <div
                  data-testid="mnemonic-grid"
                  className={`grid gap-1.5 ${isCompact ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-4"}`}
                >
                  {generatedWords.map((word, idx) => (
                    <div
                      key={`${idx}-${word}`}
                      className="flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-[11px]"
                      translate="no"
                    >
                      <span className="shrink-0 text-[10px] text-muted">{idx + 1}.</span>
                      <span className="min-w-0 truncate font-medium text-ink">{word}</span>
                    </div>
                  ))}
                </div>

                <label
                  htmlFor="confirm-mnemonic-backup"
                  className="flex cursor-pointer items-center gap-2.5 rounded-2xl bg-well p-3 text-xs text-ink"
                >
                  <input
                    ref={backupCheckboxRef}
                    id="confirm-mnemonic-backup"
                    type="checkbox"
                    checked={backedUp}
                    aria-invalid={Boolean(errorMsg && errorTarget === "backup")}
                    aria-describedby={errorMsg ? backupErrorId : undefined}
                    onChange={(e) => {
                      setBackedUp(e.target.checked);
                      if (errorMsg) {
                        setErrorMsg(null);
                        setErrorTarget(null);
                      }
                    }}
                    className="h-4 w-4 accent-[var(--primary)]"
                  />
                  <span>I saved my 24-word recovery phrase in a safe place</span>
                </label>

                {errorMsg && (
                  <div
                    id={backupErrorId}
                    role="alert"
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="button"
                  data-testid="onboard-final-create-btn"
                  onClick={() => void handleFinalDeploy()}
                  disabled={busy}
                  className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? "Setting up your wallet…" : "Create wallet"}
                </button>
              </div>
            )}

            {flow === "import" && effectiveStep === 2 && (
              <form noValidate onSubmit={handleImportPhraseContinue} className="space-y-4">
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>

                <div>
                  <h1 className="text-lg font-semibold text-ink sm:text-xl">Import your wallet</h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Enter your 24-word recovery phrase separated by spaces. Your existing Stellar balance and settings will load automatically.
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="restore-mnemonic-input" className="text-xs font-medium text-ink">
                      24-word recovery phrase
                    </label>
                    <span className="font-mono text-xs text-muted">{importWordCount} / 24 words</span>
                  </div>
                  <textarea
                    ref={restoreTextareaRef}
                    id="restore-mnemonic-input"
                    rows={4}
                    value={restorePhrase}
                    onChange={(e) => {
                      setRestorePhrase(e.target.value);
                      if (errorMsg) {
                        setErrorMsg(null);
                        setErrorTarget(null);
                      }
                    }}
                    placeholder="Paste or type your 24 words…"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={Boolean(errorMsg)}
                    aria-describedby={errorMsg ? importErrorId : undefined}
                    className={`mt-1.5 w-full rounded-2xl border bg-well p-3.5 font-mono text-xs text-ink placeholder:text-muted ${
                      errorMsg ? "border-danger" : "border-input-border"
                    }`}
                  />
                  <StatusBanner
                    tone="status"
                    className={preview || previewError ? "mt-2" : undefined}
                  >
                    {preview ? (
                      <p className="text-xs font-medium text-success">
                        ✓ Valid 24-word recovery phrase
                      </p>
                    ) : (
                      previewError && <p className="text-xs text-caution">{previewError}</p>
                    )}
                  </StatusBanner>
                </div>

                {errorMsg && (
                  <div
                    id={importErrorId}
                    role="alert"
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                >
                  Continue
                </button>
              </form>
            )}

            {effectiveStep === 4 && identity && (
              <div className="space-y-5 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
                  {flow === "import" ? (
                    <KeyRound className="h-6 w-6" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                  )}
                </div>

                <div>
                  <h1 className="text-xl font-semibold text-ink sm:text-2xl">
                    {flow === "import" ? "Wallet restored" : "Your wallet is ready"}
                  </h1>
                  <p className="mt-1 text-xs text-muted sm:text-sm">
                    {flow === "import"
                      ? "Your account and balances have been restored to this device."
                      : "You can now receive tokens, try free Testnet XLM, and connect to Stellar apps."}
                  </p>
                </div>

                <div className="min-w-0 rounded-2xl bg-well p-3.5 text-left">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted">Your wallet address</span>
                    <AddressPill address={identity.c_address} labelPrefix="Wallet address" />
                  </div>
                  <p
                    data-testid="ready-c-address"
                    className="mt-2 break-all font-mono text-[11px] leading-relaxed text-ink"
                    translate="no"
                  >
                    {identity.c_address}
                  </p>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    data-testid="open-wallet-btn"
                    onClick={() => finishOnboarding({ startTour: flow === "create" })}
                    className="h-11 w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                  >
                    Open wallet
                  </button>
                  {flow === "create" && (
                    <button
                      type="button"
                      onClick={() => finishOnboarding({ startTour: false })}
                      className="w-full rounded-full py-1.5 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink"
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
