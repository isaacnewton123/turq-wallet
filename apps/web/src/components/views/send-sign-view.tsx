"use client";

import { Check, CheckCircle2, Copy, FileSignature, Send, XCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import type { SignedOffchainMessageResult } from "@/lib/crypto/worker-protocol";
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
import type { RiskFlag } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

type SendTab = "transfer" | "message";

export function SendSignView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { identity, accountInfo, approvals, localActivity, requestTxApproval } = useWallet();

  const activeTab: SendTab = searchParams.get("tab") === "message" ? "message" : "transfer";

  // Transfer state
  const [assetChoice, setAssetChoice] = useState<string>(NATIVE_XLM_SAC_TESTNET);
  const [customAssetSac, setCustomAssetSac] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [memoNote, setMemoNote] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);
  const [lastTxHash, setLastTxHash] = useState<string | null>(null);

  // Message signing state
  const [msgDomain, setMsgDomain] = useState("turq.local");
  const [msgText, setMsgText] = useState("");
  const [signedBundle, setSignedBundle] = useState<SignedOffchainMessageResult | null>(null);
  const [copiedSig, setCopiedSig] = useState(false);
  const [signBusy, setSignBusy] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  // Verifier state
  const [verifyDomain, setVerifyDomain] = useState("turq.local");
  const [verifyMessage, setVerifyMessage] = useState("");
  const [verifySigHex, setVerifySigHex] = useState("");
  const [verifyResult, setVerifyResult] = useState<boolean | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const selectedSac = assetChoice === "custom" ? customAssetSac.trim() : assetChoice;
  const selectedBalance = useMemo(() => {
    const found = accountInfo?.balances.find((b) => b.sac_address === selectedSac);
    return found?.amount_stroops ?? "0";
  }, [accountInfo?.balances, selectedSac]);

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

  const switchTab = (next: SendTab) => {
    router.replace(next === "message" ? "/send?tab=message" : "/send", { scroll: false });
  };

  const handleMaxAmount = () => {
    if (BigInt(selectedBalance) > 0n) {
      setAmountInput(formatStroopsToUnits7(selectedBalance).replace(/0+$/, "").replace(/\.$/, ""));
    }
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

  const handleSignOffchain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signBusy) return;
    setSignError(null);
    setSignBusy(true);
    try {
      const domainClean = msgDomain.trim() || "turq.local";
      const res = await cryptoWorker.signOffchainMessage(domainClean, msgText);
      setSignedBundle(res);
      setVerifyDomain(res.domain);
      setVerifyMessage(msgText);
      setVerifySigHex(res.signatureHex);
      setVerifyResult(null);
    } catch (err) {
      setSignError(formatActionableError(err));
    } finally {
      setSignBusy(false);
    }
  };

  const handleVerifyOffchain = async () => {
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const timestamp = signedBundle?.timestamp ?? Math.floor(Date.now() / 1000);
      const valid = await cryptoWorker.verifyOffchainMessage({
        publicKeyHex: identity.public_key_hex,
        domain: verifyDomain.trim(),
        cAddress: identity.c_address,
        timestamp,
        message: verifyMessage,
        signatureHex: verifySigHex.trim(),
      });
      setVerifyResult(valid);
    } catch (err) {
      setVerifyError(formatActionableError(err));
    }
  };

  const copySignature = async () => {
    if (!signedBundle) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(signedBundle, null, 2));
      setCopiedSig(true);
      setTimeout(() => setCopiedSig(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="mx-auto w-full max-w-[480px] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-ink">
            {activeTab === "transfer" ? "Send crypto" : "Sign a message"}
          </h1>
          <p className="text-xs text-muted">
            {activeTab === "transfer"
              ? "Zero Testnet gas fees · Signed safely on this device"
              : "Prove you own this wallet without moving any tokens"}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Send or sign mode"
          className="inline-flex rounded-lg border border-hairline bg-container p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "transfer"}
            onClick={() => switchTab("transfer")}
            className={`inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-semibold transition-colors duration-100 ${
              activeTab === "transfer"
                ? "bg-tab-active text-ink"
                : "text-muted hover:text-ink"
            }`}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Send
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "message"}
            onClick={() => switchTab("message")}
            className={`inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-semibold transition-colors duration-100 ${
              activeTab === "message"
                ? "bg-tab-active text-ink"
                : "text-muted hover:text-ink"
            }`}
          >
            <FileSignature className="h-3.5 w-3.5" aria-hidden="true" />
            Sign message
          </button>
        </div>
      </div>

      {activeTab === "transfer" ? (
        <section className="rounded-xl border border-hairline bg-card p-6 sm:p-7">
          <form onSubmit={(e) => void handleTransferSubmit(e)} className="space-y-4">
            <div className="space-y-2 rounded-lg border border-hairline bg-well p-3.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="transfer-asset" className="font-semibold text-muted">
                  Asset
                </label>
                <span className="font-mono tabular-nums text-muted">
                  Available: {formatFriendlyAmount(selectedBalance)} {selectedMeta.symbol}
                </span>
              </div>
              <select
                id="transfer-asset"
                value={assetChoice}
                onChange={(e) => setAssetChoice(e.target.value)}
                className="w-full rounded-lg border border-hairline bg-card px-3 py-2 text-sm font-medium text-ink"
              >
                <option value={NATIVE_XLM_SAC_TESTNET}>Stellar Lumens (XLM)</option>
                <option value={USDC_SAC_TESTNET}>USD Coin (USDC)</option>
                <option value="custom">Other Stellar token…</option>
              </select>
            </div>

            {assetChoice === "custom" && (
              <div>
                <label htmlFor="custom-sac-input" className="block text-xs font-semibold text-ink">
                  Token contract address (C…)
                </label>
                <input
                  id="custom-sac-input"
                  type="text"
                  value={customAssetSac}
                  onChange={(e) => setCustomAssetSac(e.target.value)}
                  placeholder="C…"
                  spellCheck={false}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 font-mono text-sm text-ink"
                />
              </div>
            )}

            <div>
              <label htmlFor="transfer-recipient" className="block text-xs font-semibold text-ink">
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
                className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 font-mono text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="transfer-amount" className="text-xs font-semibold text-ink">
                  Amount ({selectedMeta.symbol})
                </label>
                {BigInt(selectedBalance) > 0n && (
                  <button
                    type="button"
                    onClick={handleMaxAmount}
                    className="rounded-md bg-container px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-container-high"
                  >
                    Max
                  </button>
                )}
              </div>
              <input
                id="transfer-amount"
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                required
                className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-3 font-mono text-lg font-semibold tabular-nums text-ink placeholder:text-muted/50"
              />
            </div>

            <div>
              <label htmlFor="transfer-memo" className="block text-xs font-semibold text-ink">
                Note (Optional)
              </label>
              <input
                id="transfer-memo"
                type="text"
                value={memoNote}
                onChange={(e) => setMemoNote(e.target.value)}
                placeholder="What is this payment for?…"
                className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            {transferError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container"
              >
                {transferError}
              </div>
            )}

            {lastTxHash && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-secondary-container p-3.5 text-xs text-on-secondary-container"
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
              className="w-full rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
            >
              Review transfer
            </button>
          </form>
        </section>
      ) : (
        <div className="space-y-5">
          <section className="rounded-xl border border-hairline bg-card p-6 sm:p-7">
            <form onSubmit={(e) => void handleSignOffchain(e)} className="space-y-4">
              <div>
                <label htmlFor="offchain-domain" className="block text-xs font-semibold text-ink">
                  Website or app domain
                </label>
                <input
                  id="offchain-domain"
                  type="text"
                  value={msgDomain}
                  onChange={(e) => setMsgDomain(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3.5 py-2.5 font-mono text-sm text-ink"
                />
              </div>

              <div>
                <label htmlFor="offchain-message" className="block text-xs font-semibold text-ink">
                  Message to sign
                </label>
                <textarea
                  id="offchain-message"
                  rows={3}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                  placeholder="Write a statement or verification challenge…"
                  required
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-well p-3 text-sm text-ink placeholder:text-muted/60"
                />
              </div>

              {signError && (
                <div
                  role="alert"
                  className="rounded-lg border border-danger/50 bg-danger-container p-3 text-xs text-on-danger-container"
                >
                  {signError}
                </div>
              )}

              <button
                type="submit"
                disabled={signBusy || !msgText}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
              >
                <FileSignature className="h-4 w-4" aria-hidden="true" />
                {signBusy ? "Signing…" : "Sign message"}
              </button>
            </form>

            {signedBundle && (
              <div
                data-testid="signed-message-bundle"
                className="mt-5 space-y-3 rounded-lg border border-hairline bg-secondary-container p-4 text-xs text-on-secondary-container"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    Message signed! Ready to share or verify below.
                  </span>
                  <button
                    type="button"
                    onClick={() => void copySignature()}
                    className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 py-1 text-[11px] font-semibold text-ink"
                  >
                    {copiedSig ? (
                      <Check className="h-3 w-3 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    {copiedSig ? "Copied" : "Copy proof"}
                  </button>
                </div>

                <TechDetails label="View raw signature proof">
                  <pre className="max-h-44 overflow-auto font-mono text-[11px] text-ink">
                    {JSON.stringify(signedBundle, null, 2)}
                  </pre>
                </TechDetails>
              </div>
            )}
          </section>

          <section className="space-y-4 rounded-xl border border-hairline bg-card p-6 sm:p-7">
            <div>
              <h2 className="font-display text-lg font-semibold text-ink">Check a signature</h2>
              <p className="mt-0.5 text-xs text-muted">
                Verify a signed message offline. Try changing a single letter in the message to confirm tampering is caught.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="verify-domain" className="block text-xs font-semibold text-ink">
                  Domain
                </label>
                <input
                  id="verify-domain"
                  type="text"
                  value={verifyDomain}
                  onChange={(e) => setVerifyDomain(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono text-xs text-ink"
                />
              </div>
              <div>
                <label htmlFor="verify-message" className="block text-xs font-semibold text-ink">
                  Message
                </label>
                <input
                  id="verify-message"
                  type="text"
                  value={verifyMessage}
                  onChange={(e) => setVerifyMessage(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-hairline bg-well px-3 py-2 text-xs text-ink"
                />
              </div>
            </div>
            <TechDetails label="Signature data">
              <label htmlFor="verify-sig" className="block text-xs font-semibold text-ink">
                Signature hex
              </label>
              <textarea
                id="verify-sig"
                rows={2}
                value={verifySigHex}
                onChange={(e) => setVerifySigHex(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-hairline bg-well p-2.5 font-mono text-[11px] text-ink"
              />
            </TechDetails>

            {verifyError && (
              <p role="alert" className="text-xs text-danger">
                {verifyError}
              </p>
            )}

            {verifyResult !== null && (
              <div
                data-testid="verify-message-result"
                role="status"
                className={`flex items-center gap-2 rounded-lg border p-3 text-xs font-semibold ${
                  verifyResult
                    ? "border-primary/40 bg-secondary-container text-on-secondary-container"
                    : "border-danger/50 bg-danger-container text-on-danger-container"
                }`}
              >
                {verifyResult ? (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {verifyResult
                    ? "Verified — this message was genuinely signed by your wallet."
                    : "Invalid signature — the message, domain, or signature does not match."}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleVerifyOffchain()}
              disabled={!verifySigHex.trim()}
              className="w-full rounded-lg border border-hairline bg-well px-4 py-2.5 text-xs font-semibold text-ink transition-colors duration-100 hover:bg-container-high disabled:opacity-40"
            >
              Verify signature
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
