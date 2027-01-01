import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ApprovalTerminalState } from "@turq/wallet-ui/approval-review-shell";
import { useLiveAnnouncer } from "@turq/wallet-ui/context/live-announcer";
import { useWalletActions, useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import {
  DappApprovalReview,
  executeDappApproval,
  type DappApprovalRequest,
} from "@turq/wallet-ui/dapp-approval-review";
import { fluidButtonClassName } from "@turq/wallet-ui/fluid-button";
import { FullReviewGateScaffold, FullReviewScaffold } from "@turq/wallet-ui/full-approval-screen";
import { ReviewErrorBox } from "@turq/wallet-ui/review-card";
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
  const { announceLive } = useLiveAnnouncer();
  const [request, setRequest] = useState<PendingDappApproval | null>(initialRequest ?? null);
  const [loading, setLoading] = useState(!initialRequest);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [terminalState, setTerminalState] = useState<ApprovalTerminalState | null>(null);
  const lastAnnouncedLoadErrorRef = useRef<string | null>(null);

  const reqId =
    typeof window !== "undefined"
      ? (new URLSearchParams(window.location.search).get("reqId") ?? "")
      : "";

  const announceLoadError = useCallback(
    (key: string, message: string) => {
      if (lastAnnouncedLoadErrorRef.current === key) return;
      lastAnnouncedLoadErrorRef.current = key;
      announceLive("assertive", message);
    },
    [announceLive],
  );

  useEffect(() => {
    if (initialRequest) {
      return;
    }
    if (!reqId) {
      const message = "Missing approval request identifier.";
      announceLoadError(`missing-req-id:${message}`, message);
      return;
    }
    let active = true;
    void getPendingDappRequest(reqId)
      .then((found) => {
        if (!active) return;
        if (!found) {
          const message = "This approval request has expired or was already handled.";
          setErrorMsg(message);
          announceLoadError(`${reqId}:${message}`, message);
        } else {
          lastAnnouncedLoadErrorRef.current = null;
          setRequest(found);
        }
      })
      .catch((err) => {
        if (!active) return;
        const message = formatActionableError(err);
        setErrorMsg(message);
        announceLoadError(`${reqId}:${message}`, message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [announceLoadError, initialRequest, reqId]);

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
      setTerminalState({
        outcome: "rejected",
        title: "Request declined",
        subtitle: "You can return to the website tab.",
        message: "Declined. Nothing was signed.",
        onCloseWindow: () => window.close(),
        autoCloseMs: 2500,
      });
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
      const isConnectRequest = normalizedRequest.method === "turq:connect";
      setTerminalState({
        outcome: "approved",
        title: isConnectRequest ? "Wallet connected" : "Approved and signed",
        subtitle: "You can return to the website tab.",
        message: isConnectRequest ? "Wallet connected." : "Approved and signed.",
        onCloseWindow: () => window.close(),
        autoCloseMs: 2500,
      });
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
        <ReviewErrorBox compact live={false}>
          {effectiveErrorMsg ?? "Approval request not found."}
        </ReviewErrorBox>
      </FullReviewScaffold>
    );
  } else if (status !== "unlocked" || !identity) {
    view = (
      <FullReviewGateScaffold
        status={status}
        headerLabel="Wallet Review"
        noVaultSubtitle="Set up your Turq wallet before approving website requests."
        lockedSubtitle={`Unlock your wallet to review this request from ${request.origin}.`}
        compact
      />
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
        terminalState={terminalState}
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
