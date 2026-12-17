"use client";

import { CheckCircle2, FileSignature, Send, ShieldCheck, XCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import type { SignedOffchainMessageResult } from "@/lib/crypto/worker-protocol";
import { encodeTypedScVal } from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatStroopsToUnits7,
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
  const [signBusy, setSignBusy] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  // Interactive verifier state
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

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    setLastTxHash(null);

    if (!isValidCAddress(selectedSac)) {
      setTransferError("Asset SAC must be a valid Soroban C… contract address.");
      return;
    }
    const cleanRecipient = recipient.trim();
    if (!isValidRecipientAddress(cleanRecipient)) {
      setTransferError("Recipient must be a valid Stellar G… classic or C… contract address.");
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

    const assetSymbol =
      selectedSac === NATIVE_XLM_SAC_TESTNET
        ? "XLM"
        : selectedSac === USDC_SAC_TESTNET
          ? "USDC"
          : "SAC";
    const noteSuffix = memoNote.trim() ? ` (${memoNote.trim()})` : "";

    const receipt = await requestTxApproval({
      originLabel: "Turq Wallet Transfer",
      contractId: selectedSac,
      method: "transfer",
      args: [
        encodeTypedScVal("address", identity.c_address),
        encodeTypedScVal("address", cleanRecipient),
        encodeTypedScVal("i128", stroops.toString()),
      ],
      summary: `Transfer ${formatStroopsToUnits7(stroops)} ${assetSymbol} to ${cleanRecipient}${noteSuffix}`,
      balanceDeltaLabel: `-${formatStroopsToUnits7(stroops)} ${assetSymbol}`,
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-ink">Send & Sign</h1>
          <p className="text-sm text-muted">
            Authorize fee-sponsored SAC transfers or sign domain-separated off-chain messages.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Send and Sign mode"
          className="inline-flex rounded-lg border border-hairline bg-slate-panel p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "transfer"}
            onClick={() => switchTab("transfer")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "transfer" ? "bg-elevated text-turq" : "text-muted hover:text-ink"
            }`}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Sponsored Transfer
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "message"}
            onClick={() => switchTab("message")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "message" ? "bg-elevated text-turq" : "text-muted hover:text-ink"
            }`}
          >
            <FileSignature className="h-3.5 w-3.5" aria-hidden="true" />
            Off-Chain Message (ML-DSA-65)
          </button>
        </div>
      </div>

      {activeTab === "transfer" ? (
        <section className="rounded-2xl border border-hairline bg-slate-panel p-6">
          <form onSubmit={(e) => void handleTransferSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="transfer-asset" className="block text-xs font-medium text-ink">
                  Asset SAC Contract
                </label>
                <select
                  id="transfer-asset"
                  value={assetChoice}
                  onChange={(e) => setAssetChoice(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-elevated px-3 py-2 text-sm text-ink"
                >
                  <option value={NATIVE_XLM_SAC_TESTNET}>XLM (Native SAC)</option>
                  <option value={USDC_SAC_TESTNET}>USDC (Testnet SAC)</option>
                  <option value="custom">Custom SAC Contract…</option>
                </select>
              </div>

              <div className="flex flex-col justify-end rounded-lg border border-hairline bg-obsidian/70 px-3.5 py-2 text-xs">
                <span className="text-muted">Available Balance</span>
                <span className="mt-0.5 font-mono text-base font-semibold tabular-nums text-turq">
                  {formatStroopsToUnits7(selectedBalance)}
                </span>
              </div>
            </div>

            {assetChoice === "custom" && (
              <div>
                <label htmlFor="custom-sac-input" className="block text-xs font-medium text-ink">
                  Custom SAC Contract Address (C…)
                </label>
                <input
                  id="custom-sac-input"
                  type="text"
                  value={customAssetSac}
                  onChange={(e) => setCustomAssetSac(e.target.value)}
                  placeholder="C…"
                  spellCheck={false}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
            )}

            <div>
              <label htmlFor="transfer-recipient" className="block text-xs font-medium text-ink">
                Recipient Stellar Address (G… or C…)
              </label>
              <input
                id="transfer-recipient"
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="G… or C…"
                spellCheck={false}
                required
                className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm text-ink placeholder:text-muted/60"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="transfer-amount" className="block text-xs font-medium text-ink">
                  Amount (up to 7 decimal places)
                </label>
                <input
                  id="transfer-amount"
                  type="text"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  placeholder="12.5"
                  required
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm tabular-nums text-ink placeholder:text-muted/60"
                />
              </div>
              <div>
                <label htmlFor="transfer-memo" className="block text-xs font-medium text-ink">
                  Note (Optional local label)
                </label>
                <input
                  id="transfer-memo"
                  type="text"
                  value={memoNote}
                  onChange={(e) => setMemoNote(e.target.value)}
                  placeholder="Invoice #42…"
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 text-sm text-ink placeholder:text-muted/60"
                />
              </div>
            </div>

            {transferError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger"
              >
                {transferError}
              </div>
            )}

            {lastTxHash && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-turq/40 bg-turq/10 p-3 text-xs text-turq"
              >
                <span>Transfer settled: {lastTxHash}</span>
                <a
                  href={stellarLabTxUrl(lastTxHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline"
                >
                  View in Stellar Lab
                </a>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2.5 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Review & Sign Transfer
              </button>
            </div>
          </form>
        </section>
      ) : (
        <div className="space-y-6">
          <section className="rounded-2xl border border-hairline bg-slate-panel p-6">
            <form onSubmit={(e) => void handleSignOffchain(e)} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">
                  Sign Off-Chain Message (FIPS 204 Context Separation)
                </h2>
                <span className="rounded border border-turq/30 bg-turq/10 px-2 py-0.5 font-mono text-[11px] text-turq">
                  ctx: turq:message:v1
                </span>
              </div>

              <div>
                <label htmlFor="offchain-domain" className="block text-xs font-medium text-ink">
                  Origin / Domain Scope
                </label>
                <input
                  id="offchain-domain"
                  type="text"
                  value={msgDomain}
                  onChange={(e) => setMsgDomain(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm text-ink"
                />
              </div>

              <div>
                <label htmlFor="offchain-message" className="block text-xs font-medium text-ink">
                  Message Payload (UTF-8)
                </label>
                <textarea
                  id="offchain-message"
                  rows={3}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                  placeholder="Authenticate quantum session or attest statement…"
                  required
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian p-3 text-sm text-ink placeholder:text-muted/60"
                />
              </div>

              {signError && (
                <div
                  role="alert"
                  className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger"
                >
                  {signError}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={signBusy || !msgText}
                  className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <FileSignature className="h-4 w-4" aria-hidden="true" />
                  {signBusy ? "Signing with ML-DSA-65…" : "Sign Message (ML-DSA-65)"}
                </button>
              </div>
            </form>

            {signedBundle && (
              <div
                data-testid="signed-message-bundle"
                className="mt-5 space-y-2 rounded-xl border border-hairline bg-obsidian/80 p-4 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-turq">
                    Signed Attestation Bundle (3,309-byte ML-DSA-65 Signature)
                  </span>
                  <span className="font-mono text-muted">timestamp: {signedBundle.timestamp}</span>
                </div>
                <pre className="max-h-48 overflow-auto font-mono text-[11px] text-ink">
                  {JSON.stringify(signedBundle, null, 2)}
                </pre>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
            <h2 className="text-base font-semibold text-ink">Offline ML-DSA-65 Verifier</h2>
            <p className="text-xs text-muted">
              Verify any <code className="font-mono text-turq">turq:message:v1</code> signature locally in WebAssembly—modify the message text to test tamper detection.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="verify-domain" className="block text-xs font-medium text-ink">
                  Expected Domain
                </label>
                <input
                  id="verify-domain"
                  type="text"
                  value={verifyDomain}
                  onChange={(e) => setVerifyDomain(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs text-ink"
                />
              </div>
              <div>
                <label htmlFor="verify-message" className="block text-xs font-medium text-ink">
                  Message to Verify
                </label>
                <input
                  id="verify-message"
                  type="text"
                  value={verifyMessage}
                  onChange={(e) => setVerifyMessage(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 text-xs text-ink"
                />
              </div>
            </div>
            <div>
              <label htmlFor="verify-sig" className="block text-xs font-medium text-ink">
                Signature Hex (6,618 chars)
              </label>
              <textarea
                id="verify-sig"
                rows={2}
                value={verifySigHex}
                onChange={(e) => setVerifySigHex(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian p-2.5 font-mono text-[11px] text-ink"
              />
            </div>

            {verifyError && (
              <p role="alert" className="text-xs text-danger">
                {verifyError}
              </p>
            )}

            {verifyResult !== null && (
              <div
                data-testid="verify-message-result"
                role="status"
                className={`flex items-center gap-2 rounded-lg border p-3 text-xs font-medium ${
                  verifyResult
                    ? "border-turq/40 bg-turq/10 text-turq"
                    : "border-danger/50 bg-danger/10 text-danger"
                }`}
              >
                {verifyResult ? (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {verifyResult
                    ? "VALID — Signature cryptographically verified under turq:message:v1"
                    : "INVALID — ML-DSA-65 verification failed (message, domain, or signature mismatch)"}
                </span>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleVerifyOffchain()}
                disabled={!verifySigHex.trim()}
                className="rounded-lg border border-hairline bg-elevated px-4 py-2 text-xs font-semibold text-ink transition-colors hover:border-turq/60 disabled:opacity-40"
              >
                Verify Signature Offline
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
