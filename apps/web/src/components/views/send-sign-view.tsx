"use client";

import { Plus, Send } from "lucide-react";
import { useSearchParams } from "next/navigation";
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
  const searchParams = useSearchParams();
  const { identity, accountInfo, approvals, localActivity, requestTxApproval } = useWallet();

  const initialAsset = searchParams.get("asset")?.trim() ?? "";
  const [userAssetChoice, setUserAssetChoice] = useState<string | null>(null);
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

  const assetChoice = useMemo(() => {
    if (userAssetChoice !== null) return userAssetChoice;
    if (initialAsset && isValidCAddress(initialAsset)) {
      const known = tokenOptions.some((t) => t.sac_address === initialAsset);
      return known ? initialAsset : "custom";
    }
    return NATIVE_XLM_SAC_TESTNET;
  }, [initialAsset, tokenOptions, userAssetChoice]);

  const effectiveCustomSac =
    customAssetSac ||
    (assetChoice === "custom" && initialAsset && isValidCAddress(initialAsset) ? initialAsset : "");

  const selectedSac = assetChoice === "custom" ? effectiveCustomSac.trim() : assetChoice;
  const selectedBalance = useMemo(() => {
    const found = tokenOptions.find((b) => b.sac_address === selectedSac);
    return found?.amount_stroops ?? "0";
  }, [selectedSac, tokenOptions]);

  const selectedMeta = friendlyAssetMeta(selectedSac);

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
    <div className="mx-auto w-full max-w-[520px] space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-ink sm:text-[26px]">Send crypto</h1>
        <p className="mt-1 text-xs text-muted">
          Zero Testnet gas fees · Signed safely on this device
        </p>
      </div>

      <section className="surface-sheet p-6 sm:p-8">
        <form onSubmit={(e) => void handleTransferSubmit(e)} className="space-y-5">
          {/* Tactile Token Card Picker (No Dropdown) */}
          <div className="space-y-2.5">
            <span className="block text-xs font-medium text-ink">Choose token</span>
            <div
              role="radiogroup"
              aria-label="Choose token to send"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              {tokenOptions.map((entry) => {
                const meta = friendlyAssetMeta(entry.sac_address, entry.asset);
                const active = assetChoice === entry.sac_address;
                return (
                  <button
                    key={entry.sac_address}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`select-token-${entry.sac_address}`}
                    onClick={() => setUserAssetChoice(entry.sac_address)}
                    className={`flex items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-3 text-left transition-colors duration-150 ${
                      active
                        ? "border-primary bg-secondary-container/70 text-ink"
                        : "border-hairline bg-well text-ink hover:bg-container-high"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-card text-[11px] font-semibold text-primary">
                        {meta.symbol.slice(0, 4)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-ink">{meta.symbol}</p>
                        <p className="truncate text-[11px] text-muted">{meta.name}</p>
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-muted">
                      {formatFriendlyAmount(entry.amount_stroops)}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                role="radio"
                aria-checked={assetChoice === "custom"}
                data-testid="select-token-custom"
                onClick={() => setUserAssetChoice("custom")}
                className={`flex items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-left transition-colors duration-150 ${
                  assetChoice === "custom"
                    ? "border-primary bg-secondary-container/70 text-ink"
                    : "border-hairline bg-well text-muted hover:bg-container-high hover:text-ink"
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-card text-primary">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-ink">Custom token</p>
                  <p className="text-[11px] text-muted">Enter contract C…</p>
                </div>
              </button>
            </div>
          </div>

          {assetChoice === "custom" && (
            <div>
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
                className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-4 py-3 font-mono text-sm text-ink"
              />
            </div>
          )}

          <div>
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
              className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-4 py-3 font-mono text-sm text-ink placeholder:text-muted/60"
            />
          </div>

          <div className="space-y-2">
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
              className="w-full rounded-2xl border border-hairline bg-well px-4 py-3.5 text-xl font-semibold tabular-nums text-ink placeholder:text-muted/50"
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

          <div>
            <label htmlFor="transfer-memo" className="block text-xs font-medium text-ink">
              Note (Optional)
            </label>
            <input
              id="transfer-memo"
              type="text"
              value={memoNote}
              onChange={(e) => setMemoNote(e.target.value)}
              placeholder="What is this payment for?…"
              className="mt-1.5 w-full rounded-2xl border border-hairline bg-well px-4 py-3 text-sm text-ink placeholder:text-muted/60"
            />
          </div>

          {transferError && (
            <div
              role="alert"
              className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container"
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
    </div>
  );
}
