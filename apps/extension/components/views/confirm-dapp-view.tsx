import { CheckCircle2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import {
  getPendingDappRequest,
  resolvePendingDappRequest,
} from "@/lib/extension-bridge";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import {
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionEnvelopeXdr,
  resolveExpirationLedger,
  signAndEnforceEnvelope,
} from "@turq/wallet-core/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core/stroops-format";
import type { PendingDappApproval } from "@/lib/extension-types";

function getCopyForRequest(req: PendingDappApproval) {
  const appLabel = req.params.appName?.trim() || req.origin;
  switch (req.method) {
    case "turq:sign_message":
      return {
        headerLabel: "Signature Request",
        title: `Sign message for ${appLabel}`,
        subtitle: `${req.origin} wants you to sign an off-chain message`,
        warningTitle: "Review the message before signing",
        warningBody: "Only sign messages from websites and apps you trust.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_auth_entry":
      return {
        headerLabel: "Authorization Request",
        title: "Approve token or contract action",
        subtitle: `${req.origin} wants your ML-DSA-65 authorization`,
        warningTitle: "Verify the requested permission",
        warningBody: "Authorizing allows this action to execute using your Smart Account.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_transaction":
      return {
        headerLabel: "Transaction Review",
        title: `Review transaction from ${appLabel}`,
        subtitle: `${req.origin} wants you to approve and sign a transaction`,
        warningTitle: "Check the details before signing",
        warningBody: "Confirm the website, contract, and method before continuing.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:connect":
    default:
      return {
        headerLabel: "App Connection",
        title: `Connect wallet to ${appLabel}`,
        subtitle: `${req.origin} wants to view your wallet address`,
        warningTitle: "Only connect to websites you trust",
        warningBody: "Connecting shares your public Smart Account address. Your keys stay private.",
        confirmLabel: "Connect",
      };
  }
}

export function ConfirmDappView({
  initialRequest,
}: {
  initialRequest?: PendingDappApproval;
} = {}) {
  const { status, identity, announceNotice } = useWallet();
  const [request, setRequest] = useState<PendingDappApproval | null>(initialRequest ?? null);
  const [loading, setLoading] = useState(!initialRequest);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneText, setDoneText] = useState<string | null>(null);

  const reqId =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("reqId") ?? ""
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

  const txInspection = useMemo(() => {
    if (request?.method !== "turq:sign_transaction") return null;
    return inspectSorobanTransactionEnvelopeXdr(request.params.unsignedXdr ?? "", {
      walletCAddress: identity?.c_address,
      networkPassphrase: request.params.networkPassphrase,
      expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
  }, [request, identity?.c_address]);

  const inspectedTx = txInspection?.ok ? txInspection.data : null;
  const txInspectionError =
    txInspection && !txInspection.ok ? txInspection.error : null;

  const authPreimageCheck = useMemo(() => {
    if (request?.method !== "turq:sign_auth_entry") return null;
    return inspectSorobanAuthPreimageXdr(request.params.preimageXdr ?? "", {
      walletCAddress: identity?.c_address,
      expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
  }, [request, identity?.c_address]);

  const inspectedAuth = authPreimageCheck?.ok ? authPreimageCheck.data : null;
  const authPreimageError =
    authPreimageCheck && !authPreimageCheck.ok ? authPreimageCheck.error : null;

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
          const parsedAuth = inspectSorobanAuthPreimageXdr(request.params.preimageXdr ?? "", {
            walletCAddress: identity.c_address,
            expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          });
          if (!parsedAuth.ok) {
            throw new Error(parsedAuth.error);
          }
          const payloadHex = parsedAuth.data.payloadHex;
          const signatureHex = await cryptoWorker.signSorobanAuth(payloadHex);
          result = {
            cAddress: identity.c_address,
            payloadHex,
            signatureHex,
          };
          break;
        }
        case "turq:sign_transaction": {
          const parsedTx = inspectSorobanTransactionEnvelopeXdr(
            request.params.unsignedXdr ?? "",
            {
              walletCAddress: identity.c_address,
              networkPassphrase: request.params.networkPassphrase,
              expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
            },
          );
          if (!parsedTx.ok) {
            throw new Error(parsedTx.error);
          }
          const unsignedXdr = (request.params.unsignedXdr ?? "").trim();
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
            if (
              msg.includes("missing") ||
              msg.includes("not found") ||
              msg.includes("non-existing") ||
              msg.includes("contract")
            ) {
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

  if (effectiveLoading) {
    return (
      <FullReviewScaffold headerLabel="Wallet Review" title="Loading request…">
        <div className="rounded-2xl border border-hairline bg-well p-5 text-center text-xs text-muted">
          Preparing approval details…
        </div>
      </FullReviewScaffold>
    );
  }

  if (effectiveErrorMsg || !request) {
    return (
      <FullReviewScaffold
        headerLabel="Wallet Review"
        title="Request unavailable"
        footer={
          <button
            type="button"
            onClick={() => window.close()}
            className="h-11 w-full rounded-full bg-well text-xs font-semibold text-ink hover:bg-container-high"
          >
            Close window
          </button>
        }
      >
        <ReviewErrorBox>{effectiveErrorMsg ?? "Approval request not found."}</ReviewErrorBox>
      </FullReviewScaffold>
    );
  }

  if (status !== "unlocked" || !identity) {
    return (
      <FullReviewScaffold headerLabel="Wallet Review" title="Unlock your wallet">
        <ReviewInlineGateCard
          status={status}
          contextSubtitle={`Unlock your wallet to review this request from ${request.origin}.`}
          noVaultSubtitle="Set up your Turq wallet before approving website requests."
        />
      </FullReviewScaffold>
    );
  }

  if (doneText) {
    return (
      <FullReviewScaffold
        headerLabel="Wallet Review"
        title={doneText}
        subtitle="You can return to the website tab."
        accountAddress={identity.c_address}
      >
        <div className="flex items-center justify-center gap-2 rounded-2xl bg-secondary-container p-4 text-xs font-semibold text-on-secondary-container">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{doneText}</span>
        </div>
      </FullReviewScaffold>
    );
  }

  const copy = getCopyForRequest(request);

  return (
    <FullReviewScaffold
      headerLabel={copy.headerLabel}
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
          confirmDisabled={busy || Boolean(authPreimageError) || Boolean(txInspectionError)}
          confirmDanger={Boolean(inspectedAuth?.risks.isHighRisk || inspectedTx?.risks.isHighRisk)}
          confirmTestId="dapp-confirm-approve-btn"
        />
      }
    >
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
      ) : inspectedAuth && inspectedAuth.risks.warnings.length > 0 ? (
        <SorobanAuthRiskBanners inspected={inspectedAuth} />
      ) : inspectedTx && inspectedTx.risks.warnings.length > 0 ? (
        <SorobanAuthRiskBanners inspected={inspectedTx} />
      ) : (
        <ReviewWarningBox title={copy.warningTitle}>{copy.warningBody}</ReviewWarningBox>
      )}

      <ReviewSummaryWell>
        <ReviewRow
          label="Website"
          value={request.origin}
          valueClassName="text-primary"
          breakAll
          testId="dapp-confirm-origin"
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
        {request.method === "turq:sign_auth_entry" || request.method === "turq:sign_transaction"
          ? (inspectedAuth || inspectedTx) &&
            request.params.summary && (
              <UnverifiedAppSummaryNote summary={request.params.summary} />
            )
          : request.params.summary && (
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
          {request.params.preimageXdr && (
            <div className="space-y-1">
              <p className="text-ink">Preimage XDR (base64):</p>
              <pre
                data-testid="soroban-auth-raw-xdr"
                className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2 font-mono text-[10px] text-muted"
              >
                {request.params.preimageXdr}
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
          {request.params.unsignedXdr && (
            <pre className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2 font-mono text-[10px] text-muted">
              {request.params.unsignedXdr}
            </pre>
          )}
        </div>
      </TechDetails>
    </FullReviewScaffold>
  );
}
