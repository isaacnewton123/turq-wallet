import { CheckCircle2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useWalletActions, useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import {
  DappApprovalReview,
  executeDappApproval,
  type DappApprovalRequest,
} from "@turq/wallet-ui/dapp-approval-review";
import { fluidButtonClassName } from "@turq/wallet-ui/fluid-button";
import { FullReviewScaffold } from "@turq/wallet-ui/full-approval-screen";
import { ReviewErrorBox, ReviewInlineGateCard } from "@turq/wallet-ui/review-card";
import { StatusMessage } from "@turq/wallet-ui/status-message";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getPendingDappRequest, resolvePendingDappRequest } from "@/lib/extension-bridge";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import type { PendingDappApproval } from "@/lib/extension-types";

export function ConfirmDappView({
  initialRequest,
}: {
  initialRequest?: PendingDappApproval;
} = {}) {
  const { status, identity } = useWalletAuth();
  const { announceNotice } = useWalletActions();
  const [request, setRequest] = useState<PendingDappApproval | null>(initialRequest ?? null);
  const [loading, setLoading] = useState(!initialRequest);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneText, setDoneText] = useState<string | null>(null);

  const reqId =
    typeof window !== "undefined"
      ? (new URLSearchParams(window.location.search).get("reqId") ?? "")
      : "";

  useEffect(() => {
    if (initialRequest || !reqId) {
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
  }, [initialRequest, reqId]);

  const normalizedRequest = useMemo<DappApprovalRequest | null>(
    () =>
      request
        ? {
            method: request.method,
            appName: request.params.appName,
            message: request.params.message,
            preimageXdr: request.params.preimageXdr,
            unsignedXdr: request.params.unsignedXdr,
            networkPassphrase: request.params.networkPassphrase,
            summary: request.params.summary,
          }
        : null,
    [request],
  );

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
    if (!request || !normalizedRequest || !identity || busy) return;
    setBusy(true);
    try {
      const result = await executeDappApproval({
        request: normalizedRequest,
        identity,
        signMessageDomain: request.origin,
        cryptoWorker,
        deployAccount: (publicKeyHex) => turqApi.deployAccount(publicKeyHex),
        getStellarRpcUrl,
        formatActionableError,
      });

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

  const effectiveLoading = !initialRequest && Boolean(reqId) && loading;
  const effectiveErrorMsg = initialRequest
    ? errorMsg
    : reqId
      ? errorMsg
      : "Missing approval request identifier.";

  let view: ReactNode;

  if (effectiveLoading) {
    view = (
      <FullReviewScaffold headerLabel="Wallet Review" title="Loading request…" compact>
        <div
          aria-hidden="true"
          className="rounded-2xl border border-hairline bg-well p-5 text-center text-xs text-muted"
        >
          Preparing approval details…
        </div>
      </FullReviewScaffold>
    );
  } else if (effectiveErrorMsg || !request || !normalizedRequest) {
    view = (
      <FullReviewScaffold
        headerLabel="Wallet Review"
        title="Request unavailable"
        compact
        footer={
          <button
            type="button"
            onClick={() => window.close()}
            className={fluidButtonClassName(
              "lg-to-xl",
              "w-full rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high",
            )}
          >
            Close window
          </button>
        }
      >
        <ReviewErrorBox compact>
          {effectiveErrorMsg ?? "Approval request not found."}
        </ReviewErrorBox>
      </FullReviewScaffold>
    );
  } else if (status !== "unlocked" || !identity) {
    const lockedTitle =
      status === "no_vault"
        ? "Set up your wallet first"
        : status === "loading"
          ? "Loading request…"
          : "Unlock your wallet";
    const lockedSubtitle =
      status === "no_vault"
        ? "Set up your Turq wallet before approving website requests."
        : status === "loading"
          ? undefined
          : `Unlock your wallet to review this request from ${request.origin}.`;
    view = (
      <FullReviewScaffold
        headerLabel="Wallet Review"
        title={lockedTitle}
        subtitle={lockedSubtitle}
        compact
      >
        <ReviewInlineGateCard status={status} embedded compact />
      </FullReviewScaffold>
    );
  } else if (doneText) {
    view = (
      <FullReviewScaffold
        headerLabel="Wallet Review"
        title={doneText}
        subtitle="You can return to the website tab."
        accountAddress={identity.c_address}
        compact
      >
        <div className="flex items-center justify-center gap-2 rounded-2xl bg-secondary-container p-4 text-xs font-semibold text-on-secondary-container">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{doneText}</span>
        </div>
      </FullReviewScaffold>
    );
  } else {
    view = (
      <DappApprovalReview
        request={normalizedRequest}
        requestingOrigin={request.origin}
        walletCAddress={identity.c_address}
        busy={busy}
        onApprove={() => void handleApprove()}
        onReject={() => void handleReject()}
        approveTestId="dapp-confirm-approve-btn"
        originTestId="dapp-confirm-origin"
        compact
      />
    );
  }

  return (
    <>
      <StatusMessage className="sr-only">
        {effectiveLoading ? "Preparing approval details…" : null}
      </StatusMessage>
      {view}
    </>
  );
}
