"use client";

import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@turq/wallet-ui/context/wallet-context";
import { FullReviewScaffold } from "@turq/wallet-ui/full-approval-screen";
import {
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@turq/wallet-ui/review-card";
import { TechDetails } from "@turq/wallet-ui/tech-details";
import {
  SorobanAuthReviewRows,
  SorobanAuthRiskBanners,
  SorobanTransactionReviewRows,
  UnverifiedAppSummaryNote,
} from "@/components/soroban-auth-review";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import {
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionEnvelopeXdr,
  resolveExpirationLedger,
  signAndEnforceEnvelope,
} from "@turq/wallet-core/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core/stroops-format";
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

function getReviewCopy(req: TurqConnectRequestPayload | null, requestingOrigin: string) {
  const appLabel = req?.appName?.trim() || requestingOrigin;
  switch (req?.method) {
    case "turq:sign_message":
      return {
        headerLabel: "Signature Request",
        title: `Sign message for ${appLabel}`,
        subtitle: `${requestingOrigin} wants you to sign an off-chain message`,
        warningTitle: "Review the message before signing",
        warningBody: "Only sign messages from websites and applications you trust.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_auth_entry":
      return {
        headerLabel: "Authorization Request",
        title: "Approve token or contract action",
        subtitle: `${requestingOrigin} wants your ML-DSA-65 authorization`,
        warningTitle: "Verify the requested permission",
        warningBody: "Authorizing allows this app action to execute using your Smart Account.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_transaction":
      return {
        headerLabel: "Transaction Review",
        title: `Review transaction from ${appLabel}`,
        subtitle: `${requestingOrigin} wants you to approve and sign a transaction`,
        warningTitle: "Check the details before signing",
        warningBody: "Verify the app identity, contract, and method before confirming.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:connect":
    default:
      return {
        headerLabel: "App Connection",
        title: `Connect wallet to ${appLabel}`,
        subtitle: `${requestingOrigin} wants to view your wallet address`,
        warningTitle: "Only connect to websites you trust",
        warningBody: "Connecting shares your public Smart Account address. Your keys stay private.",
        confirmLabel: "Connect",
      };
  }
}

export function TurqConnectView({ defaultMode }: { defaultMode: "connect" | "sign" }) {
  const searchParams = useSearchParams();
  const { status, identity, announceNotice } = useWallet();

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

  const txInspection = useMemo(() => {
    if (activeRequest?.method !== "turq:sign_transaction") return null;
    return inspectSorobanTransactionEnvelopeXdr(activeRequest.unsignedXdr ?? "", {
      walletCAddress: identity?.c_address,
      networkPassphrase: activeRequest.networkPassphrase,
      expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
  }, [activeRequest, identity?.c_address]);

  const inspectedTx = txInspection?.ok ? txInspection.data : null;
  const txInspectionError =
    txInspection && !txInspection.ok ? txInspection.error : null;

  const authPreimageCheck = useMemo(() => {
    if (activeRequest?.method !== "turq:sign_auth_entry") return null;
    return inspectSorobanAuthPreimageXdr(activeRequest.preimageXdr ?? "", {
      walletCAddress: identity?.c_address,
      expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
  }, [activeRequest, identity?.c_address]);

  const inspectedAuth = authPreimageCheck?.ok ? authPreimageCheck.data : null;
  const authPreimageError =
    authPreimageCheck && !authPreimageCheck.ok ? authPreimageCheck.error : null;

  const resolveReplyTarget = () =>
    resolvePopupReplyTarget({
      opener: typeof window !== "undefined" ? ((window.opener as WindowProxy | null) ?? null) : null,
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
      let result: unknown;
      switch (activeRequest.method) {
        case "turq:connect": {
          result = {
            cAddress: identity.c_address,
            publicKeyHex: identity.public_key_hex,
            network: "stellar:testnet",
          };
          break;
        }
        case "turq:sign_message": {
          const msg = activeRequest.message ?? "";
          const domain = resolveOffchainSignMessageDomain({
            postMessageOrigin: postMsgReq?.origin,
            callbackUrl: callbackValidation.safeUrl,
            requestOrigin: activeRequest.origin,
            appName: activeRequest.appName,
          });
          result = await cryptoWorker.signOffchainMessage(domain, msg);
          break;
        }
        case "turq:sign_auth_entry": {
          const parsedAuth = inspectSorobanAuthPreimageXdr(activeRequest.preimageXdr ?? "", {
            walletCAddress: identity.c_address,
            expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          });
          if (!parsedAuth.ok) {
            throw new Error(parsedAuth.error);
          }
          const payloadHex = parsedAuth.data.payloadHex;
          const sigHex = await cryptoWorker.signSorobanAuth(payloadHex);
          result = {
            cAddress: identity.c_address,
            payloadHex,
            signatureHex: sigHex,
          };
          break;
        }
        case "turq:sign_transaction": {
          const parsedTx = inspectSorobanTransactionEnvelopeXdr(
            activeRequest.unsignedXdr ?? "",
            {
              walletCAddress: identity.c_address,
              networkPassphrase: activeRequest.networkPassphrase,
              expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
            },
          );
          if (!parsedTx.ok) {
            throw new Error(parsedTx.error);
          }
          const unsignedXdr = (activeRequest.unsignedXdr ?? "").trim();
          const rpcUrl = getStellarRpcUrl();
          const expLedger = await resolveExpirationLedger(rpcUrl);
          const signOnce = () =>
            signAndEnforceEnvelope({
              rpcUrl,
              assembledXdrB64: unsignedXdr,
              walletCAddress: identity.c_address,
              networkPassphrase: parsedTx.data.networkPassphrase,
              expirationLedger: expLedger,
              signPayloadHex: (hex) => cryptoWorker.signSorobanAuth(hex),
            });
          let enforced;
          try {
            enforced = await signOnce();
          } catch (firstErr) {
            const msg = formatActionableError(firstErr).toLowerCase();
            if (msg.includes("missing") || msg.includes("not found") || msg.includes("non-existing") || msg.includes("contract")) {
              await turqApi.deployAccount(identity.public_key_hex);
              enforced = await signOnce();
            } else {
              throw firstErr;
            }
          }
          result = {
            cAddress: identity.c_address,
            signedXdr: enforced.enforcingTxXdr,
            minResourceFeeStroops: enforced.minResourceFeeStroops,
          };
          break;
        }
      }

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
    return (
      <FullReviewScaffold
        headerLabel={defaultMode === "connect" ? "App Connection" : "Signature Request"}
        title="Unlock to continue"
        subtitle="Unlock your wallet to review and approve this app request."
      >
        <ReviewInlineGateCard
          status={status}
          contextSubtitle="Unlock your wallet to review and approve this app request."
          noVaultSubtitle="Create or import a Turq wallet before connecting to external apps."
          loadingText="Loading Turq Wallet Review…"
        />
      </FullReviewScaffold>
    );
  }

  const copy = getReviewCopy(activeRequest, requestingOrigin);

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
              className="inline-flex h-11 items-center justify-center rounded-full border border-hairline bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high"
            >
              Back to Wallet
            </Link>
            <a
              href="https://pulse.turqwallet.xyz"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 items-center justify-center rounded-full bg-primary px-4 text-xs font-semibold text-on-primary hover:opacity-90"
            >
              Open TurqPulse
            </a>
          </div>
        }
      >
        <div className="rounded-2xl border border-hairline bg-well p-4 text-xs leading-relaxed text-muted">
          This screen activates when a website opens a connection or signing request via{" "}
          <code className="font-mono text-ink">window.postMessage</code> or a signed deep link.
        </div>
      </FullReviewScaffold>
    );
  }

  return (
    <FullReviewScaffold
      headerLabel={copy.headerLabel}
      title={activeRequest ? copy.title : "Invalid request"}
      subtitle={activeRequest ? copy.subtitle : undefined}
      accountAddress={identity.c_address}
      footer={
        activeRequest && !signedOutput && !rejected ? (
          <ReviewTwoButtonFooter
            cancelLabel="Reject"
            onCancel={handleReject}
            confirmLabel={busy ? "Signing…" : copy.confirmLabel}
            onConfirm={() => void handleApprove()}
            cancelDisabled={busy}
            confirmDisabled={
              busy ||
              Boolean(callbackValidation.blockedError) ||
              Boolean(authPreimageError) ||
              Boolean(txInspectionError)
            }
            confirmDanger={Boolean(
              inspectedAuth?.risks.isHighRisk || inspectedTx?.risks.isHighRisk,
            )}
            confirmTestId="turq-connect-approve-btn"
          />
        ) : undefined
      }
    >
      {callbackValidation.blockedError && (
        <ReviewErrorBox title="Unsafe Return Link Blocked" testId="blocked-callback-alert">
          {callbackValidation.blockedError}
        </ReviewErrorBox>
      )}

      {urlParsed.parseError && <ReviewErrorBox>{urlParsed.parseError}</ReviewErrorBox>}

      {activeRequest && (
        <>
          {authPreimageError ? (
            <ReviewErrorBox
              title="Invalid Authorization Preimage"
              testId="invalid-auth-preimage-alert"
            >
              {authPreimageError}
            </ReviewErrorBox>
          ) : txInspectionError ? (
            <ReviewErrorBox
              title="Invalid Soroban Transaction"
              testId="invalid-soroban-tx-alert"
            >
              {txInspectionError}
            </ReviewErrorBox>
          ) : !callbackValidation.blockedError && !signedOutput && !rejected ? (
            inspectedAuth && inspectedAuth.risks.warnings.length > 0 ? (
              <SorobanAuthRiskBanners inspected={inspectedAuth} />
            ) : inspectedTx && inspectedTx.risks.warnings.length > 0 ? (
              <SorobanAuthRiskBanners inspected={inspectedTx} />
            ) : (
              <ReviewWarningBox title={copy.warningTitle}>{copy.warningBody}</ReviewWarningBox>
            )
          ) : null}

          <ReviewSummaryWell>
            <ReviewRow
              label="Website"
              value={requestingOrigin}
              valueClassName="text-primary"
              breakAll
              testId="connect-origin"
            />
            {inspectedAuth && (
              <SorobanAuthReviewRows
                inspected={inspectedAuth}
                walletCAddress={identity.c_address}
              />
            )}
            {inspectedTx && (
              <SorobanTransactionReviewRows
                inspected={inspectedTx}
                walletCAddress={identity.c_address}
              />
            )}
            {activeRequest.method === "turq:sign_auth_entry" ||
            activeRequest.method === "turq:sign_transaction"
              ? (inspectedAuth || inspectedTx) &&
                activeRequest.summary && (
                  <UnverifiedAppSummaryNote summary={activeRequest.summary} />
                )
              : activeRequest.summary && (
                  <p className="py-3 text-xs font-medium text-ink break-words [overflow-wrap:anywhere]">
                    {activeRequest.summary}
                  </p>
                )}
            {activeRequest.message && (
              <div className="min-w-0 py-3">
                <span className="text-muted">Message</span>
                <pre className="mt-1.5 w-full max-w-full overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-xl border border-hairline bg-card p-3 font-mono text-xs text-ink">
                  {activeRequest.message}
                </pre>
              </div>
            )}
          </ReviewSummaryWell>

          <TechDetails label="View Details">
            <div className="min-w-0 space-y-2">
              <p>
                <span className="text-ink">Method:</span>{" "}
                <code className="break-all font-mono">{activeRequest.method}</code>
              </p>
              <p>
                <span className="text-ink">Signature:</span>{" "}
                <span className="font-mono text-ink">CAP-0087, ML-DSA-65</span>
              </p>
              {inspectedAuth && (
                <>
                  <p>
                    <span className="text-ink">Payload SHA-256:</span>{" "}
                    <code
                      className="break-all font-mono text-ink"
                      data-testid="soroban-auth-payload-hex"
                    >
                      {inspectedAuth.payloadHex}
                    </code>
                  </p>
                  <p>
                    <span className="text-ink">Network ID:</span>{" "}
                    <code className="break-all font-mono">{inspectedAuth.networkIdHex}</code>
                  </p>
                </>
              )}
              {activeRequest.preimageXdr && (
                <div className="space-y-1">
                  <p className="text-ink">Preimage XDR (base64):</p>
                  <pre
                    data-testid="soroban-auth-raw-xdr"
                    className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[10px] text-muted"
                  >
                    {activeRequest.preimageXdr}
                  </pre>
                </div>
              )}
              {inspectedTx && (
                <>
                  <p>
                    <span className="text-ink">Network ID:</span>{" "}
                    <code className="break-all font-mono">{inspectedTx.networkIdHex}</code>
                  </p>
                  <p>
                    <span className="text-ink">Network Passphrase:</span>{" "}
                    <code className="break-all font-mono">{inspectedTx.networkPassphrase}</code>
                  </p>
                  <p>
                    <span className="text-ink">Auth Entries:</span>{" "}
                    <span className="font-mono text-ink">
                      {inspectedTx.totalAuthEntryCount} ({inspectedTx.matchingWalletAuthEntryCount} matching your Smart Account)
                    </span>
                  </p>
                </>
              )}
              {activeRequest.unsignedXdr && (
                <pre className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[10px] text-muted">
                  {activeRequest.unsignedXdr}
                </pre>
              )}
            </div>
          </TechDetails>

          {rejected && (
            <div
              role="status"
              data-testid="turq-connect-rejected"
              className="rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution"
            >
              Declined. Nothing was signed.
            </div>
          )}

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
                <pre className="max-h-40 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                  {JSON.stringify(signedOutput, null, 2)}
                </pre>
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
      )}
    </FullReviewScaffold>
  );
}
