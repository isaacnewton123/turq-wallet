"use client";

import { friendlyKnownContractLabel } from "@turq/wallet-core/stroops-format";
import { AlertOctagon, ChevronRight, Droplets, Plus, Search, Send, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import {
  INITIAL_RESOURCE_STATUS,
  useWalletActions,
  useWalletAuth,
  useWalletData,
} from "../../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useFocusTransition } from "../../lib/use-focus-transition";
import type { BalanceEntry, RiskFlag } from "../../types";
import { CompactIconButton } from "../compact-target";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors, type FieldErrors } from "../form-field";
import { StatusBanner } from "../status-banner";
import { StatusMessage } from "../status-message";
import { TechDetails } from "../tech-details";

const EAGER_TOKEN_ROW_COUNT = 8;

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
  const {
    accountInfo,
    approvals,
    activity,
    accountStatus = INITIAL_RESOURCE_STATUS,
  } = useWalletData();
  const { requestTxApproval, fundFromFaucet, openFreezeModal, refreshWalletState, announceNotice } =
    useWalletActions();

  const initialAsset = navigation.searchParams.get("asset")?.trim() ?? "";
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [didClearInitialAsset, setDidClearInitialAsset] = useState(false);
  const [tokenSearch, setTokenSearch] = useState("");
  const [customAssetSac, setCustomAssetSac] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [amountDirty, setAmountDirty] = useState(false);
  const [memoNote, setMemoNote] = useState("");
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const { errors, setError, setErrors, clearError, clearAllErrors } = useFormErrors<
    "customSac" | "recipient" | "amount"
  >();
  const tokenSearchRef = useRef<HTMLInputElement>(null);
  const customSacRef = useRef<HTMLInputElement>(null);
  const recipientRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const unpauseBtnRef = useRef<HTMLButtonElement>(null);

  const isFrozen = accountInfo?.is_frozen ?? false;
  const tokenOptions = useMemo<BalanceEntry[]>(
    () => (accountInfo ? services.stroops.orderedWalletBalances(accountInfo.balances ?? []) : []),
    [accountInfo, services.stroops],
  );

  const activeChoice = useMemo<string | null>(() => {
    if (selectedChoice !== null) return selectedChoice;
    if (!didClearInitialAsset && initialAsset && services.stroops.isValidCAddress(initialAsset)) {
      const known =
        tokenOptions.some((t) => t.sac_address === initialAsset) ||
        friendlyKnownContractLabel(initialAsset) !== null;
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

  const selectedBalanceEntry = useMemo(
    () => tokenOptions.find((b) => b.sac_address === selectedSac) ?? null,
    [selectedSac, tokenOptions],
  );
  const selectedBalance = selectedBalanceEntry?.amount_stroops ?? "0";
  const isKnownToken =
    selectedBalanceEntry !== null || (activeChoice !== null && activeChoice !== "custom");
  const hasLoadedKnownBalance = accountInfo !== null && selectedBalanceEntry !== null;
  const isNativeXlm = selectedSac === services.stroops.NATIVE_XLM_SAC_TESTNET;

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
  const hasZeroKnownBalance = hasLoadedKnownBalance && isKnownToken && availableStroops <= 0n;
  const showSearchNoMatch =
    Boolean(accountInfo) &&
    Boolean(trimmedSearch) &&
    filteredTokens.length === 0 &&
    !searchMatchesCustomCAddress;

  const handleRefresh = async () => {
    if (refreshBusy) return;
    setRefreshBusy(true);
    try {
      await refreshWalletState();
    } finally {
      setRefreshBusy(false);
    }
  };

  const handleFundFromFaucet = async () => {
    if (faucetBusy) return;
    setFaucetBusy(true);
    try {
      await fundFromFaucet();
      clearError("amount");
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    } finally {
      setFaucetBusy(false);
    }
  };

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
    if (!hasLoadedKnownBalance || availableStroops <= 0n) return;
    clearError("amount");
    const part = (availableStroops * BigInt(pct)) / 100n;
    if (part <= 0n) {
      setAmountInput("0");
      return;
    }
    setAmountInput(services.stroops.formatStroopsExact(part));
  };

  const validateAmountField = (rawAmount: string): { stroops: bigint | null; error?: string } => {
    if (hasZeroKnownBalance) {
      return {
        stroops: null,
        error: isNativeXlm
          ? "Your XLM balance is 0. Get free test XLM above before sending."
          : `You have 0 ${selectedMeta.symbol} available to send.`,
      };
    }
    try {
      const parsed = services.stroops.parseUserAmountToStroops(rawAmount);
      if (hasLoadedKnownBalance && parsed > availableStroops) {
        return {
          stroops: null,
          error: `Amount exceeds your available balance of ${services.stroops.formatFriendlyAmount(availableStroops)} ${selectedMeta.symbol}.`,
        };
      }
      return { stroops: parsed };
    } catch (err) {
      return { stroops: null, error: services.formatActionableError(err) };
    }
  };

  const handleTransferSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (isFrozen) {
      announceNotice("error", "Wallet is paused. Unpause your wallet before sending tokens.");
      unpauseBtnRef.current?.focus();
      return;
    }

    const nextErrors: FieldErrors<"customSac" | "recipient" | "amount"> = {};
    if (!services.stroops.isValidCAddress(selectedSac)) {
      nextErrors.customSac = "Enter a valid Stellar token address.";
    }
    const cleanRecipient = recipient.trim();
    if (!services.stroops.isValidRecipientAddress(cleanRecipient)) {
      nextErrors.recipient = "Enter a valid Stellar wallet address.";
    }

    const amountResult = validateAmountField(amountInput);
    const stroops = amountResult.stroops;
    if (amountResult.error) {
      nextErrors.amount = amountResult.error;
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
          {isStepForm ? "Approved and signed privately on your device." : "Choose a token to send."}
        </p>
      </div>

      <StatusMessage
        politeness="assertive"
        data-testid={isFrozen ? "send-paused-guard" : undefined}
        restoreFocusTo={() => {
          if (!isStepForm) return tokenSearchRef.current;
          if (activeChoice === "custom" && !effectiveCustomSac.trim()) {
            return customSacRef.current;
          }
          return recipient.trim() ? amountRef.current : recipientRef.current;
        }}
        className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:gap-3 @sm/wallet:p-4"
      >
        {isFrozen ? (
          <>
            <div id="send-paused-guard-desc" className="flex min-w-0 flex-1 items-start gap-2.5">
              <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold">Wallet paused</p>
                <p className="leading-relaxed opacity-90">
                  Outgoing transfers are paused. Unpause your wallet before sending tokens.
                </p>
              </div>
            </div>
            <button
              ref={unpauseBtnRef}
              type="button"
              data-testid="send-unpause-btn"
              onClick={openFreezeModal}
              className={fluidButtonClassName(
                "md",
                "shrink-0 self-start rounded-full bg-danger px-3.5 text-xs font-semibold text-on-danger transition-opacity duration-150 hover:opacity-90 @sm/wallet:self-auto @sm/wallet:px-4",
              )}
            >
              Unpause wallet
            </button>
          </>
        ) : null}
      </StatusMessage>

      {!isStepForm ? (
        <section
          data-testid="send-step-select"
          className="surface-sheet min-w-0 space-y-3.5 overflow-clip p-4 @sm/wallet:space-y-4 @sm/wallet:p-5 @md/wallet:p-6"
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
              placeholder="Search by token name, symbol, or address"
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

          {accountStatus.error && (
            <StatusBanner
              tone="alert"
              live={false}
              data-testid="send-account-error"
              className="flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4"
            >
              <p className="min-w-0 leading-relaxed">{accountStatus.error}</p>
              <button
                type="button"
                data-testid="send-account-retry-btn"
                onClick={() => void handleRefresh()}
                disabled={refreshBusy}
                className={fluidButtonClassName(
                  "md-to-lg-wallet",
                  "shrink-0 rounded-full bg-surface px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50",
                )}
              >
                Retry
              </button>
            </StatusBanner>
          )}

          {filteredTokens.length > 0 ? (
            <ul role="list" className="m-0 list-none divide-y divide-hairline p-0">
              {filteredTokens.map((entry, idx) => {
                const meta = services.stroops.friendlyAssetMeta(entry.sac_address, entry.asset);
                return (
                  <li
                    key={entry.sac_address}
                    className={idx >= EAGER_TOKEN_ROW_COUNT ? "turq-deferred-row" : undefined}
                  >
                    <button
                      type="button"
                      data-testid={`select-token-${entry.sac_address}`}
                      onClick={() => handleSelectKnownToken(entry.sac_address)}
                      className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl px-1.5 py-3 text-left transition-colors duration-150 hover:bg-well @sm/wallet:px-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-caption font-semibold text-on-secondary-container"
                        >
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
                  </li>
                );
              })}
            </ul>
          ) : searchMatchesCustomCAddress ? (
            <button
              type="button"
              data-testid="select-token-search-custom"
              onClick={() => handleSelectCustomToken(trimmedSearch)}
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl border border-primary/35 bg-secondary-container px-4 py-3.5 text-left transition-colors duration-150 hover:border-primary"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-primary">Use custom token</p>
                <p className="mt-0.5 truncate font-mono text-xs text-ink" translate="no">
                  {trimmedSearch}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            </button>
          ) : null}

          <StatusMessage
            debounceMs={300}
            messageKey={showSearchNoMatch ? trimmedSearch : null}
            className="rounded-2xl bg-well p-4 text-center text-xs text-muted @sm/wallet:p-5"
          >
            {showSearchNoMatch ? (
              <>
                No tokens matched &ldquo;{trimmedSearch}&rdquo;. Try another name or symbol, or
                paste a token address.
              </>
            ) : null}
          </StatusMessage>

          <StatusMessage
            data-testid={
              !accountInfo && accountStatus.loading ? "send-balances-loading" : undefined
            }
            className="rounded-2xl bg-well p-4 text-center text-xs text-muted @sm/wallet:p-5"
          >
            {!accountInfo && accountStatus.loading ? "Loading balances…" : null}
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
                  <p className="text-xs text-muted">Send a token using its Stellar token address</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            </button>
          </div>
        </section>
      ) : (
        <section
          data-testid="send-step-form"
          className="surface-sheet min-w-0 overflow-clip p-4 @sm/wallet:p-6 @md/wallet:p-8"
        >
          <div className="mb-4 flex min-w-0 items-center justify-between gap-2.5 rounded-2xl bg-well p-3 @sm/wallet:mb-5 @sm/wallet:gap-3 @sm/wallet:p-3.5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 @sm/wallet:gap-3">
              <span
                aria-hidden="true"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary-container text-2xs font-semibold text-on-secondary-container @sm/wallet:h-9 @sm/wallet:w-9 @sm/wallet:text-caption"
              >
                {activeChoice === "custom" ? "TOK" : selectedMeta.symbol.slice(0, 4)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink @sm/wallet:text-sm">
                  {activeChoice === "custom" && !selectedSac
                    ? "Custom Stellar token"
                    : `${selectedMeta.name} (${selectedMeta.symbol})`}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="send-back-to-tokens"
              onClick={handleBackToTokens}
              className="shrink-0 rounded-full bg-card px-3 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:text-xs"
            >
              Change
            </button>
          </div>

          {accountStatus.error && (
            <StatusBanner
              tone="alert"
              live={false}
              data-testid="send-account-error"
              className="mb-4 flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/wallet:mb-5 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4"
            >
              <p className="min-w-0 leading-relaxed">{accountStatus.error}</p>
              <button
                type="button"
                data-testid="send-account-retry-btn"
                onClick={() => void handleRefresh()}
                disabled={refreshBusy}
                className={fluidButtonClassName(
                  "md-to-lg-wallet",
                  "shrink-0 rounded-full bg-surface px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50",
                )}
              >
                Retry
              </button>
            </StatusBanner>
          )}

          <StatusMessage
            politeness="polite"
            data-testid={hasZeroKnownBalance ? "send-zero-balance-guard" : undefined}
            restoreFocusTo={() => (recipient.trim() ? amountRef.current : recipientRef.current)}
            className={
              hasZeroKnownBalance
                ? "mb-4 flex min-w-0 flex-col gap-2.5 rounded-2xl border border-caution/35 bg-well p-3.5 text-xs @sm/wallet:mb-5 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:gap-3 @sm/wallet:p-4"
                : "mb-4 rounded-2xl bg-well p-3.5 text-center text-xs text-muted @sm/wallet:mb-5 @sm/wallet:p-4"
            }
          >
            {hasZeroKnownBalance ? (
              <>
                <div className="min-w-0 space-y-0.5">
                  <p className="font-semibold text-ink">
                    {isNativeXlm
                      ? "Your XLM balance is 0"
                      : `No ${selectedMeta.symbol} available to send`}
                  </p>
                  <p className="leading-relaxed text-muted">
                    {isNativeXlm
                      ? "Add free test XLM before sending a transfer."
                      : `Receive ${selectedMeta.symbol} first or choose another token.`}
                  </p>
                </div>
                {isNativeXlm && (
                  <button
                    type="button"
                    data-testid="send-faucet-btn"
                    onClick={() => void handleFundFromFaucet()}
                    aria-disabled={faucetBusy}
                    className={fluidButtonClassName(
                      "md",
                      "shrink-0 gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
                    )}
                  >
                    <Droplets className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{faucetBusy ? "Adding test XLM…" : "Get free test XLM"}</span>
                  </button>
                )}
              </>
            ) : !accountInfo && isKnownToken && accountStatus.loading ? (
              "Loading balance…"
            ) : null}
          </StatusMessage>

          <form
            onSubmit={(e) => void handleTransferSubmit(e)}
            noValidate
            className="min-w-0 space-y-4 @sm/wallet:space-y-5"
          >
            {activeChoice === "custom" && (
              <div className="min-w-0 space-y-1.5">
                <FormField
                  id="custom-sac-input"
                  label="Token address"
                  hint="Paste the token address from the issuer or app."
                  error={errors.customSac}
                  required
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
                      placeholder="Paste Stellar token address"
                      enterKeyHint="next"
                      className={`mt-1.5 w-full min-w-0 rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm ${
                        errors.customSac ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>
                <TechDetails label="Token address format" testId="custom-token-format-details">
                  <p className="leading-relaxed">
                    56-character Stellar token contract address (starts with{" "}
                    <code className="font-mono text-ink" translate="no">
                      C…
                    </code>
                    ).
                  </p>
                </TechDetails>
              </div>
            )}

            <div className="min-w-0 space-y-1.5">
              <FormField
                id="transfer-recipient"
                label="Recipient address"
                hint="Paste any Stellar wallet address."
                error={errors.recipient}
              >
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
                    placeholder="Paste Stellar wallet address"
                    enterKeyHint="next"
                    required
                    className={`mt-1.5 w-full min-w-0 rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm ${
                      errors.recipient ? "border-danger" : "border-input-border"
                    }`}
                  />
                )}
              </FormField>
              <TechDetails label="Address format details" testId="recipient-format-details">
                <p className="leading-relaxed">
                  Supports standard Stellar accounts (
                  <code className="font-mono text-ink" translate="no">
                    G…
                  </code>
                  ) and Stellar Smart Accounts (
                  <code className="font-mono text-ink" translate="no">
                    C…
                  </code>
                  ).
                </p>
              </TechDetails>
            </div>

            <FormField
              id="transfer-amount"
              label={`Amount (${selectedMeta.symbol})`}
              labelClassName="text-xs font-medium text-ink"
              labelTrailing={
                hasLoadedKnownBalance ? (
                  <span className="text-caption font-medium tabular-nums text-muted @sm/wallet:text-xs">
                    Available: {services.stroops.formatFriendlyAmount(selectedBalance)}{" "}
                    {selectedMeta.symbol}
                  </span>
                ) : isKnownToken ? (
                  <span className="text-caption font-medium text-muted @sm/wallet:text-xs">
                    {accountStatus.loading ? "Loading balance…" : "Balance unavailable"}
                  </span>
                ) : (
                  <span className="text-caption font-medium text-muted @sm/wallet:text-xs">
                    Balance not tracked
                  </span>
                )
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
                      setAmountDirty(true);
                      clearError("amount");
                    }}
                    onBlur={() => {
                      if (!amountDirty) return;
                      const result = validateAmountField(amountInput);
                      if (result.error) {
                        setError("amount", result.error);
                      } else {
                        clearError("amount");
                      }
                    }}
                    placeholder="0.00"
                    required
                    className={`w-full min-w-0 rounded-2xl border bg-well px-3.5 py-3 text-lg font-semibold tabular-nums text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3.5 @sm/wallet:text-xl ${
                      errors.amount ? "border-danger" : "border-input-border"
                    }`}
                  />

                  {isKnownToken && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 @sm/wallet:gap-2">
                      {AMOUNT_PRESETS.map((preset) => (
                        <button
                          key={preset.pct}
                          type="button"
                          data-testid={`amount-preset-${preset.pct}`}
                          disabled={!hasLoadedKnownBalance || availableStroops <= 0n}
                          onClick={() => handlePresetPercent(preset.pct)}
                          className="rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink transition-colors duration-150 hover:bg-secondary-container hover:text-on-secondary-container disabled:opacity-40"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </FormField>

            <FormField
              id="transfer-memo"
              label="Note (Optional)"
              hint="Saved only in your local wallet activity. Not sent on-chain."
            >
              {(fieldProps) => (
                <input
                  {...fieldProps}
                  name="memo"
                  type="text"
                  enterKeyHint="done"
                  value={memoNote}
                  onChange={(e) => setMemoNote(e.target.value)}
                  placeholder="What is this payment for?"
                  className="mt-1.5 w-full min-w-0 rounded-2xl border border-input-border bg-well px-3.5 py-2.5 text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm"
                />
              )}
            </FormField>

            <button
              type="submit"
              aria-disabled={isFrozen || undefined}
              aria-describedby={isFrozen ? "send-paused-guard-desc" : undefined}
              className={fluidButtonClassName(
                "xl",
                "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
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
