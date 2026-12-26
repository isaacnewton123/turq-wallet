import { ArrowLeft, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import {
  ReviewCard,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
import { TechDetails } from "@/components/tech-details";
import { useExtensionRouter } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";

export function TurqConnectPreview() {
  const { push } = useExtensionRouter();
  const { identity, announceNotice } = useWallet();
  const [busy, setBusy] = useState(false);
  const [signedOutput, setSignedOutput] = useState<unknown>(null);
  const [rejected, setRejected] = useState(false);

  if (!identity) return null;

  const message = "Confirm session with Turq Connect on Stellar Testnet";

  const handleApprove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await cryptoWorker.signOffchainMessage("Turq Connect", message);
      setSignedOutput(result);
      announceNotice("success", "Request approved and signed.");
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[460px] space-y-3">
      <button
        type="button"
        onClick={() => push("/explore")}
        className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-container-high"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Back to Explore
      </button>

      <ReviewCard
        title="Sign message for Turq Connect"
        subtitle="Preview how external apps request a local ML-DSA-65 signature."
        accountAddress={identity.c_address}
        footer={
          !signedOutput && !rejected ? (
            <ReviewTwoButtonFooter
              cancelLabel="Reject"
              onCancel={() => setRejected(true)}
              confirmLabel={busy ? "Signing…" : "Approve & Sign"}
              onConfirm={() => void handleApprove()}
              cancelDisabled={busy}
              confirmDisabled={busy}
              confirmTestId="turq-connect-approve-btn"
            />
          ) : undefined
        }
      >
        {!signedOutput && !rejected && (
          <ReviewWarningBox title="Review the message before signing">
            Only sign messages from websites and applications you trust.
          </ReviewWarningBox>
        )}

        <ReviewSummaryWell>
          <ReviewRow label="App" value="Turq Connect" valueClassName="text-primary" />
          <div className="min-w-0 py-2.5">
            <span className="text-muted">Message</span>
            <pre className="mt-1.5 w-full max-w-full overflow-auto whitespace-pre-wrap break-words rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
              {message}
            </pre>
          </div>
        </ReviewSummaryWell>

        {rejected && (
          <div
            role="status"
            className="rounded-2xl border border-caution/35 bg-well p-3 text-xs text-caution"
          >
            Declined. Nothing was signed.
          </div>
        )}

        {Boolean(signedOutput) && (
          <div
            data-testid="turq-connect-result"
            className="min-w-0 space-y-2.5 rounded-2xl border border-success/30 bg-secondary-container p-3.5 text-xs text-on-secondary-container"
          >
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              Approved &amp; Signed
            </div>
            <TechDetails label="View signed response">
              <pre className="max-h-36 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                {JSON.stringify(signedOutput, null, 2)}
              </pre>
            </TechDetails>
          </div>
        )}
      </ReviewCard>
    </div>
  );
}
