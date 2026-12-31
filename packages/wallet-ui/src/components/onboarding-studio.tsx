"use client";

import { ArrowLeft, CheckCircle2, KeyRound, Maximize2, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLiveAnnouncer } from "../context/live-announcer";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../lib/non-prose-input";
import { useFocusTransition } from "../lib/use-focus-transition";
import type { PublicWalletIdentity } from "../types";
import { BrandLogo } from "./brand-logo";
import { CompactTextButton } from "./compact-target";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
import { PasswordInput } from "./password-input";
import { StatusBanner } from "./status-banner";
import { ThemeToggle } from "./theme-toggle";

type FlowMode = "create" | "import";

function formatRecoveryWordCountError(wordCount: number): string {
  if (wordCount === 0) {
    return "Enter your 24-word recovery phrase to continue.";
  }
  if (wordCount < 24) {
    const missing = 24 - wordCount;
    return `You entered ${wordCount} ${wordCount === 1 ? "word" : "words"}. Add ${missing} more ${missing === 1 ? "word" : "words"} to reach 24.`;
  }
  const extra = wordCount - 24;
  return `You entered ${wordCount} words. Remove ${extra} extra ${extra === 1 ? "word" : "words"} so there are 24.`;
}

export function OnboardingStudio() {
  const { extension, services } = usePlatformServices();
  const { surface, isCompact, identity, factoryContractId, onboardingCompletePending } =
    useWalletAuth();
  const { refreshHealth, createOrRestoreAndDeploy, finishOnboarding, announceNotice } =
    useWalletActions();
  const { announceLive } = useLiveAnnouncer();

  const onboardingDraft = extension?.onboardingDraft;

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [flow, setFlow] = useState<FlowMode>("create");
  const [draftHydrated, setDraftHydrated] = useState(!onboardingDraft);

  const [generatedMnemonic, setGeneratedMnemonic] = useState("");
  const [restorePhrase, setRestorePhrase] = useState("");
  const [backedUp, setBackedUp] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");

  const [previewState, setPreviewState] = useState<{
    key: string;
    identity: PublicWalletIdentity | null;
    error: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [validatingPhrase, setValidatingPhrase] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorTarget, setErrorTarget] = useState<
    "password" | "confirm" | "backup" | "restore" | null
  >(null);

  const stepLabelId = useId();
  const passwordHintId = useId();
  const passwordErrorId = useId();
  const backupErrorId = useId();
  const importErrorId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const backupCheckboxRef = useRef<HTMLInputElement>(null);
  const restoreTextareaRef = useRef<HTMLTextAreaElement>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);

  const effectiveStep: 1 | 2 | 3 | 4 = onboardingCompletePending ? 4 : step;
  const readyStepVisible = effectiveStep === 4 && Boolean(identity);
  const stepTransitionKey =
    effectiveStep === 4
      ? readyStepVisible
        ? `${flow}:4`
        : `${flow}:3`
      : `${flow}:${effectiveStep}`;

  const { arm: armStepFocus, disarm: disarmStepFocus } = useFocusTransition({
    transitionKey: stepTransitionKey,
    requireArmed: true,
    resolveTarget: () => stepHeadingRef.current,
  });

  useEffect(() => {
    let active = true;
    void (async () => {
      const [draft] = await Promise.all([
        onboardingDraft ? onboardingDraft.read() : Promise.resolve(null),
        refreshHealth(),
      ]);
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
        const phrase = await services.cryptoWorker.generateMnemonic();
        if (active) setGeneratedMnemonic(phrase);
      } catch (err) {
        if (active) {
          const message = services.formatActionableError(err);
          setErrorMsg(message);
          announceLive("assertive", message);
        }
      } finally {
        if (active) setDraftHydrated(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [announceLive, onboardingDraft, refreshHealth, services]);

  useEffect(() => {
    if (!onboardingDraft || !draftHydrated || effectiveStep === 4) return;
    void onboardingDraft.save({
      step: effectiveStep as 1 | 2 | 3,
      flow,
      generatedMnemonic,
      restorePhrase,
      backedUp,
    });
  }, [
    backedUp,
    draftHydrated,
    effectiveStep,
    flow,
    generatedMnemonic,
    onboardingDraft,
    restorePhrase,
  ]);

  const loadNewMnemonic = async () => {
    setErrorMsg(null);
    setBackedUp(false);
    try {
      const phrase = await services.cryptoWorker.generateMnemonic();
      setGeneratedMnemonic(phrase);
    } catch (err) {
      const message = services.formatActionableError(err);
      setErrorMsg(message);
      announceLive("assertive", message);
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
    void services.cryptoWorker
      .previewIdentity(
        activeMnemonic,
        factoryContractId,
        services.stroops.STELLAR_TESTNET_PASSPHRASE,
      )
      .then((id) => {
        if (!cancelled) {
          setPreviewState({ key: previewKey, identity: id, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewState({
            key: previewKey,
            identity: null,
            error: services.formatActionableError(err),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeMnemonic, factoryContractId, previewKey, services, valid24AndFactory]);

  const preview =
    valid24AndFactory && previewState?.key === previewKey ? previewState.identity : null;
  const previewError =
    valid24AndFactory && previewState?.key === previewKey ? previewState.error : null;

  const handlePasswordContinue = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setErrorTarget(null);
    if (passphrase.length < 8) {
      const message = "Choose a password with at least 8 characters.";
      setErrorMsg(message);
      setErrorTarget("password");
      announceLive("assertive", message);
      passwordRef.current?.focus();
      return;
    }
    if (passphrase !== confirmPassphrase) {
      const message = "Your passwords do not match yet.";
      setErrorMsg(message);
      setErrorTarget("confirm");
      announceLive("assertive", message);
      confirmPasswordRef.current?.focus();
      return;
    }
    if (flow === "create") {
      armStepFocus();
      setStep(3);
    } else {
      void handleFinalDeploy();
    }
  };

  const handleImportPhraseContinue = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (validatingPhrase) return;
    setErrorMsg(null);
    setErrorTarget(null);
    if (importWordCount !== 24) {
      const message = formatRecoveryWordCountError(importWordCount);
      setErrorMsg(message);
      setErrorTarget("restore");
      announceLive("assertive", message);
      restoreTextareaRef.current?.focus();
      return;
    }
    if (previewError) {
      setErrorMsg(previewError);
      setErrorTarget("restore");
      announceLive("assertive", previewError);
      restoreTextareaRef.current?.focus();
      return;
    }
    setValidatingPhrase(true);
    try {
      await services.cryptoWorker.validateMnemonic(activeMnemonic);
      armStepFocus();
      setStep(3);
    } catch (err) {
      setErrorMsg(services.formatActionableError(err));
      setErrorTarget("restore");
      restoreTextareaRef.current?.focus();
    } finally {
      setValidatingPhrase(false);
    }
  };

  const handleFinalDeploy = async () => {
    if (busy) return;
    setErrorMsg(null);
    setErrorTarget(null);

    if (flow === "create" && !backedUp) {
      const message = "Confirm you saved your 24-word recovery phrase before creating your wallet.";
      setErrorMsg(message);
      setErrorTarget("backup");
      announceLive("assertive", message);
      backupCheckboxRef.current?.focus();
      return;
    }
    const wordCount = activeMnemonic.split(/\s+/).filter(Boolean).length;
    if (wordCount !== 24) {
      const message = formatRecoveryWordCountError(wordCount);
      setErrorMsg(message);
      announceLive("assertive", message);
      return;
    }
    if (passphrase.length < 8 || passphrase !== confirmPassphrase) {
      const message = "Check your password before continuing.";
      setErrorMsg(message);
      setErrorTarget("password");
      announceLive("assertive", message);
      passwordRef.current?.focus();
      return;
    }

    setBusy(true);
    armStepFocus();
    try {
      await createOrRestoreAndDeploy({
        mnemonicPhrase: activeMnemonic,
        passphrase,
        holdReadyStep: true,
      });
      await onboardingDraft?.clear();
      setStep(4);
    } catch (err) {
      disarmStepFocus();
      const message = services.formatActionableError(err);
      setErrorMsg(message);
      announceLive("assertive", message);
    } finally {
      setBusy(false);
    }
  };

  const startFlow = (nextFlow: FlowMode) => {
    armStepFocus();
    setFlow(nextFlow);
    setErrorMsg(null);
    setErrorTarget(null);
    setStep(2);
  };

  const goBack = () => {
    if (step > 1) {
      armStepFocus();
    }
    setErrorMsg(null);
    setErrorTarget(null);
    setStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3) : 1));
  };

  const showOpenFullTab = Boolean(extension?.openFullTab && surface !== "tab");

  return (
    <div
      className={`flex flex-col bg-surface text-ink ${
        surface === "popup" ? "h-[600px] overflow-y-auto turq-scroll" : "min-h-dvh"
      }`}
    >
      <header className="mx-auto flex min-h-14 w-full min-w-0 max-w-[1040px] shrink-0 items-center justify-between gap-2 px-4 py-1.5 sm:min-h-16 sm:px-6 sm:py-2">
        <BrandLogo size={isCompact ? 24 : 26} />
        <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
          <span
            id={stepLabelId}
            className="rounded-full border border-hairline bg-well px-2.5 py-0.5 text-caption font-medium text-muted sm:px-3 sm:py-1 sm:text-xs"
          >
            Step {effectiveStep} of 4
          </span>
          {showOpenFullTab && (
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
        className="@container/wallet flex flex-1 items-center justify-center px-3.5 py-4 sm:px-6 sm:py-8"
      >
        <div className="w-full min-w-0 max-w-[500px] space-y-4 @sm/wallet:space-y-5">
          <progress
            value={effectiveStep}
            max={4}
            aria-labelledby={stepLabelId}
            className="turq-progress block h-1.5 w-full"
          />

          <article className="surface-sheet min-w-0 overflow-clip p-5 @sm/wallet:p-7 @md/wallet:p-9">
            {effectiveStep === 1 && (
              <div className="space-y-6 @sm/wallet:space-y-7">
                <header className="flex flex-col items-center space-y-2.5 text-center @sm/wallet:space-y-3">
                  <h1
                    ref={stepHeadingRef}
                    className="text-xl font-semibold tracking-tight text-ink @md/wallet:text-display-sm"
                  >
                    Your quantum-safe Stellar wallet
                  </h1>
                  <p className="max-w-sm text-xs leading-relaxed text-muted @sm/wallet:text-sm">
                    Send tokens, explore Stellar apps, and set safe spending rules for AI
                    assistants. Your keys stay on this device.
                  </p>
                </header>

                <div className="space-y-2.5 @sm/wallet:space-y-3">
                  <button
                    type="button"
                    data-testid="onboard-create-btn"
                    onClick={() => startFlow("create")}
                    className={fluidButtonClassName(
                      "xl",
                      "w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
                    )}
                  >
                    Create a new wallet
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-import-btn"
                    onClick={() => startFlow("import")}
                    className={fluidButtonClassName(
                      "xl",
                      "w-full rounded-full bg-well px-6 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
                    )}
                  >
                    I already have a recovery phrase
                  </button>
                </div>

                <p className="text-center text-xs text-muted">
                  Encrypted on this device. Practice mode uses free test tokens with no network
                  fees.
                </p>
              </div>
            )}

            {/* Create Path Step 2 OR Import Path Step 3: Create Password */}
            {((flow === "create" && effectiveStep === 2) ||
              (flow === "import" && effectiveStep === 3)) && (
              <form
                noValidate
                onSubmit={handlePasswordContinue}
                className="space-y-4 @sm/wallet:space-y-5"
              >
                <CompactTextButton
                  onClick={goBack}
                  className="gap-1.5 rounded-md text-xs font-semibold text-muted hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </CompactTextButton>

                <div>
                  <h1
                    ref={stepHeadingRef}
                    className="text-lg font-semibold text-ink @sm/wallet:text-xl"
                  >
                    {flow === "create" ? "Create a password" : "Create a password for this device"}
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted @sm/wallet:mt-1.5 @sm/wallet:text-sm">
                    This locks your wallet on this browser so nobody else using your device can open
                    it.
                  </p>
                </div>

                <div className="space-y-3.5 @sm/wallet:space-y-4">
                  <div>
                    <label
                      htmlFor="onboard-password"
                      className="block text-xs font-medium text-ink"
                    >
                      Password
                    </label>
                    <p id={passwordHintId} className="mt-1 text-xs text-muted">
                      Use at least 8 characters.
                    </p>
                    <PasswordInput
                      ref={passwordRef}
                      id="onboard-password"
                      name="new-password"
                      value={passphrase}
                      onChange={(e) => {
                        setPassphrase(e.target.value);
                        if (errorMsg) {
                          setErrorMsg(null);
                          setErrorTarget(null);
                        }
                      }}
                      placeholder="Enter a password"
                      autoComplete="new-password"
                      minLength={8}
                      enterKeyHint="next"
                      required
                      aria-invalid={Boolean(errorMsg && errorTarget !== "confirm")}
                      aria-describedby={
                        errorMsg ? `${passwordHintId} ${passwordErrorId}` : passwordHintId
                      }
                      wrapperClassName="mt-1.5"
                      className={`w-full rounded-2xl border bg-well px-4 py-2.5 text-sm text-ink placeholder:text-muted @sm/wallet:py-3 ${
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
                    <PasswordInput
                      ref={confirmPasswordRef}
                      id="onboard-password-confirm"
                      name="confirm-password"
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
                      minLength={8}
                      enterKeyHint="done"
                      showLabel="Show confirm password"
                      required
                      aria-invalid={Boolean(errorMsg && errorTarget === "confirm")}
                      aria-describedby={errorMsg ? passwordErrorId : undefined}
                      wrapperClassName="mt-1.5"
                      className={`w-full rounded-2xl border bg-well px-4 py-2.5 text-sm text-ink placeholder:text-muted @sm/wallet:py-3 ${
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
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container @sm/wallet:p-3.5"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className={fluidButtonClassName(
                    "xl",
                    "w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
                  )}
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
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleFinalDeploy();
                }}
                className="space-y-4 @sm/wallet:space-y-5"
              >
                <CompactTextButton
                  onClick={goBack}
                  disabled={busy}
                  className="gap-1.5 rounded-md text-xs font-semibold text-muted hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </CompactTextButton>

                <div>
                  <h1
                    ref={stepHeadingRef}
                    className="text-lg font-semibold text-ink @sm/wallet:text-xl"
                  >
                    Save your recovery phrase
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted @sm/wallet:mt-1.5 @sm/wallet:text-sm">
                    Write these 24 words down somewhere safe. Nobody at Turq can reset or recover
                    them if lost.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <CopyButton
                    text={generatedMnemonic}
                    label="Copy phrase"
                    copiedLabel="Copied"
                    errorLabel="Copy failed"
                    iconClassName="h-3.5 w-3.5"
                    idleIconClassName="text-muted"
                    copiedIconClassName="text-success"
                    errorIconClassName="text-danger"
                    errorClassName="text-danger"
                    onCopySuccess={() =>
                      announceNotice("success", "Recovery phrase copied.", { durationMs: 2400 })
                    }
                    onCopyError={() =>
                      announceNotice(
                        "error",
                        "Could not copy recovery phrase. Write down or select the words manually.",
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-3.5"
                  />
                  <button
                    type="button"
                    onClick={() => void loadNewMnemonic()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:px-3.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    New phrase
                  </button>
                </div>

                <ol
                  data-testid="mnemonic-grid"
                  className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 @xs/wallet:grid-cols-3 @md/wallet:grid-cols-4"
                >
                  {generatedWords.map((word, idx) => (
                    <li
                      key={`${idx}-${word}`}
                      className="flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/wallet:gap-1.5 @sm/wallet:px-2.5 @sm/wallet:py-2 @sm/wallet:text-xs"
                      translate="no"
                    >
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-2xs text-muted @sm/wallet:text-caption"
                      >
                        {idx + 1}.
                      </span>
                      <span className="min-w-0 truncate font-medium text-ink">{word}</span>
                    </li>
                  ))}
                </ol>

                <label
                  htmlFor="confirm-mnemonic-backup"
                  className="flex cursor-pointer items-center gap-2.5 rounded-2xl bg-well p-3 text-xs text-ink @sm/wallet:p-3.5"
                >
                  <input
                    ref={backupCheckboxRef}
                    id="confirm-mnemonic-backup"
                    name="confirmMnemonicBackup"
                    type="checkbox"
                    checked={backedUp}
                    required
                    aria-invalid={Boolean(errorMsg && errorTarget === "backup")}
                    aria-describedby={errorMsg ? backupErrorId : undefined}
                    onChange={(e) => {
                      setBackedUp(e.target.checked);
                      if (errorMsg) {
                        setErrorMsg(null);
                        setErrorTarget(null);
                      }
                    }}
                    className="h-4 w-4"
                  />
                  <span>I saved my 24-word recovery phrase in a safe place</span>
                </label>

                {errorMsg && (
                  <div
                    id={backupErrorId}
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container @sm/wallet:p-3.5"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="onboard-final-create-btn"
                  disabled={busy}
                  className={fluidButtonClassName(
                    "xl",
                    "w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
                  )}
                >
                  {busy ? "Setting up your wallet…" : "Create wallet"}
                </button>
              </form>
            )}

            {/* Import Path Step 2: Paste 24 Words */}
            {flow === "import" && effectiveStep === 2 && (
              <form
                noValidate
                onSubmit={(e) => void handleImportPhraseContinue(e)}
                className="space-y-4 @sm/wallet:space-y-5"
              >
                <CompactTextButton
                  onClick={goBack}
                  className="gap-1.5 rounded-md text-xs font-semibold text-muted hover:text-ink"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </CompactTextButton>

                <div>
                  <h1
                    ref={stepHeadingRef}
                    className="text-lg font-semibold text-ink @sm/wallet:text-xl"
                  >
                    Import your wallet
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-muted @sm/wallet:mt-1.5 @sm/wallet:text-sm">
                    Enter your 24-word recovery phrase separated by spaces. Your existing Stellar
                    balance and settings will load automatically.
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="restore-mnemonic-input"
                      className="text-xs font-medium text-ink"
                    >
                      24-word recovery phrase
                    </label>
                    <span className="font-mono text-xs text-muted">
                      {importWordCount} / 24 words
                    </span>
                  </div>
                  <textarea
                    ref={restoreTextareaRef}
                    id="restore-mnemonic-input"
                    name="recoveryPhrase"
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
                    {...NON_PROSE_INPUT_PROPS}
                    autoComplete="off"
                    aria-invalid={Boolean(errorMsg)}
                    aria-describedby={errorMsg ? importErrorId : undefined}
                    className={`mt-1.5 w-full rounded-2xl border bg-well p-3.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:p-4 @sm/wallet:text-sm ${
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
                    className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container @sm/wallet:p-3.5"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  className={fluidButtonClassName(
                    "xl",
                    "w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
                  )}
                >
                  Continue
                </button>
              </form>
            )}

            {/* Step 4: Ready */}
            {effectiveStep === 4 && identity && (
              <div className="space-y-5 text-center @sm/wallet:space-y-6">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container @sm/wallet:h-14 @sm/wallet:w-14">
                  {flow === "import" ? (
                    <KeyRound
                      className="h-6 w-6 @sm/wallet:h-7 @sm/wallet:w-7"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      className="h-6 w-6 @sm/wallet:h-7 @sm/wallet:w-7"
                      aria-hidden="true"
                    />
                  )}
                </div>

                <div>
                  <h1
                    ref={stepHeadingRef}
                    className="text-xl font-semibold text-ink @sm/wallet:text-2xl"
                  >
                    {flow === "import" ? "Wallet restored" : "Your wallet is ready"}
                  </h1>
                  <p className="mt-1 text-xs text-muted @sm/wallet:mt-1.5 @sm/wallet:text-sm">
                    {flow === "import"
                      ? "Your account and balances have been restored to this device."
                      : "You can now receive tokens, try free Testnet XLM practice tokens, and explore apps."}
                  </p>
                </div>

                <div className="min-w-0 rounded-2xl bg-well p-3.5 text-left @sm/wallet:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted">Your wallet address</span>
                    <CopyButton
                      text={identity.c_address}
                      label="Copy address"
                      copiedLabel="Copied"
                      errorLabel="Copy failed"
                      iconClassName="h-3.5 w-3.5"
                      idleIconClassName="text-muted"
                      copiedIconClassName="text-success"
                      errorIconClassName="text-danger"
                      errorClassName="text-danger"
                      onCopySuccess={() =>
                        announceNotice("success", "Wallet address copied.", { durationMs: 2400 })
                      }
                      onCopyError={() =>
                        announceNotice(
                          "error",
                          "Could not copy wallet address. Select and copy it manually.",
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-card px-2.5 py-1 text-xs font-semibold text-ink transition-colors duration-150 hover:border-primary/40 hover:bg-container-high @sm/wallet:px-3"
                    />
                  </div>
                  <p
                    data-testid="ready-c-address"
                    className="mt-2 break-all font-mono text-caption leading-relaxed text-ink @sm/wallet:mt-2.5 @sm/wallet:text-xs"
                    translate="no"
                  >
                    {identity.c_address}
                  </p>
                </div>

                <div className="space-y-2 @sm/wallet:space-y-2.5">
                  <button
                    type="button"
                    data-testid="open-wallet-btn"
                    onClick={() => finishOnboarding({ startTour: flow === "create" })}
                    className={fluidButtonClassName(
                      "xl",
                      "w-full rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
                    )}
                  >
                    Open wallet
                  </button>
                  {flow === "create" && (
                    <button
                      type="button"
                      onClick={() => finishOnboarding({ startTour: false })}
                      className="w-full rounded-full py-1.5 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink @sm/wallet:py-2"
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
