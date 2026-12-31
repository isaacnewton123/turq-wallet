"use client";

import { AlertTriangle, KeyRound, RefreshCw, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../context/wallet-context";
import { useRovingTablist } from "../lib/a11y-controls";
import { NON_PROSE_INPUT_PROPS } from "../lib/non-prose-input";
import { AccessibleDialog } from "./accessible-dialog";
import { CompactCheckbox } from "./compact-target";
import { CopyButton } from "./copy-button";
import { FormField, focusFirstInvalidField, useFormErrors } from "./form-field";
import { SegmentedControl } from "./segmented-control";
import { StatusBanner } from "./status-banner";

const FALLBACK_PREVIEW_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const ROTATION_TABS = ["guided", "advanced"] as const;

type RotationTab = (typeof ROTATION_TABS)[number];
type GuidedField = "guidedAck";
type AdvancedField = "rotatePkHex" | "rotateAck";

export interface KeyRotationModalProps {
  open: boolean;
  onClose: () => void;
}

export function KeyRotationModal({ open, onClose }: KeyRotationModalProps) {
  const { identity } = useWalletAuth();
  if (!open || !identity) return null;

  return <KeyRotationDialog cAddress={identity.c_address} onClose={onClose} />;
}

function KeyRotationDialog({ cAddress, onClose }: { cAddress: string; onClose: () => void }) {
  const { services } = usePlatformServices();
  const { identity, factoryContractId } = useWalletAuth();
  const { requestTxApproval, rekeyVault, announceNotice } = useWalletActions();

  const titleId = useId();
  const descId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const guidedAckRef = useRef<HTMLInputElement>(null);
  const rotatePkHexRef = useRef<HTMLInputElement>(null);
  const rotateAckRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<RotationTab>("guided");
  const { getTabProps, getTabPanelProps } = useRovingTablist({
    items: ROTATION_TABS,
    value: tab,
    onChange: setTab,
    idPrefix: "rotate",
  });
  const [replacementMnemonic, setReplacementMnemonic] = useState("");
  const [generating, setGenerating] = useState(true);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [guidedAck, setGuidedAck] = useState(false);

  const [rotatePkHex, setRotatePkHex] = useState("");
  const [rotateAck, setRotateAck] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  const [rekeyError, setRekeyError] = useState<string | null>(null);
  const [rawHexRotated, setRawHexRotated] = useState(false);

  const guidedForm = useFormErrors<GuidedField>();
  const advancedForm = useFormErrors<AdvancedField>();

  const loadReplacementMnemonic = useCallback(async () => {
    setGenerating(true);
    setGenerateError(null);
    setGuidedAck(false);
    guidedForm.clearAllErrors();
    try {
      const phrase = await services.cryptoWorker.generateMnemonic();
      setReplacementMnemonic(phrase);
    } catch (err) {
      setGenerateError(services.formatActionableError(err));
    } finally {
      setGenerating(false);
    }
  }, [guidedForm, services]);

  useEffect(() => {
    let active = true;
    void services.cryptoWorker
      .generateMnemonic()
      .then((phrase) => {
        if (active) setReplacementMnemonic(phrase);
      })
      .catch((err) => {
        if (active) setGenerateError(services.formatActionableError(err));
      })
      .finally(() => {
        if (active) setGenerating(false);
      });
    return () => {
      active = false;
    };
  }, [services]);

  const replacementWords = useMemo(
    () => (replacementMnemonic ? replacementMnemonic.trim().split(/\s+/).filter(Boolean) : []),
    [replacementMnemonic],
  );

  const handleClose = useCallback(() => {
    if (submitting || awaitingApproval) return;
    setReplacementMnemonic("");
    onClose();
  }, [awaitingApproval, onClose, submitting]);

  const executeLocalRekey = useCallback(
    async (mnemonicToPersist: string) => {
      setSubmitting(true);
      setRekeyError(null);
      try {
        if (typeof rekeyVault === "function") {
          await rekeyVault(mnemonicToPersist);
        } else {
          await services.cryptoWorker.rekeyVault(mnemonicToPersist);
        }
        setReplacementMnemonic("");
        announceNotice("success", "Account signing key rotated and local vault updated.");
        onClose();
      } catch (err) {
        setRekeyError(services.formatActionableError(err));
      } finally {
        setSubmitting(false);
      }
    },
    [announceNotice, onClose, rekeyVault, services],
  );

  const handleGuidedRotate = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || awaitingApproval || generating) return;

    if (!replacementMnemonic) {
      setGenerateError("Generate a replacement 24-word recovery phrase first.");
      return;
    }
    if (!guidedAck) {
      const msg = "Confirm that you saved your new 24-word recovery phrase before rotating.";
      guidedForm.setError("guidedAck", msg);
      focusFirstInvalidField(["guidedAck"], { guidedAck: msg }, { guidedAck: guidedAckRef });
      return;
    }
    guidedForm.clearAllErrors();
    setSubmitting(true);
    setGenerateError(null);

    try {
      const previewFactory =
        factoryContractId ?? identity?.factory_contract_id ?? FALLBACK_PREVIEW_FACTORY;
      const derived = await services.cryptoWorker.previewIdentity(
        replacementMnemonic,
        previewFactory,
        services.stroops.STELLAR_TESTNET_PASSPHRASE,
      );
      const stellarXdr = await services.loadStellarXdr();
      setAwaitingApproval(true);
      const receipt = await requestTxApproval({
        originLabel: "Key rotation",
        contractId: cAddress,
        method: "rotate_signer",
        args: [stellarXdr.encodeTypedScVal("bytes", derived.public_key_hex)],
        summary: "Rotate account signing key",
        balanceDeltaLabel: "Signing key update",
        riskFlags: ["SIGNER_ROTATION"],
      });
      setAwaitingApproval(false);

      if (!receipt) {
        setSubmitting(false);
        return;
      }

      await executeLocalRekey(replacementMnemonic);
    } catch (err) {
      setAwaitingApproval(false);
      setSubmitting(false);
      setGenerateError(services.formatActionableError(err));
    }
  };

  const handleAdvancedRotate = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || awaitingApproval) return;

    const cleanHex = rotatePkHex.trim().replace(/^0x/i, "");
    const nextErrors: Partial<Record<AdvancedField, string>> = {};
    if (!/^[0-9a-fA-F]{3904}$/.test(cleanHex)) {
      nextErrors.rotatePkHex = "Replacement public key must be 3,904 hex characters (1,952 bytes).";
    }
    if (!rotateAck) {
      nextErrors.rotateAck =
        "Confirm that you hold the recovery phrase for the replacement key and accept local vault invalidation.";
    }
    if (Object.keys(nextErrors).length > 0) {
      advancedForm.setErrors(nextErrors);
      focusFirstInvalidField(["rotatePkHex", "rotateAck"], nextErrors, {
        rotatePkHex: rotatePkHexRef,
        rotateAck: rotateAckRef,
      });
      return;
    }
    advancedForm.clearAllErrors();
    setSubmitting(true);

    try {
      const stellarXdr = await services.loadStellarXdr();
      setAwaitingApproval(true);
      const receipt = await requestTxApproval({
        originLabel: "Key rotation",
        contractId: cAddress,
        method: "rotate_signer",
        args: [stellarXdr.encodeTypedScVal("bytes", cleanHex)],
        summary: "Rotate account signing key",
        balanceDeltaLabel: "Signing key update",
        riskFlags: ["SIGNER_ROTATION"],
      });
      setAwaitingApproval(false);

      if (receipt) {
        setRotatePkHex("");
        setRotateAck(false);
        setRawHexRotated(true);
        announceNotice(
          "info",
          "On-chain signing key rotated. Your local browser vault is now invalidated—reset and import the replacement recovery phrase to sign again.",
        );
      }
    } finally {
      setAwaitingApproval(false);
      setSubmitting(false);
    }
  };

  // Suspend the native top-layer <dialog> while FullTxApprovalView is active so they do not overlap.
  if (awaitingApproval) {
    return null;
  }

  return (
    <AccessibleDialog
      modal={true}
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descId}
      initialFocusRef={cancelBtnRef}
      testId="key-rotation-modal"
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-lg min-w-0 overflow-y-auto sm:w-[calc(100dvw-2rem)]"
    >
      <div className="p-5 @sm/dialog:p-7">
        <div className="flex items-start justify-between gap-3 @sm/dialog:gap-4">
          <div className="flex items-center gap-2.5 @sm/dialog:gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container @sm/dialog:h-10 @sm/dialog:w-10">
              <KeyRound className="h-4 w-4 @sm/dialog:h-5 @sm/dialog:w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id={titleId} className="text-base font-semibold text-ink @sm/dialog:text-lg">
                Rotate signing key
              </h2>
              <p id={descId} className="text-xs text-muted">
                Replace the ML-DSA-65 key controlling your Stellar Smart Account.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            aria-label="Close key rotation modal"
            className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink disabled:opacity-50 @sm/dialog:p-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <StatusBanner tone="alert" className="sr-only">
          {rekeyError
            ? `On-chain key rotated, but local vault update failed (${rekeyError}). Save the 24-word recovery phrase before closing.`
            : rawHexRotated
              ? "Local browser vault is now invalidated. Remove this wallet and import the replacement 24-word recovery phrase to sign again."
              : null}
        </StatusBanner>

        {/* Partial failure recovery state: on-chain rotation succeeded, local vault re-key failed */}
        {rekeyError ? (
          <div className="mt-4 space-y-4 @sm/dialog:mt-5" data-testid="rekey-partial-failure-panel">
            <div className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-danger/40 bg-danger-container p-3.5 text-xs text-on-danger-container">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold">On-chain key rotated, but local vault update failed</p>
                <p className="leading-relaxed">
                  Your Smart Account now requires the new recovery phrase below, but this browser
                  could not save it locally ({rekeyError}). Save these 24 words now, then retry
                  updating the local vault or remove and re-import your wallet with this new phrase.
                </p>
              </div>
            </div>

            <div className="flex justify-end">
              <CopyButton
                text={replacementMnemonic}
                label="Copy new phrase"
                copiedLabel="Copied"
                errorLabel="Copy failed"
                iconClassName="h-3.5 w-3.5"
                onCopySuccess={() =>
                  announceNotice("success", "Replacement recovery phrase copied.", {
                    durationMs: 2400,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              />
            </div>

            <ol
              data-testid="rekey-recovery-mnemonic-grid"
              className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 @sm/dialog:grid-cols-3 @md/dialog:grid-cols-4"
            >
              {replacementWords.map((word, idx) => (
                <li
                  key={`${idx}-${word}`}
                  className="flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/dialog:gap-1.5 @sm/dialog:px-2.5 @sm/dialog:py-2 @sm/dialog:text-xs"
                  translate="no"
                >
                  <span
                    aria-hidden="true"
                    className="shrink-0 text-2xs text-muted @sm/dialog:text-caption"
                  >
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 truncate font-medium text-ink">{word}</span>
                </li>
              ))}
            </ol>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                ref={cancelBtnRef}
                type="button"
                onClick={handleClose}
                disabled={submitting}
                className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void executeLocalRekey(replacementMnemonic)}
                disabled={submitting}
                className="rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
              >
                {submitting ? "Updating vault…" : "Retry local vault update"}
              </button>
            </div>
          </div>
        ) : rawHexRotated ? (
          <div className="mt-4 space-y-4 @sm/dialog:mt-5" data-testid="raw-hex-lockout-notice">
            <div className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-caution/40 bg-well p-3.5 text-xs text-ink">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold text-caution">Local browser vault is now invalidated</p>
                <p className="leading-relaxed text-muted">
                  Your Smart Account&apos;s on-chain signing key has been updated to the raw public
                  key you provided. This browser still holds the old key and can no longer sign
                  transactions until you remove this wallet and import the replacement 24-word
                  recovery phrase.
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                ref={cancelBtnRef}
                type="button"
                onClick={handleClose}
                className="rounded-full bg-primary px-5 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4 @sm/dialog:mt-5">
            <SegmentedControl
              variant="tabs"
              ariaLabel="Key rotation method"
              className="flex w-full gap-1 rounded-full p-1"
              itemClassName="flex-1 justify-center px-3 py-1.5 text-xs font-semibold"
              items={[
                {
                  value: "guided",
                  label: "Guided rotation",
                  active: tab === "guided",
                  tabProps: getTabProps("guided"),
                  dataTestId: "rotate-tab-guided",
                  onSelect: () => setTab("guided"),
                },
                {
                  value: "advanced",
                  label: "Advanced (Raw hex)",
                  active: tab === "advanced",
                  tabProps: getTabProps("advanced"),
                  dataTestId: "rotate-tab-advanced",
                  onSelect: () => setTab("advanced"),
                },
              ]}
            />

            {tab === "guided" ? (
              <form
                {...getTabPanelProps("guided", { untilFound: false, hasFocusableContent: true })}
                noValidate
                onSubmit={(e) => void handleGuidedRotate(e)}
                className="space-y-4"
              >
                <div className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-caution/40 bg-well p-3 text-xs text-ink @sm/dialog:p-3.5">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-caution"
                    aria-hidden="true"
                  />
                  <p className="min-w-0 flex-1 leading-relaxed">
                    Save this replacement 24-word recovery phrase before rotating. After
                    confirmation, your old key stops working and this browser vault automatically
                    switches to the new key.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <CopyButton
                    text={replacementMnemonic}
                    label="Copy phrase"
                    copiedLabel="Copied"
                    errorLabel="Copy failed"
                    iconClassName="h-3.5 w-3.5"
                    idleIconClassName="text-muted"
                    copiedIconClassName="text-success"
                    errorIconClassName="text-danger"
                    errorClassName="text-danger"
                    onCopySuccess={() =>
                      announceNotice("success", "Replacement recovery phrase copied.", {
                        durationMs: 2400,
                      })
                    }
                    onCopyError={() =>
                      announceNotice(
                        "error",
                        "Could not copy recovery phrase. Write down or select the words manually.",
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                  />
                  <button
                    type="button"
                    onClick={() => void loadReplacementMnemonic()}
                    disabled={generating || submitting}
                    className="inline-flex items-center gap-1.5 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                    New phrase
                  </button>
                </div>

                {generating ? (
                  <p className="rounded-2xl bg-well p-4 text-center text-xs text-muted">
                    Generating a fresh 24-word replacement phrase…
                  </p>
                ) : (
                  <ol
                    data-testid="guided-rotation-mnemonic-grid"
                    className="m-0 grid list-none grid-cols-2 gap-1.5 p-0 @sm/dialog:grid-cols-3 @md/dialog:grid-cols-4"
                  >
                    {replacementWords.map((word, idx) => (
                      <li
                        key={`${idx}-${word}`}
                        className="flex min-w-0 items-center gap-1 rounded-xl bg-well px-2 py-1.5 font-mono text-caption @sm/dialog:gap-1.5 @sm/dialog:px-2.5 @sm/dialog:py-2 @sm/dialog:text-xs"
                        translate="no"
                      >
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-2xs text-muted @sm/dialog:text-caption"
                        >
                          {idx + 1}.
                        </span>
                        <span className="min-w-0 truncate font-medium text-ink">{word}</span>
                      </li>
                    ))}
                  </ol>
                )}

                <StatusBanner
                  tone="alert"
                  className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container"
                >
                  {generateError}
                </StatusBanner>

                <div className="space-y-1">
                  <CompactCheckbox
                    ref={guidedAckRef}
                    id="rotate-guided-ack"
                    checked={guidedAck}
                    required
                    aria-invalid={Boolean(guidedForm.errors.guidedAck)}
                    aria-describedby={
                      guidedForm.errors.guidedAck ? "rotate-guided-ack-error" : undefined
                    }
                    onChange={(e) => {
                      setGuidedAck(e.target.checked);
                      guidedForm.clearError("guidedAck");
                    }}
                    labelClassName="text-caption text-ink"
                  >
                    I saved this replacement 24-word recovery phrase in a safe place.
                  </CompactCheckbox>
                  <StatusBanner
                    tone="alert"
                    id="rotate-guided-ack-error"
                    className="text-xs font-medium text-danger"
                  >
                    {guidedForm.errors.guidedAck}
                  </StatusBanner>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    ref={cancelBtnRef}
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="guided-rotate-submit-btn"
                    disabled={generating || submitting}
                    className="rounded-full bg-primary px-5 py-2 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
                  >
                    {submitting ? "Updating signing key…" : "Review & rotate key"}
                  </button>
                </div>
              </form>
            ) : (
              <form
                {...getTabPanelProps("advanced", { untilFound: false, hasFocusableContent: true })}
                noValidate
                onSubmit={(e) => void handleAdvancedRotate(e)}
                className="space-y-4"
              >
                <div
                  data-testid="rotate-raw-hex-warning"
                  className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-danger/35 bg-danger-container p-3 text-xs text-on-danger-container @sm/dialog:p-3.5"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="min-w-0 flex-1 leading-relaxed">
                    Local lockout warning: Pasting a raw 3,904-character hex public key updates your
                    account on Stellar without updating this browser&apos;s encrypted vault. This
                    browser wallet will immediately stop signing until you remove it and import the
                    matching 24-word recovery phrase.
                  </p>
                </div>

                <FormField
                  id="rotate-pk-hex"
                  label="Replacement 1,952-byte ML-DSA-65 public key hex"
                  error={advancedForm.errors.rotatePkHex}
                  required
                >
                  {(props) => (
                    <input
                      {...props}
                      {...NON_PROSE_INPUT_PROPS}
                      ref={rotatePkHexRef}
                      name="rotatePkHex"
                      type="text"
                      value={rotatePkHex}
                      onChange={(e) => {
                        setRotatePkHex(e.target.value);
                        advancedForm.clearError("rotatePkHex");
                      }}
                      placeholder="3,904 hex chars (1,952 bytes)"
                      enterKeyHint="done"
                      className={`mt-1 w-full rounded-xl border bg-well px-3 py-2 font-mono text-xs text-ink placeholder:text-muted @sm/dialog:px-3.5 ${
                        advancedForm.errors.rotatePkHex ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>

                <div className="space-y-1">
                  <CompactCheckbox
                    ref={rotateAckRef}
                    id="rotate-ack"
                    checked={rotateAck}
                    required
                    aria-invalid={Boolean(advancedForm.errors.rotateAck)}
                    aria-describedby={
                      advancedForm.errors.rotateAck ? "rotate-ack-error" : undefined
                    }
                    onChange={(e) => {
                      setRotateAck(e.target.checked);
                      advancedForm.clearError("rotateAck");
                    }}
                    labelClassName="text-caption text-muted"
                  >
                    I hold the recovery phrase for this replacement key and understand this browser
                    vault will be invalidated.
                  </CompactCheckbox>
                  <StatusBanner
                    tone="alert"
                    id="rotate-ack-error"
                    className="text-xs font-medium text-danger"
                  >
                    {advancedForm.errors.rotateAck}
                  </StatusBanner>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    ref={cancelBtnRef}
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    className="rounded-full bg-well px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="advanced-rotate-submit-btn"
                    disabled={submitting}
                    className="rounded-full border border-caution/40 bg-well px-4 py-2 text-xs font-semibold text-caution transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
                  >
                    {submitting ? "Submitting…" : "Rotate signing key"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </AccessibleDialog>
  );
}
