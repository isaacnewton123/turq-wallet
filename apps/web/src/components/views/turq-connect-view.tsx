"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalTerminalState } from "@turq/wallet-ui/approval-review-shell";
import { useWalletActions, useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import { DappApprovalReview, executeDappApproval } from "@turq/wallet-ui/dapp-approval-review";
import { FullReviewGateScaffold, FullReviewScaffold } from "@turq/wallet-ui/full-approval-screen";
import { fluidButtonClassName } from "@turq/wallet-ui/primitives";
import { ReviewErrorBox } from "@turq/wallet-ui/review-card";
import type { ActionableErrorDetail } from "@turq/wallet-core/api-client";
import { formatActionableError, formatActionableErrorDetail, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { DEFAULT_PULSE_APP_URL } from "@turq/wallet-core/stroops-format";
import {
  buildCallbackResultUrl,
  decodeConnectRequestParam,
  parseValidHttpOrigin,
  resolveOffchainSignMessageDomain,
  resolvePopupReplyTarget,
  validateCallbackUrl,
  validateIncomingPostMessageRequest,
  type BoundPostMessageRequest,
  type TurqConnectRequestPayload,
} from "@turq/wallet-core/turq-connect";

export function TurqConnectView({ defaultMode }: { defaultMode: "connect" | "sign" }) {
  const searchParams = useSearchParams();
  const { status, identity } = useWalletAuth();
  const { announceNotice } = useWalletActions();

  const requestParam = searchParams.get("request");
  const callbackParam = searchParams.get("callback");

  const [postMsgReq, setPostMsgReq] = useState<BoundPostMessageRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOutput, setSignedOutput] = useState<unknown>(null);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const [isPopupReply, setIsPopupReply] = useState(false);
  const lockedPostMsgRef = useRef<BoundPostMessageRequest | null>(null);
  const terminalStateRef = useRef(false);

  const urlParsed = useMemo<{
    payload: TurqConnectRequestPayload | null;
    parseError: ActionableErrorDetail | null;
  }>(() => {
    if (!requestParam) {
      return { payload: null, parseError: null };
    }
    try {
      return { payload: decodeConnectRequestParam(requestParam), parseError: null };
    } catch (err) {
      return { payload: null, parseError: formatActionableErrorDetail(err) };
    }
  }, [requestParam]);

  const callbackValidation = useMemo<{
    safeUrl: string | null;
    blockedError: ActionableErrorDetail | null;
  }>(() => {
    if (!callbackParam) return { safeUrl: null, blockedError: null };
    try {
      return { safeUrl: validateCallbackUrl(callbackParam), blockedError: null };
    } catch (err) {
      return { safeUrl: null, blockedError: formatActionableErrorDetail(err) };
    }
  }, [callbackParam]);

  // Announce readiness to opener window when launched from a real external dApp popup
  useEffect(() => {
    if (typeof window === "undefined" || !window.opener) return;
    let targetOrigin = parseValidHttpOrigin(urlParsed.payload?.origin);
    if (!targetOrigin && document.referrer) {
      targetOrigin = parseValidHttpOrigin(document.referrer);
    }
    if (targetOrigin) {
      try {
        (window.opener as WindowProxy).postMessage({ type: "turq:ready" }, targetOrigin);
      } catch {
        // Opener may have closed
      }
    }
  }, [urlParsed.payload?.origin, status]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const validated = validateIncomingPostMessageRequest({
        eventSource: event.source,
        eventOrigin: event.origin,
        eventData: event.data,
        opener: (window.opener as WindowProxy | null) ?? null,
        urlPayload: urlParsed.payload,
        urlParseError: urlParsed.parseError?.summary ?? null,
        lockedRequest: lockedPostMsgRef.current,
        isTerminalState: terminalStateRef.current,
      });
      if (!validated) return;

      lockedPostMsgRef.current = validated;
      setPostMsgReq(validated);
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [urlParsed.payload, urlParsed.parseError]);

  const activeRequest = postMsgReq?.payload ?? urlParsed.payload;
  const requestingOrigin =
    postMsgReq?.origin ??
    callbackValidation.safeUrl ??
    activeRequest?.origin ??
    activeRequest?.appName ??
    "External App";

  const resolveReplyTarget = () =>
    resolvePopupReplyTarget({
      opener:
        typeof window !== "undefined" ? ((window.opener as WindowProxy | null) ?? null) : null,
      lockedRequest: lockedPostMsgRef.current ?? postMsgReq,
      urlPayload: urlParsed.payload,
    });

  const handleReject = () => {
    terminalStateRef.current = true;
    const reply = resolveReplyTarget();
    setIsPopupReply(Boolean(reply));
    setRejected(true);
    if (reply) {
      reply.target.postMessage(
        {
          jsonrpc: "2.0",
          id: reply.rpcId,
          error: { code: 4001, message: "Request declined in Turq Wallet." },
        },
        reply.origin,
      );
    }
  };

  const handleApprove = async () => {
    if (!identity || !activeRequest || callbackValidation.blockedError || busy) return;
    setBusy(true);
    try {
      const result = await executeDappApproval({
        request: activeRequest,
        identity,
        signMessageDomain: () =>
          resolveOffchainSignMessageDomain({
            postMessageOrigin: postMsgReq?.origin,
            callbackUrl: callbackValidation.safeUrl,
            requestOrigin: activeRequest.origin,
            appName: activeRequest.appName,
          }),
        cryptoWorker,
        deployAccount: (publicKeyHex) => turqApi.deployAccount(publicKeyHex),
        getStellarRpcUrl,
        formatActionableError,
      });

      terminalStateRef.current = true;
      const reply = resolveReplyTarget();
      setIsPopupReply(Boolean(reply));
      setSignedOutput(result);
      announceNotice(
        "success",
        activeRequest.method === "turq:connect"
          ? "Wallet connected."
          : "Request approved and signed.",
      );
      if (reply) {
        reply.target.postMessage(
          {
            jsonrpc: "2.0",
            id: reply.rpcId,
            result,
          },
          reply.origin,
        );
      } else if (callbackValidation.safeUrl) {
        setRedirectUrl(buildCallbackResultUrl(callbackValidation.safeUrl, result));
      }
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  if (status !== "unlocked" || !identity) {
    return (
      <FullReviewGateScaffold
        status={status}
        headerLabel={defaultMode === "connect" ? "App Connection" : "Signature Request"}
        noVaultSubtitle="Create or import a Turq wallet before connecting to external apps."
        lockedSubtitle="Unlock your wallet to review and approve this app request."
        loadingText="Loading Turq Wallet Review…"
      />
    );
  }

  if (!activeRequest && !urlParsed.parseError) {
    return (
      <FullReviewScaffold
        headerLabel={defaultMode === "connect" ? "App Connection" : "Signature Request"}
        title="Waiting for an app request"
        subtitle="Open a Stellar app such as TurqPulse and click Connect Wallet to start a real signing session."
        accountAddress={identity.c_address}
        testId="connect-waiting-state"
        footer={
          <div className="grid grid-cols-2 gap-3">
            <Link
              href="/"
              className={fluidButtonClassName(
                "xl",
                "rounded-full border border-hairline bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high",
              )}
            >
              Back to Wallet
            </Link>
            <a
              href={DEFAULT_PULSE_APP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={fluidButtonClassName(
                "xl",
                "rounded-full bg-primary px-4 text-xs font-semibold text-on-primary hover:opacity-90",
              )}
            >
              Open TurqPulse
            </a>
          </div>
        }
      >
        <div className="rounded-2xl border border-hairline bg-well p-4 text-xs leading-relaxed text-muted">
          This screen activates automatically when a Stellar app opens a connection or signing
          prompt in your browser.
        </div>
      </FullReviewScaffold>
    );
  }

  const isConnectRequest = activeRequest?.method === "turq:connect";

  const terminalState: ApprovalTerminalState | null = rejected
    ? {
        outcome: "rejected",
        title: "Request declined",
        subtitle: isPopupReply ? "Your response was sent to the app." : "Nothing was signed.",
        message: "Declined. Nothing was signed.",
        backToWalletHref: isPopupReply ? null : "/",
        onCloseWindow: isPopupReply ? () => window.close() : undefined,
        autoCloseMs: isPopupReply ? 2500 : undefined,
      }
    : signedOutput !== null
      ? {
          outcome: "approved",
          title: isConnectRequest ? "Wallet Connected" : "Approved & Signed",
          subtitle: isPopupReply
            ? "Your response was sent to the app."
            : redirectUrl
              ? "Your response is ready to return to the app."
              : isConnectRequest
                ? "Your wallet is now connected to the app."
                : "Your request has been approved and signed.",
          message: isConnectRequest ? "Wallet Connected" : "Approved & Signed",
          announceApproval: false,
          resultTestId: "turq-connect-result",
          signedOutput,
          returnUrl: redirectUrl,
          backToWalletHref: isPopupReply ? null : "/",
          onCloseWindow: isPopupReply ? () => window.close() : undefined,
          autoCloseMs: isPopupReply ? 2500 : undefined,
        }
      : null;

  return (
    <DappApprovalReview
      request={activeRequest}
      requestingOrigin={requestingOrigin}
      walletCAddress={identity.c_address}
      busy={busy}
      onApprove={() => void handleApprove()}
      onReject={handleReject}
      approveTestId="turq-connect-approve-btn"
      originTestId="connect-origin"
      showFooter={!terminalState}
      confirmDisabled={Boolean(callbackValidation.blockedError)}
      hideWarningBanner={Boolean(callbackValidation.blockedError || terminalState)}
      terminalState={terminalState}
      rejectedStatusTestId="turq-connect-rejected"
      beforeReview={
        <>
          <ReviewErrorBox
            title="Unsafe Return Link Blocked"
            testId="blocked-callback-alert"
            technicalDetail={callbackValidation.blockedError?.technicalDetail}
          >
            {callbackValidation.blockedError?.summary ?? null}
          </ReviewErrorBox>
          <ReviewErrorBox
            testId="connect-parse-error-alert"
            technicalDetail={urlParsed.parseError?.technicalDetail}
          >
            {urlParsed.parseError?.summary ?? null}
          </ReviewErrorBox>
        </>
      }
    />
  );
}
