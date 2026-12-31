"use client";

import { ArrowLeft, ChevronRight, Plus, Search, Send, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useFocusTransition } from "../../lib/use-focus-transition";
import type { BalanceEntry, RiskFlag } from "../../types";
import { CompactIconButton } from "../compact-target";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors, type FieldErrors } from "../form-field";
import { StatusMessage } from "../status-message";

const AMOUNT_PRESETS = [
  { label: "25%", pct: 25 },
  { label: "50%", pct: 50 },
  { label: "75%", pct: 75 },
  { label: "Max", pct: 100 },
] as const;

export function SendSignView() {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const { identity } = useWalletAuth();
  const { accountInfo, approvals, activity } = useWalletData();
  const { requestTxApproval } = useWalletActions();

  const initialAsset = navigation.searchParams.get("asset")?.trim() ?? "";
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [didClearInitialAsset, setDidClearInitialAsset] = useState(false);
  const [tokenSearch, setTokenSearch] = useState("");
  const [customAssetSac, setCustomAssetSac] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [memoNote, setMemoNote] = useState("");

  const { errors, setErrors, clearError, clearAllErrors } = useFormErrors<
    "customSac" | "recipient" | "amount"
  >();
  const tokenSearchRef = useRef<HTMLInputElement>(null);
  const customSacRef = useRef<HTMLInputElement>(null);
  const recipientRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  const accountBalances = accountInfo?.balances;
  const tokenOptions = useMemo<BalanceEntry[]>(
    () => services.stroops.orderedWalletBalances(accountBalances ?? []),
    [accountBalances, services.stroops],
  );

  const activeChoice = useMemo<string | null>(() => {
    if (selectedChoice !== null) return selectedChoice;
    if (!didClearInitialAsset && initialAsset && services.stroops.isValidCAddress(initialAsset)) {
      const known = tokenOptions.some((t) => t.sac_address === initialAsset);
      return known ? initialAsset : "custom";
    }
    return null;
  }, [didClearInitialAsset, initialAsset, selectedChoice, services.stroops, tokenOptions]);

  const effectiveCustomSac =
    customAssetSac ||
    (activeChoice === "custom" &&
    !didClearInitialAsset &&
    initialAsset &&
    services.stroops.isValidCAddress(initialAsset)
      ? initialAsset
      : "");

  const selectedSac =
    activeChoice === null
      ? ""
      : activeChoice === "custom"
        ? effectiveCustomSac.trim()
        : activeChoice;

  const selectedBalance = useMemo(() => {
    const found = tokenOptions.find((b) => b.sac_address === selectedSac);
    return found?.amount_stroops ?? "0";
  }, [selectedSac, tokenOptions]);

  const selectedMeta =
    activeChoice === "custom" && !selectedSac
      ? { symbol: "Token", name: "Custom Stellar token" }
      : services.stroops.friendlyAssetMeta(selectedSac || services.stroops.NATIVE_XLM_SAC_TESTNET);

  const trimmedSearch = tokenSearch.trim();
  const q = trimmedSearch.toLowerCase();
  const filteredTokens = !q
    ? tokenOptions
    : tokenOptions.filter((entry) => {
        const meta = services.stroops.friendlyAssetMeta(entry.sac_address, entry.asset);
        return (
          meta.symbol.toLowerCase().includes(q) ||
          meta.name.toLowerCase().includes(q) ||
          entry.asset.toLowerCase().includes(q) ||
          entry.sac_address.toLowerCase().includes(q)
        );
      });

  const searchMatchesCustomCAddress =
    filteredTokens.length === 0 && services.stroops.isValidCAddress(trimmedSearch);

  const knownRecipients = useMemo(() => {
    const set = new Set<string>();
    for (const a of approvals) {
      if (a.status === "APPROVED_SETTLED" && a.recipient) {
        set.add(a.recipient);
      }
    }
    return set;
  }, [approvals]);

  const isStepForm = activeChoice !== null;
  const { arm: armStepFocus } = useFocusTransition({
    transitionKey: isStepForm,
    requireArmed: true,
    resolveTarget: (nextIsStepForm) => {
      if (!nextIsStepForm) {
        return tokenSearchRef.current;
      }
      return activeChoice === "custom" ? customSacRef.current : recipientRef.current;
    },
  });

  const hasTokenSearch = Boolean(tokenSearch);
  const { arm: armClearSearchFocus } = useFocusTransition({
    transitionKey: hasTokenSearch,
    requireArmed: true,
    enabled: !hasTokenSearch,
    resolveTarget: () => tokenSearchRef.current,
  });

  if (!identity) return null;

  const availableStroops = BigInt(selectedBalance || "0");

  const handleSelectKnownToken = (sac: string) => {
    armStepFocus();
    setSelectedChoice(sac);
  };

  const handleSelectCustomToken = (prefillSac?: string) => {
    armStepFocus();
    if (prefillSac !== undefined) {
      setCustomAssetSac(prefillSac);
    }
    setSelectedChoice("custom");
  };

  const handleBackToTokens = () => {
    armStepFocus();
    clearAllErrors();
    setSelectedChoice(null);
    setDidClearInitialAsset(true);
    if (initialAsset) {
      navigation.replace("/send");
    }
  };

  const handlePresetPercent = (pct: number) => {
    if (availableStroops <= 0n) return;
    clearError("amount");
    const part = (availableStroops * BigInt(pct)) / 100n;
    if (part <= 0n) {
      setAmountInput("0");
      return;
    }
    setAmountInput(services.stroops.formatStroopsToUnits7(part).replace(/\.?0+$/, ""));
  };

  const handleTransferSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();

    const nextErrors: FieldErrors<"customSac" | "recipient" | "amount"> = {};
    if (!services.stroops.isValidCAddress(selectedSac)) {
      nextErrors.customSac = "Enter a valid token contract address starting with C.";
    }
    const cleanRecipient = recipient.trim();
    if (!services.stroops.isValidRecipientAddress(cleanRecipient)) {
      nextErrors.recipient = "Enter a valid Stellar wallet address starting with G or C.";
    }

    let stroops: bigint | null = null;
    try {
      stroops = services.stroops.parseUnits7ToStroops(amountInput);
    } catch (err) {
      nextErrors.amount = services.formatActionableError(err);
    }

    if (Object.keys(nextErrors).length > 0 || stroops === null) {
      setErrors(nextErrors);
      focusFirstInvalidField(["customSac", "recipient", "amount"], nextErrors, {
        customSac: customSacRef,
        recipient: recipientRef,
        amount: amountRef,
      });
      return;
    }

    clearAllErrors();

    const riskFlags: RiskFlag[] = [];
    if (!knownRecipients.has(cleanRecipient) && activity.length > 0) {
      riskFlags.push("NEW_RECIPIENT");
    }
    if (stroops >= 10_000_000_000n) {
      riskFlags.push("LARGE_AMOUNT");
    }

    const noteSuffix = memoNote.trim() ? ` (${memoNote.trim()})` : "";
    const stellarXdr = await services.loadStellarXdr();

    const receipt = await requestTxApproval({
      originLabel: "Send tokens",
      contractId: selectedSac,
      method: "transfer",
      args: [
        stellarXdr.encodeTypedScVal("address", identity.c_address),
        stellarXdr.encodeTypedScVal("address", cleanRecipient),
        stellarXdr.encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Send ${services.stroops.formatFriendlyAmount(stroops)} ${selectedMeta.symbol} to ${cleanRecipient}${noteSuffix}`,
      balanceDeltaLabel: `-${services.stroops.formatFriendlyAmount(stroops)} ${selectedMeta.symbol}`,
      riskFlags,
    });

    if (receipt) {
      setAmountInput("");
    }
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[520px] space-y-4 @sm/wallet:space-y-6">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-ink @md/wallet:text-display-sm">Send</h1>
        <p className="mt-0.5 text-xs text-muted @sm/wallet:mt-1">
          {isStepForm ? "Signed locally with ML-DSA-65." : "Choose a token to send."}
        </p>
      </div>

      {!isStepForm ? (
        <section
          data-testid="send-step-select"
          className="surface-sheet min-w-0 space-y-3.5 overflow-hidden p-4 @sm/wallet:space-y-4 @sm/wallet:p-5 @md/wallet:p-6"
        >
          <search aria-label="Filter tokens" className="relative flex min-w-0 items-center">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted"
              aria-hidden="true"
            />
            <label htmlFor="send-token-search" className="sr-only">
              Search tokens
            </label>
            <input
              ref={tokenSearchRef}
              id="send-token-search"
              name="tokenSearch"
              data-testid="send-token-search"
              type="search"
              value={tokenSearch}
              onChange={(e) => setTokenSearch(e.target.value)}
              placeholder="Search by name, symbol, or C… address"
              {...NON_PROSE_INPUT_PROPS}
              enterKeyHint="search"
              className="w-full min-w-0 rounded-2xl border border-input-border bg-well py-2.5 pl-10 pr-9 text-xs text-ink placeholder:text-muted @sm/wallet:text-sm"
            />
            {tokenSearch && (
              <CompactIconButton
                onClick={() => {
                  armClearSearchFocus();
                  setTokenSearch("");
                }}
                aria-label="Clear token search"
                className="absolute right-2 p-1 text-muted hover:bg-card hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </CompactIconButton>
            )}
          </search>

          {filteredTokens.length > 0 ? (
            <div className="divide-y divide-hairline">
              {filteredTokens.map((entry) => {
                const meta = services.stroops.friendlyAssetMeta(entry.sac_address, entry.asset);
                return (
                  <button
                    key={entry.sac_address}
                    type="button"
                    data-testid={`select-token-${entry.sac_address}`}
                    onClick={() => handleSelectKnownToken(entry.sac_address)}
                    className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl px-1.5 py-3 text-left transition-colors duration-150 hover:bg-well @sm/wallet:px-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-caption font-semibold text-on-secondary-container">
                        {meta.symbol.slice(0, 4)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                        <p className="truncate text-xs text-muted">{meta.symbol}</p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 @sm/wallet:gap-2">
                      <span className="text-sm font-semibold tabular-nums text-ink">
                        {services.stroops.formatFriendlyAmount(entry.amount_stroops)}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : searchMatchesCustomCAddress ? (
            <button
              type="button"
              data-testid="select-token-search-custom"
              onClick={() => handleSelectCustomToken(trimmedSearch)}
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl border border-primary/35 bg-secondary-container px-4 py-3.5 text-left transition-colors duration-150 hover:border-primary"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-primary">Use custom token contract</p>
                <p className="mt-0.5 truncate font-mono text-xs text-ink" translate="no">
                  {trimmedSearch}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            </button>
          ) : null}

          <StatusMessage
            debounceMs={300}
            messageKey={
              filteredTokens.length === 0 && !searchMatchesCustomCAddress ? trimmedSearch : null
            }
            className="rounded-2xl bg-well p-4 text-center text-xs text-muted @sm/wallet:p-5"
          >
            {filteredTokens.length === 0 && !searchMatchesCustomCAddress ? (
              <>
                No tokens matched &ldquo;{trimmedSearch}&rdquo;. Try another symbol or paste a valid{" "}
                <code className="font-mono text-ink">C…</code> contract address.
              </>
            ) : null}
          </StatusMessage>

          <div className="border-t border-hairline pt-2.5 @sm/wallet:pt-3">
            <button
              type="button"
              data-testid="select-token-custom"
              onClick={() => handleSelectCustomToken()}
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl px-1.5 py-2.5 text-left transition-colors duration-150 hover:bg-well @sm/wallet:px-2"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-well text-primary">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">Custom Stellar token</p>
                  <p className="text-xs text-muted">Enter any Soroban contract address (C…)</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            </button>
          </div>
        </section>
      ) : (
        <section
          data-testid="send-step-form"
          className="surface-sheet min-w-0 overflow-hidden p-4 @sm/wallet:p-6 @md/wallet:p-8"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 @sm/wallet:mb-5">
            <button
              type="button"
              data-testid="send-back-to-tokens"
              onClick={handleBackToTokens}
              className="inline-flex items-center gap-1.5 rounded-full py-1 text-xs font-semibold text-muted transition-colors duration-150 hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Choose another token</span>
            </button>
          </div>

          <div className="mb-4 flex min-w-0 items-center justify-between gap-2.5 rounded-2xl bg-well p-3 @sm/wallet:mb-5 @sm/wallet:gap-3 @sm/wallet:p-3.5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 @sm/wallet:gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary-container text-2xs font-semibold text-on-secondary-container @sm/wallet:h-9 @sm/wallet:w-9 @sm/wallet:text-caption">
                {activeChoice === "custom" ? "TOK" : selectedMeta.symbol.slice(0, 4)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink @sm/wallet:text-sm">
                  {activeChoice === "custom" && !selectedSac
                    ? "Custom Stellar token"
                    : `${selectedMeta.name} (${selectedMeta.symbol})`}
                </p>
                <p className="text-caption tabular-nums text-muted @sm/wallet:text-xs">
                  Balance: {services.stroops.formatFriendlyAmount(selectedBalance)}{" "}
                  {selectedMeta.symbol}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleBackToTokens}
              className="shrink-0 rounded-full bg-card px-3 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:text-xs"
            >
              Change
            </button>
          </div>

          <form
            onSubmit={(e) => void handleTransferSubmit(e)}
            noValidate
            className="min-w-0 space-y-4 @sm/wallet:space-y-5"
          >
            {activeChoice === "custom" && (
              <FormField
                id="custom-sac-input"
                label="Token contract address (C…)"
                error={errors.customSac}
              >
                {(fieldProps) => (
                  <input
                    {...fieldProps}
                    {...NON_PROSE_INPUT_PROPS}
                    ref={customSacRef}
                    name="customAssetSac"
                    type="text"
                    value={effectiveCustomSac}
                    onChange={(e) => {
                      setCustomAssetSac(e.target.value);
                      clearError("customSac");
                    }}
                    placeholder="C…"
                    enterKeyHint="next"
                    className={`mt-1.5 w-full min-w-0 rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm ${
                      errors.customSac ? "border-danger" : "border-input-border"
                    }`}
                  />
                )}
              </FormField>
            )}

            <FormField id="transfer-recipient" label="Recipient address" error={errors.recipient}>
              {(fieldProps) => (
                <input
                  {...fieldProps}
                  {...NON_PROSE_INPUT_PROPS}
                  ref={recipientRef}
                  name="recipient"
                  type="text"
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value);
                    clearError("recipient");
                  }}
                  placeholder="Paste G… or C… Stellar address"
                  enterKeyHint="next"
                  required
                  className={`mt-1.5 w-full min-w-0 rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm ${
                    errors.recipient ? "border-danger" : "border-input-border"
                  }`}
                />
              )}
            </FormField>

            <FormField
              id="transfer-amount"
              label={`Amount (${selectedMeta.symbol})`}
              labelClassName="text-xs font-medium text-ink"
              labelTrailing={
                <span className="text-caption font-medium tabular-nums text-muted @sm/wallet:text-xs">
                  Available: {services.stroops.formatFriendlyAmount(selectedBalance)}{" "}
                  {selectedMeta.symbol}
                </span>
              }
              error={errors.amount}
              className="min-w-0 space-y-2"
            >
              {(fieldProps) => (
                <>
                  <input
                    {...fieldProps}
                    {...NON_PROSE_INPUT_PROPS}
                    ref={amountRef}
                    name="amount"
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="next"
                    value={amountInput}
                    onChange={(e) => {
                      setAmountInput(e.target.value);
                      clearError("amount");
                    }}
                    placeholder="0.00"
                    required
                    className={`w-full min-w-0 rounded-2xl border bg-well px-3.5 py-3 text-lg font-semibold tabular-nums text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3.5 @sm/wallet:text-xl ${
                      errors.amount ? "border-danger" : "border-input-border"
                    }`}
                  />

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 @sm/wallet:gap-2">
                    {AMOUNT_PRESETS.map((preset) => (
                      <button
                        key={preset.pct}
                        type="button"
                        data-testid={`amount-preset-${preset.pct}`}
                        disabled={availableStroops <= 0n}
                        onClick={() => handlePresetPercent(preset.pct)}
                        className="rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-secondary-container hover:text-on-secondary-container disabled:opacity-40"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </FormField>

            <div className="min-w-0">
              <label htmlFor="transfer-memo" className="block text-xs font-medium text-ink">
                Note (Optional)
              </label>
              <input
                id="transfer-memo"
                name="memo"
                type="text"
                enterKeyHint="done"
                value={memoNote}
                onChange={(e) => setMemoNote(e.target.value)}
                placeholder="What is this payment for?"
                className="mt-1.5 w-full min-w-0 rounded-2xl border border-input-border bg-well px-3.5 py-2.5 text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm"
              />
            </div>

            <button
              type="submit"
              className={fluidButtonClassName(
                "xl",
                "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
              )}
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>Review transfer</span>
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
