"use client";

import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWalletActions, useWalletAuth } from "@turq/wallet-ui/context/wallet-context";
import { DappApprovalReview, executeDappApproval } from "@turq/wallet-ui/dapp-approval-review";
import { FullReviewScaffold } from "@turq/wallet-ui/full-approval-screen";
import { fluidButtonClassName } from "@turq/wallet-ui/primitives";
import { ReviewErrorBox, ReviewInlineGateCard } from "@turq/wallet-ui/review-card";
import { ScrollableRegion } from "@turq/wallet-ui/scrollable-region";
import { StatusMessage } from "@turq/wallet-ui/status-message";
import { TechDetails } from "@turq/wallet-ui/tech-details";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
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
  const lockedPostMsgRef = useRef<BoundPostMessageRequest | null>(null);
  const terminalStateRef = useRef(false);

  const urlParsed = useMemo<{
    payload: TurqConnectRequestPayload | null;
    parseError: string | null;
  }>(() => {
    if (!requestParam) {
      return { payload: null, parseError: null };
    }
    try {
      return { payload: decodeConnectRequestParam(requestParam), parseError: null };
    } catch (err) {
      return { payload: null, parseError: formatActionableError(err) };
    }
  }, [requestParam]);

  const callbackValidation = useMemo<{
    safeUrl: string | null;
    blockedError: string | null;
  }>(() => {
    if (!callbackParam) return { safeUrl: null, blockedError: null };
    try {
      return { safeUrl: validateCallbackUrl(callbackParam), blockedError: null };
    } catch (err) {
      return { safeUrl: null, blockedError: formatActionableError(err) };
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
        urlParseError: urlParsed.parseError,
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
    setRejected(true);
    const reply = resolveReplyTarget();
    if (reply) {
      reply.target.postMessage(
        {
          jsonrpc: "2.0",
          id: reply.rpcId,
          error: { code: 4001, message: "Request declined in Turq Wallet." },
        },
        reply.origin,
      );
      setTimeout(() => {
        try {
          window.close();
        } catch {
          // Ignore close failures
        }
      }, 250);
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
      setSignedOutput(result);
      announceNotice("success", "Request approved and signed.");
      const reply = resolveReplyTarget();
      if (reply) {
        reply.target.postMessage(
          {
            jsonrpc: "2.0",
            id: reply.rpcId,
            result,
          },
          reply.origin,
        );
        setTimeout(() => {
          try {
            window.close();
          } catch {
            // Ignore close failures
          }
        }, 300);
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
    const lockedTitle =
      status === "no_vault"
        ? "Set up your wallet first"
        : status === "loading"
          ? "Loading request…"
          : "Unlock your wallet";
    const lockedSubtitle =
      status === "no_vault"
        ? "Create or import a Turq wallet before connecting to external apps."
        : status === "loading"
          ? undefined
          : "Unlock your wallet to review and approve this app request.";
    return (
      <FullReviewScaffold
        headerLabel={defaultMode === "connect" ? "App Connection" : "Signature Request"}
        title={lockedTitle}
        subtitle={lockedSubtitle}
      >
        <ReviewInlineGateCard status={status} embedded loadingText="Loading Turq Wallet Review…" />
      </FullReviewScaffold>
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
              href="https://pulse.turqwallet.xyz"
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
      showFooter={!signedOutput && !rejected}
      confirmDisabled={Boolean(callbackValidation.blockedError)}
      hideWarningBanner={Boolean(callbackValidation.blockedError || signedOutput || rejected)}
      beforeReview={
        <>
          {callbackValidation.blockedError && (
            <ReviewErrorBox title="Unsafe Return Link Blocked" testId="blocked-callback-alert">
              {callbackValidation.blockedError}
            </ReviewErrorBox>
          )}
          {urlParsed.parseError && <ReviewErrorBox>{urlParsed.parseError}</ReviewErrorBox>}
        </>
      }
      afterReview={
        <>
          <StatusMessage
            data-testid="turq-connect-rejected"
            className="rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution"
          >
            {rejected ? "Declined. Nothing was signed." : null}
          </StatusMessage>

          {Boolean(signedOutput) && (
            <div
              data-testid="turq-connect-result"
              className="min-w-0 space-y-3 overflow-hidden rounded-2xl border border-success/30 bg-secondary-container p-4 text-xs text-on-secondary-container"
            >
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                Approved &amp; Signed
              </div>
              <TechDetails label="View signed response">
                <ScrollableRegion
                  as="pre"
                  code
                  label="Signed response JSON"
                  className="max-h-40 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-ink"
                >
                  {JSON.stringify(signedOutput, null, 2)}
                </ScrollableRegion>
              </TechDetails>
              {redirectUrl && (
                <a
                  href={redirectUrl}
                  className="inline-flex items-center rounded-full bg-primary px-4 py-2 font-semibold text-on-primary"
                >
                  Return to app
                </a>
              )}
            </div>
          )}
        </>
      }
    />
  );
}
