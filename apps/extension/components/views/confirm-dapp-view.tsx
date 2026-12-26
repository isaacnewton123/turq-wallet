import { hash as stellarSha256 } from "@stellar/stellar-sdk";
import { CheckCircle2 } from "lucide-react";
import { useEffect, useState } from "react";
import { BrandLogo } from "@/components/brand-logo";
import {
  ReviewCard,
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
import { TechDetails } from "@/components/tech-details";
import { ThemeToggle } from "@/components/theme-toggle";
import { useWallet } from "@/context/wallet-context";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  getPendingDappRequest,
  resolvePendingDappRequest,
} from "@/lib/extension-bridge";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { bytesToHex, resolveExpirationLedger, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";
import type { PendingDappApproval } from "@/lib/types";

function getCopyForRequest(req: PendingDappApproval) {
  const appLabel = req.params.appName?.trim() || req.origin;
  switch (req.method) {
    case "turq:sign_message":
      return {
        title: `Sign message for ${appLabel}`,
        subtitle: `${req.origin} wants you to sign an off-chain message`,
        warningTitle: "Review the message before signing",
        warningBody: "Only sign messages from websites and apps you trust.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_auth_entry":
      return {
        title: "Approve token or contract action",
        subtitle: `${req.origin} wants your ML-DSA-65 authorization`,
        warningTitle: "Verify the requested permission",
        warningBody: "Authorizing allows this action to execute using your Smart Account.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_transaction":
      return {
        title: `Review transaction from ${appLabel}`,
        subtitle: `${req.origin} wants you to approve and sign a transaction`,
        warningTitle: "Check the details before signing",
        warningBody: "Confirm the website and transaction summary before continuing.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:connect":
    default:
      return {
        title: `Connect wallet to ${appLabel}`,
        subtitle: `${req.origin} wants to view your wallet address`,
        warningTitle: "Only connect to websites you trust",
        warningBody: "Connecting shares your public Smart Account address. Your keys stay private.",
        confirmLabel: "Connect",
      };
  }
}

export function ConfirmDappView() {
  const { status, identity, announceNotice } = useWallet();
  const [request, setRequest] = useState<PendingDappApproval | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneText, setDoneText] = useState<string | null>(null);

  const reqId =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("reqId") ?? ""
      : "";

  useEffect(() => {
    if (!reqId) {
      setErrorMsg("Missing approval request identifier.");
      setLoading(false);
      return;
    }
    let active = true;
    void getPendingDappRequest(reqId)
      .then((found) => {
        if (!active) return;
        if (!found) {
          setErrorMsg("This approval request has expired or was already handled.");
        } else {
          setRequest(found);
        }
      })
      .catch((err) => {
        if (active) setErrorMsg(formatActionableError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reqId]);

  const handleReject = async () => {
    if (!request || busy) return;
    setBusy(true);
    try {
      await resolvePendingDappRequest({
        reqId: request.reqId,
        approved: false,
        error: { code: 4001, message: "Request declined in Turq Wallet." },
      });
      setDoneText("Request declined.");
      window.close();
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!request || !identity || busy) return;
    setBusy(true);
    try {
      let result: unknown;
      switch (request.method) {
        case "turq:connect": {
          result = {
            cAddress: identity.c_address,
            publicKeyHex: identity.public_key_hex,
            network: "stellar:testnet",
          };
          break;
        }
        case "turq:sign_message": {
          result = await cryptoWorker.signOffchainMessage(
            request.origin,
            request.params.message ?? "",
          );
          break;
        }
        case "turq:sign_auth_entry": {
          const preimageB64 = request.params.preimageXdr ?? "";
          if (!preimageB64) {
            throw new Error("Missing preimageXdr in signing request.");
          }
          const raw = Uint8Array.from(atob(preimageB64), (c) => c.charCodeAt(0));
          const digest = stellarSha256(raw);
          const payloadHex = bytesToHex(digest);
          const signatureHex = await cryptoWorker.signSorobanAuth(payloadHex);
          result = {
            cAddress: identity.c_address,
            payloadHex,
            signatureHex,
          };
          break;
        }
        case "turq:sign_transaction": {
          const unsignedXdr = request.params.unsignedXdr ?? "";
          if (!unsignedXdr) {
            throw new Error("Missing unsignedXdr in signing request.");
          }
          const rpcUrl = getStellarRpcUrl();
          const expLedger = await resolveExpirationLedger(rpcUrl);
          const enforced = await signAndEnforceEnvelope({
            rpcUrl,
            assembledXdrB64: unsignedXdr,
            walletCAddress: identity.c_address,
            networkPassphrase: request.params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE,
            expirationLedger: expLedger,
            signPayloadHex: (hex) => cryptoWorker.signSorobanAuth(hex),
          });
          result = {
            cAddress: identity.c_address,
            signedXdr: enforced.enforcingTxXdr,
            minResourceFeeStroops: enforced.minResourceFeeStroops,
          };
          break;
        }
      }

      await resolvePendingDappRequest({
        reqId: request.reqId,
        approved: true,
        result,
      });
      setDoneText("Approved and signed.");
      window.close();
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-hairline px-4">
        <BrandLogo size={24} subtitle="Wallet Review" />
        <ThemeToggle />
      </header>

      <main className="flex flex-1 items-center justify-center p-4">
        {loading ? (
          <div className="surface-sheet px-5 py-4 text-xs text-muted">Loading request…</div>
        ) : errorMsg || !request ? (
          <ReviewCard title="Request unavailable">
            <ReviewErrorBox>{errorMsg ?? "Approval request not found."}</ReviewErrorBox>
            <button
              type="button"
              onClick={() => window.close()}
              className="h-10 w-full rounded-full bg-well text-xs font-semibold text-ink hover:bg-container-high"
            >
              Close window
            </button>
          </ReviewCard>
        ) : status !== "unlocked" || !identity ? (
          <ReviewInlineGateCard
            status={status}
            contextSubtitle={`Unlock your wallet to review this request from ${request.origin}.`}
            noVaultSubtitle="Set up your Turq wallet before approving website requests."
          />
        ) : doneText ? (
          <ReviewCard title={doneText} subtitle="You can return to the website tab.">
            <div className="flex items-center justify-center gap-2 rounded-2xl bg-secondary-container p-4 text-xs font-semibold text-on-secondary-container">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{doneText}</span>
            </div>
          </ReviewCard>
        ) : (
          (() => {
            const copy = getCopyForRequest(request);
            return (
              <ReviewCard
                title={copy.title}
                subtitle={copy.subtitle}
                accountAddress={identity.c_address}
                footer={
                  <ReviewTwoButtonFooter
                    cancelLabel="Reject"
                    onCancel={() => void handleReject()}
                    confirmLabel={busy ? "Signing…" : copy.confirmLabel}
                    onConfirm={() => void handleApprove()}
                    cancelDisabled={busy}
                    confirmDisabled={busy}
                    confirmTestId="dapp-confirm-approve-btn"
                  />
                }
              >
                <ReviewWarningBox title={copy.warningTitle}>{copy.warningBody}</ReviewWarningBox>

                <ReviewSummaryWell>
                  <ReviewRow
                    label="Website"
                    value={request.origin}
                    valueClassName="text-primary"
                    breakAll
                    testId="dapp-confirm-origin"
                  />
                  {request.params.summary && (
                    <p className="py-2.5 text-xs font-medium text-ink break-words [overflow-wrap:anywhere]">
                      {request.params.summary}
                    </p>
                  )}
                  {request.params.message && (
                    <div className="min-w-0 py-2.5">
                      <span className="text-muted">Message</span>
                      <pre className="mt-1.5 w-full max-w-full overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                        {request.params.message}
                      </pre>
                    </div>
                  )}
                </ReviewSummaryWell>

                <TechDetails label="View Details">
                  <div className="min-w-0 space-y-1.5">
                    <p>
                      <span className="text-ink">Method:</span>{" "}
                      <code className="break-all font-mono">{request.method}</code>
                    </p>
                    <p>
                      <span className="text-ink">Signature:</span>{" "}
                      <span className="font-mono text-ink">CAP-0087, ML-DSA-65</span>
                    </p>
                    {request.params.unsignedXdr && (
                      <pre className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2 font-mono text-[10px] text-muted">
                        {request.params.unsignedXdr}
                      </pre>
                    )}
                  </div>
                </TechDetails>
              </ReviewCard>
            );
          })()
        )}
      </main>
    </div>
  );
}
