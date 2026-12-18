"use client";

import { ArrowLeft, ChevronRight, Plus, Search, Send, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { formatActionableError } from "@/lib/api-client";
import { encodeTypedScVal } from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatFriendlyAmount,
  formatStroopsToUnits7,
  friendlyAssetMeta,
  isValidCAddress,
  isValidRecipientAddress,
  parseUnits7ToStroops,
  stellarLabTxUrl,
} from "@/lib/stroops";
import type { BalanceEntry, RiskFlag } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

const AMOUNT_PRESETS = [
  { label: "25%", pct: 25 },
  { label: "50%", pct: 50 },
  { label: "75%", pct: 75 },
  { label: "Max", pct: 100 },
] as const;

export function SendSignView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { identity, accountInfo, approvals, localActivity, requestTxApproval } = useWallet();

  const initialAsset = searchParams.get("asset")?.trim() ?? "";
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [didClearInitialAsset, setDidClearInitialAsset] = useState(false);
  const [tokenSearch, setTokenSearch] = useState("");
  const [customAssetSac, setCustomAssetSac] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [memoNote, setMemoNote] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);
  const [lastTxHash, setLastTxHash] = useState<string | null>(null);

  const tokenOptions = useMemo<BalanceEntry[]>(() => {
    const existing = accountInfo?.balances ?? [];
    const bySac = new Map(existing.map((b) => [b.sac_address, b]));
    const list: BalanceEntry[] = [
      bySac.get(NATIVE_XLM_SAC_TESTNET) ?? {
        asset: "XLM",
        sac_address: NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "0",
        display: "0.0000000",
      },
      bySac.get(USDC_SAC_TESTNET) ?? {
        asset: "USDC",
        sac_address: USDC_SAC_TESTNET,
        amount_stroops: "0",
        display: "0.0000000",
      },
    ];
    for (const entry of existing) {
      if (
        entry.sac_address !== NATIVE_XLM_SAC_TESTNET &&
        entry.sac_address !== USDC_SAC_TESTNET
      ) {
        list.push(entry);
      }
    }
    return list;
  }, [accountInfo?.balances]);

  const activeChoice = useMemo<string | null>(() => {
    if (selectedChoice !== null) return selectedChoice;
    if (!didClearInitialAsset && initialAsset && isValidCAddress(initialAsset)) {
      const known = tokenOptions.some((t) => t.sac_address === initialAsset);
      return known ? initialAsset : "custom";
    }
    return null;
  }, [didClearInitialAsset, initialAsset, selectedChoice, tokenOptions]);

  const effectiveCustomSac =
    customAssetSac ||
    (activeChoice === "custom" &&
    !didClearInitialAsset &&
    initialAsset &&
    isValidCAddress(initialAsset)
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
      : friendlyAssetMeta(selectedSac || NATIVE_XLM_SAC_TESTNET);

  const trimmedSearch = tokenSearch.trim();
  const filteredTokens = useMemo(() => {
    const q = tokenSearch.trim().toLowerCase();
    if (!q) return tokenOptions;
    return tokenOptions.filter((entry) => {
      const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
      return (
        meta.symbol.toLowerCase().includes(q) ||
        meta.name.toLowerCase().includes(q) ||
        entry.asset.toLowerCase().includes(q) ||
        entry.sac_address.toLowerCase().includes(q)
      );
    });
  }, [tokenOptions, tokenSearch]);

  const searchMatchesCustomCAddress =
    filteredTokens.length === 0 && isValidCAddress(trimmedSearch);

  const knownRecipients = useMemo(() => {
    const set = new Set<string>();
    for (const a of approvals) {
      if (a.status === "APPROVED_SETTLED" && a.recipient) {
        set.add(a.recipient);
      }
    }
    return set;
  }, [approvals]);

  if (!identity) return null;

  const availableStroops = BigInt(selectedBalance || "0");
  const isStepForm = activeChoice !== null;

  const handleSelectKnownToken = (sac: string) => {
    setSelectedChoice(sac);
    setTransferError(null);
    setLastTxHash(null);
  };

  const handleSelectCustomToken = (prefillSac?: string) => {
    if (prefillSac !== undefined) {
      setCustomAssetSac(prefillSac);
    }
    setSelectedChoice("custom");
    setTransferError(null);
    setLastTxHash(null);
  };

  const handleBackToTokens = () => {
    setSelectedChoice(null);
    setDidClearInitialAsset(true);
    setTransferError(null);
    setLastTxHash(null);
    if (initialAsset) {
      router.replace("/send", { scroll: false });
    }
  };

  const handlePresetPercent = (pct: number) => {
    if (availableStroops <= 0n) return;
    const part = (availableStroops * BigInt(pct)) / 100n;
    if (part <= 0n) {
      setAmountInput("0");
      return;
    }
    setAmountInput(formatStroopsToUnits7(part).replace(/\.?0+$/, ""));
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    setLastTxHash(null);

    if (!isValidCAddress(selectedSac)) {
      setTransferError("Enter a valid token contract address starting with C.");
      return;
    }
    const cleanRecipient = recipient.trim();
    if (!isValidRecipientAddress(cleanRecipient)) {
      setTransferError("Enter a valid Stellar wallet address starting with G or C.");
      return;
    }

    let stroops: bigint;
    try {
      stroops = parseUnits7ToStroops(amountInput);
    } catch (err) {
      setTransferError(formatActionableError(err));
      return;
    }

    const riskFlags: RiskFlag[] = [];
    if (!knownRecipients.has(cleanRecipient) && localActivity.length > 0) {
      riskFlags.push("NEW_RECIPIENT");
    }
    if (stroops >= 10_000_000_000n) {
      riskFlags.push("LARGE_AMOUNT");
    }

    const noteSuffix = memoNote.trim() ? ` (${memoNote.trim()})` : "";

    const receipt = await requestTxApproval({
      originLabel: "Send tokens",
      contractId: selectedSac,
      method: "transfer",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", cleanRecipient),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Send ${formatFriendlyAmount(stroops)} ${selectedMeta.symbol} to ${cleanRecipient}${noteSuffix}`,
      balanceDeltaLabel: `-${formatFriendlyAmount(stroops)} ${selectedMeta.symbol}`,
      riskFlags,
      activityKind: "transfer",
      activityAmountStroops: stroops.toString(),
    });

    if (receipt) {
      setLastTxHash(receipt.tx_hash);
      setAmountInput("");
    }
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[520px] space-y-6">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold text-ink sm:text-[28px]">Send crypto</h1>
        <p className="mt-1 text-xs text-muted">
          {isStepForm
            ? "Zero Testnet gas fees · Signed safely on this device"
            : "Choose a token to send · Zero Testnet gas fees"}
        </p>
      </div>

      {!isStepForm ? (
        <section
          data-testid="send-step-select"
          className="surface-sheet min-w-0 space-y-4 overflow-hidden p-5 sm:p-6"
        >
          <div className="relative flex min-w-0 items-center">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted"
              aria-hidden="true"
            />
            <label htmlFor="send-token-search" className="sr-only">
              Search tokens
            </label>
            <input
              id="send-token-search"
              data-testid="send-token-search"
              type="text"
              value={tokenSearch}
              onChange={(e) => setTokenSearch(e.target.value)}
              placeholder="Search by name, symbol, or C… address…"
              spellCheck={false}
              className="w-full min-w-0 rounded-2xl border border-hairline bg-well py-2.5 pl-10 pr-9 text-sm text-ink placeholder:text-muted/60"
            />
            {tokenSearch && (
              <button
                type="button"
                onClick={() => setTokenSearch("")}
                aria-label="Clear token search"
                className="absolute right-2.5 rounded-full p-1 text-muted transition-colors duration-150 hover:bg-card hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {filteredTokens.length > 0 ? (
            <div className="divide-y divide-hairline">
              {filteredTokens.map((entry) => {
                const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
                return (
                  <button
                    key={entry.sac_address}
                    type="button"
                    data-testid={`select-token-${entry.sac_address}`}
                    onClick={() => handleSelectKnownToken(entry.sac_address)}
                    className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl px-2 py-3 text-left transition-colors duration-150 hover:bg-well/80"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-[11px] font-semibold text-on-secondary-container">
                        {meta.symbol.slice(0, 4)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{meta.name}</p>
                        <p className="truncate text-xs text-muted">{meta.symbol}</p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums text-ink">
                        {formatFriendlyAmount(entry.amount_stroops)}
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
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-secondary-container/40 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-secondary-container/60"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-primary">Use custom token contract</p>
                <p className="mt-0.5 truncate font-mono text-xs text-ink" translate="no">
                  {trimmedSearch}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            </button>
          ) : (
            <div className="rounded-2xl bg-well p-5 text-center text-xs text-muted">
              No tokens matched &ldquo;{trimmedSearch}&rdquo;. Try another symbol or paste a valid{" "}
              <code className="font-mono text-ink">C…</code> contract address.
            </div>
          )}

          <div className="border-t border-hairline pt-3">
            <button
              type="button"
              data-testid="select-token-custom"
              onClick={() => handleSelectCustomToken()}
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-2xl px-2 py-2.5 text-left transition-colors duration-150 hover:bg-well/80"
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
          className="surface-sheet min-w-0 overflow-hidden p-6 sm:p-8"
        >
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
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

          <div className="mb-5 flex min-w-0 items-center justify-between gap-3 rounded-2xl bg-well p-3.5">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-[11px] font-semibold text-on-secondary-container">
                {activeChoice === "custom" ? "TOK" : selectedMeta.symbol.slice(0, 4)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">
                  {activeChoice === "custom" && !selectedSac
                    ? "Custom Stellar token"
                    : `${selectedMeta.name} (${selectedMeta.symbol})`}
                </p>
                <p className="text-xs tabular-nums text-muted">
                  Balance: {formatFriendlyAmount(selectedBalance)} {selectedMeta.symbol}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleBackToTokens}
              className="shrink-0 rounded-full bg-card px-3 py-1 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
            >
              Change
            </button>
          </div>

          <form onSubmit={(e) => void handleTransferSubmit(e)} className="min-w-0 space-y-5">
            {activeChoice === "custom" && (
              <div className="min-w-0">
                <label htmlFor="custom-sac-input" className="block text-xs font-medium text-ink">
                  Token contract address (C…)
                </label>
                <input
                  id="custom-sac-input"
                  type="text"
                  value={effectiveCustomSac}
                  onChange={(e) => setCustomAssetSac(e.target.value)}
                  placeholder="C…"
                  spellCheck={false}
                  className="mt-1.5 w-full min-w-0 rounded-2xl border border-hairline bg-well px-4 py-3 font-mono text-sm text-ink"
                />
              </div>
            )}

            <div className="min-w-0">
              <label htmlFor="transfer-recipient" className="block text-xs font-medium text-ink">
                Recipient address
              </label>
              <input
                id="transfer-recipient"
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="Paste G… or C… Stellar address…"
                spellCheck={false}
                required
                className="mt-1.5 w-full min-w-0 rounded-2xl border border-hairline bg-well px-4 py-3 font-mono text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="transfer-amount" className="text-xs font-medium text-ink">
                  Amount ({selectedMeta.symbol})
                </label>
                <span className="text-xs font-medium tabular-nums text-muted">
                  Available: {formatFriendlyAmount(selectedBalance)} {selectedMeta.symbol}
                </span>
              </div>

              <input
                id="transfer-amount"
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                required
                className="w-full min-w-0 rounded-2xl border border-hairline bg-well px-4 py-3.5 text-xl font-semibold tabular-nums text-ink placeholder:text-muted/50"
              />

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {AMOUNT_PRESETS.map((preset) => (
                  <button
                    key={preset.pct}
                    type="button"
                    data-testid={`amount-preset-${preset.pct}`}
                    disabled={availableStroops <= 0n}
                    onClick={() => handlePresetPercent(preset.pct)}
                    className="rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink transition-colors duration-150 hover:bg-secondary-container hover:text-on-secondary-container disabled:opacity-40"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-w-0">
              <label htmlFor="transfer-memo" className="block text-xs font-medium text-ink">
                Note (Optional)
              </label>
              <input
                id="transfer-memo"
                type="text"
                value={memoNote}
                onChange={(e) => setMemoNote(e.target.value)}
                placeholder="What is this payment for?…"
                className="mt-1.5 w-full min-w-0 rounded-2xl border border-hairline bg-well px-4 py-3 text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            {transferError && (
              <div
                role="alert"
                className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
              >
                {transferError}
              </div>
            )}

            {lastTxHash && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-secondary-container p-4 text-xs text-on-secondary-container"
              >
                <span className="font-semibold">Transfer sent!</span>
                <a
                  href={stellarLabTxUrl(lastTxHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline"
                >
                  View receipt
                </a>
              </div>
            )}

            <button
              type="submit"
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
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
