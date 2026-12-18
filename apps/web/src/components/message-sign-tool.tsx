"use client";

import { Check, CheckCircle2, Copy, FileSignature, XCircle } from "lucide-react";
import { useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import type { SignedOffchainMessageResult } from "@/lib/crypto/worker-protocol";
import { useWallet } from "@/context/wallet-context";

export function MessageSignTool() {
  const { identity } = useWallet();

  const [msgDomain, setMsgDomain] = useState("turq.local");
  const [msgText, setMsgText] = useState("");
  const [signedBundle, setSignedBundle] = useState<SignedOffchainMessageResult | null>(null);
  const [copiedSig, setCopiedSig] = useState(false);
  const [signBusy, setSignBusy] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  const [verifyDomain, setVerifyDomain] = useState("turq.local");
  const [verifyMessage, setVerifyMessage] = useState("");
  const [verifySigHex, setVerifySigHex] = useState("");
  const [verifyResult, setVerifyResult] = useState<boolean | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  if (!identity) return null;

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
    <div className="w-full min-w-0 space-y-5">
      <form onSubmit={(e) => void handleSignOffchain(e)} className="space-y-4">
        <div>
          <label htmlFor="offchain-domain" className="block text-xs font-medium text-ink">
            Website or app domain
          </label>
          <input
            id="offchain-domain"
            type="text"
            value={msgDomain}
            onChange={(e) => setMsgDomain(e.target.value)}
            className="mt-1.5 w-full rounded-2xl border border-hairline bg-card px-4 py-2.5 font-mono text-xs text-ink"
          />
        </div>

        <div>
          <label htmlFor="offchain-message" className="block text-xs font-medium text-ink">
            Message to sign
          </label>
          <textarea
            id="offchain-message"
            rows={3}
            value={msgText}
            onChange={(e) => setMsgText(e.target.value)}
            placeholder="Write a statement or verification challenge…"
            required
            className="mt-1.5 w-full rounded-2xl border border-hairline bg-card p-3.5 text-xs text-ink placeholder:text-muted/60"
          />
        </div>

        {signError && (
          <div
            role="alert"
            className="rounded-2xl border border-danger/30 bg-danger-container p-3 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
          >
            {signError}
          </div>
        )}

        <button
          type="submit"
          disabled={signBusy || !msgText}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
        >
          <FileSignature className="h-4 w-4" aria-hidden="true" />
          {signBusy ? "Signing…" : "Sign message"}
        </button>
      </form>

      {signedBundle && (
        <div
          data-testid="signed-message-bundle"
          className="min-w-0 space-y-3 overflow-hidden rounded-2xl bg-secondary-container p-4 text-xs text-on-secondary-container"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 font-semibold">
              Message signed! Ready to share or verify below.
            </span>
            <button
              type="button"
              onClick={() => void copySignature()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-card px-3 py-1 text-[11px] font-semibold text-ink"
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
            <pre className="max-h-40 w-full max-w-full overflow-auto break-all whitespace-pre-wrap font-mono text-[11px] text-ink">
              {JSON.stringify(signedBundle, null, 2)}
            </pre>
          </TechDetails>
        </div>
      )}

      <div className="space-y-3 border-t border-hairline pt-4">
        <div>
          <h3 className="text-sm font-semibold text-ink">Check a signature</h3>
          <p className="mt-0.5 text-xs text-muted">
            Verify a signed message offline. Try changing a single letter in the message to confirm tampering is caught.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="verify-domain" className="block text-xs font-medium text-ink">
              Domain
            </label>
            <input
              id="verify-domain"
              type="text"
              value={verifyDomain}
              onChange={(e) => setVerifyDomain(e.target.value)}
              className="mt-1.5 w-full rounded-2xl border border-hairline bg-card px-3.5 py-2 font-mono text-xs text-ink"
            />
          </div>
          <div>
            <label htmlFor="verify-message" className="block text-xs font-medium text-ink">
              Message
            </label>
            <input
              id="verify-message"
              type="text"
              value={verifyMessage}
              onChange={(e) => setVerifyMessage(e.target.value)}
              className="mt-1.5 w-full rounded-2xl border border-hairline bg-card px-3.5 py-2 text-xs text-ink"
            />
          </div>
        </div>

        <TechDetails label="Signature data">
          <label htmlFor="verify-sig" className="block text-xs font-medium text-ink">
            Signature hex
          </label>
          <textarea
            id="verify-sig"
            rows={2}
            value={verifySigHex}
            onChange={(e) => setVerifySigHex(e.target.value)}
            className="mt-1.5 w-full rounded-2xl border border-hairline bg-card p-3 font-mono text-[11px] text-ink"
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
            className={`flex items-center gap-2 rounded-2xl p-3.5 text-xs font-semibold ${
              verifyResult
                ? "bg-secondary-container text-on-secondary-container"
                : "border border-danger/30 bg-danger-container text-on-danger-container"
            }`}
          >
            {verifyResult ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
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
          className="h-10 w-full rounded-full bg-card px-5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-40"
        >
          Verify signature
        </button>
      </div>
    </div>
  );
}
