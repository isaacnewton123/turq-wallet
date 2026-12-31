"use client";

import type {
  InspectedSorobanAuthPreimage,
  InspectedSorobanTransaction,
} from "@turq/wallet-core/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core/stroops-format";
import type { TurqConnectMethod } from "@turq/wallet-core/turq-connect";
import type React from "react";
import { useEffect, useState } from "react";
import {
  useOptionalPlatformServices,
  type PlatformCryptoWorker,
  type PlatformServicesAdapter,
} from "../context/platform-adapter";
import type { PublicWalletIdentity } from "../types";
import { FullReviewScaffold } from "./full-approval-screen";
import {
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "./review-card";
import { ScrollableRegion } from "./scrollable-region";
import {
  SorobanAuthReviewRows,
  SorobanAuthRiskBanners,
  SorobanTransactionReviewRows,
  UnverifiedAppSummaryNote,
  formatNetworkStatus,
  summarizeSorobanAuthPreimage,
  summarizeSorobanTransaction,
} from "./soroban-auth-review";
import { StatusMessage } from "./status-message";
import { TechDetails } from "./tech-details";

export interface DappApprovalRequest {
  method: TurqConnectMethod;
  appName?: string;
  message?: string;
  preimageXdr?: string;
  unsignedXdr?: string;
  networkPassphrase?: string;
  summary?: string;
}

export interface DappReviewCopy {
  headerLabel: string;
  title: string;
  subtitle: string;
  warningTitle: string;
  warningBody: string;
  confirmLabel: string;
}

export interface DappRequestInspection {
  inspectedTx: InspectedSorobanTransaction | null;
  txInspectionError: string | null;
  inspectedAuth: InspectedSorobanAuthPreimage | null;
  authPreimageError: string | null;
  inspectionLoading: boolean;
}

export interface ExecuteDappApprovalParams {
  request: DappApprovalRequest;
  identity: Pick<PublicWalletIdentity, "c_address" | "public_key_hex">;
  signMessageDomain?: string | (() => string);
  cryptoWorker: Pick<PlatformCryptoWorker, "signOffchainMessage" | "signSorobanAuth">;
  deployAccount: (mlDsaPublicKeyHex: string) => Promise<unknown>;
  getStellarRpcUrl: () => string;
  formatActionableError: (err: unknown) => string;
  loadStellarXdr?: PlatformServicesAdapter["loadStellarXdr"];
}

export interface DappApprovalReviewProps {
  request: DappApprovalRequest | null;
  requestingOrigin: string;
  walletCAddress: string;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  approveTestId: string;
  originTestId: string;
  showFooter?: boolean;
  confirmDisabled?: boolean;
  hideWarningBanner?: boolean;
  compact?: boolean;
  beforeReview?: React.ReactNode;
  afterReview?: React.ReactNode;
}

export function getDappReviewCopy(
  req: Pick<DappApprovalRequest, "method" | "appName"> | null,
  requestingOrigin: string,
): DappReviewCopy {
  const appLabel = req?.appName?.trim() || requestingOrigin;
  switch (req?.method) {
    case "turq:sign_message":
      return {
        headerLabel: "Signature Request",
        title: `Sign message for ${appLabel}`,
        subtitle: `${requestingOrigin} wants you to sign a message`,
        warningTitle: "Review the message before signing",
        warningBody: "Only sign messages from websites and apps you trust.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_auth_entry":
      return {
        headerLabel: "Authorization Request",
        title: "Approve app action",
        subtitle: `${requestingOrigin} wants your approval to run an action with your wallet`,
        warningTitle: "Verify the requested permission",
        warningBody: "Approving lets this app complete the requested action using your wallet.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:sign_transaction":
      return {
        headerLabel: "Transaction Review",
        title: `Review transaction from ${appLabel}`,
        subtitle: `${requestingOrigin} wants you to approve and sign a transaction`,
        warningTitle: "Check the details before signing",
        warningBody: "Confirm you trust this app and recognize the action before approving.",
        confirmLabel: "Approve & Sign",
      };
    case "turq:connect":
    default:
      return {
        headerLabel: "App Connection",
        title: `Connect wallet to ${appLabel}`,
        subtitle: `${requestingOrigin} wants to view your wallet address`,
        warningTitle: "Only connect to websites you trust",
        warningBody: "Connecting shares your public wallet address. Your keys stay private.",
        confirmLabel: "Connect",
      };
  }
}

const loadDefaultStellarXdr: PlatformServicesAdapter["loadStellarXdr"] = () =>
  import("@turq/wallet-core/stellar-xdr");

const defaultFormatError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

interface AsyncInspectionState {
  key: string;
  inspectedTx: InspectedSorobanTransaction | null;
  txInspectionError: string | null;
  inspectedAuth: InspectedSorobanAuthPreimage | null;
  authPreimageError: string | null;
}

export function useDappRequestInspection(
  request: DappApprovalRequest | null,
  walletCAddress?: string | null,
): DappRequestInspection {
  const platformServices = useOptionalPlatformServices();
  const loadStellarXdr = platformServices?.services.loadStellarXdr ?? loadDefaultStellarXdr;
  const formatError = platformServices?.services.formatActionableError ?? defaultFormatError;

  const method = request?.method ?? null;
  const unsignedXdr = request?.unsignedXdr ?? "";
  const networkPassphrase = request?.networkPassphrase;
  const preimageXdr = request?.preimageXdr ?? "";

  const inspectionKey =
    method === "turq:sign_transaction"
      ? `tx:${walletCAddress ?? ""}:${networkPassphrase ?? ""}:${unsignedXdr}`
      : method === "turq:sign_auth_entry"
        ? `auth:${walletCAddress ?? ""}:${preimageXdr}`
        : null;

  const [inspectionState, setInspectionState] = useState<AsyncInspectionState | null>(null);

  useEffect(() => {
    if (!inspectionKey) return;
    let active = true;

    void loadStellarXdr()
      .then((stellarXdr) => {
        if (!active) return;
        if (method === "turq:sign_transaction") {
          const result = stellarXdr.inspectSorobanTransactionEnvelopeXdr(unsignedXdr, {
            walletCAddress,
            networkPassphrase,
            expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          });
          setInspectionState({
            key: inspectionKey,
            inspectedTx: result.ok ? result.data : null,
            txInspectionError: result.ok ? null : result.error,
            inspectedAuth: null,
            authPreimageError: null,
          });
        } else if (method === "turq:sign_auth_entry") {
          const result = stellarXdr.inspectSorobanAuthPreimageXdr(preimageXdr, {
            walletCAddress,
            expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          });
          setInspectionState({
            key: inspectionKey,
            inspectedTx: null,
            txInspectionError: null,
            inspectedAuth: result.ok ? result.data : null,
            authPreimageError: result.ok ? null : result.error,
          });
        }
      })
      .catch((err) => {
        if (!active) return;
        const message = formatError(err);
        setInspectionState({
          key: inspectionKey,
          inspectedTx: null,
          txInspectionError: method === "turq:sign_transaction" ? message : null,
          inspectedAuth: null,
          authPreimageError: method === "turq:sign_auth_entry" ? message : null,
        });
      });

    return () => {
      active = false;
    };
  }, [
    inspectionKey,
    method,
    unsignedXdr,
    networkPassphrase,
    preimageXdr,
    walletCAddress,
    loadStellarXdr,
    formatError,
  ]);

  if (!inspectionKey) {
    return {
      inspectedTx: null,
      txInspectionError: null,
      inspectedAuth: null,
      authPreimageError: null,
      inspectionLoading: false,
    };
  }

  const isCurrent = inspectionState?.key === inspectionKey;
  return {
    inspectedTx: isCurrent ? inspectionState.inspectedTx : null,
    txInspectionError: isCurrent ? inspectionState.txInspectionError : null,
    inspectedAuth: isCurrent ? inspectionState.inspectedAuth : null,
    authPreimageError: isCurrent ? inspectionState.authPreimageError : null,
    inspectionLoading: !isCurrent,
  };
}

export async function executeDappApproval({
  request,
  identity,
  signMessageDomain,
  cryptoWorker,
  deployAccount,
  getStellarRpcUrl,
  formatActionableError,
  loadStellarXdr,
}: ExecuteDappApprovalParams): Promise<unknown> {
  switch (request.method) {
    case "turq:connect": {
      return {
        cAddress: identity.c_address,
        publicKeyHex: identity.public_key_hex,
        network: "stellar:testnet",
      };
    }
    case "turq:sign_message": {
      const domain =
        typeof signMessageDomain === "function" ? signMessageDomain() : (signMessageDomain ?? "");
      return cryptoWorker.signOffchainMessage(domain, request.message ?? "");
    }
    case "turq:sign_auth_entry": {
      const stellarXdr = await (loadStellarXdr ?? loadDefaultStellarXdr)();
      const parsedAuth = stellarXdr.inspectSorobanAuthPreimageXdr(request.preimageXdr ?? "", {
        walletCAddress: identity.c_address,
        expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      });
      if (!parsedAuth.ok) {
        throw new Error(parsedAuth.error);
      }
      const payloadHex = parsedAuth.data.payloadHex;
      const signatureHex = await cryptoWorker.signSorobanAuth(payloadHex);
      return {
        cAddress: identity.c_address,
        payloadHex,
        signatureHex,
      };
    }
    case "turq:sign_transaction": {
      const stellarXdr = await (loadStellarXdr ?? loadDefaultStellarXdr)();
      const parsedTx = stellarXdr.inspectSorobanTransactionEnvelopeXdr(request.unsignedXdr ?? "", {
        walletCAddress: identity.c_address,
        networkPassphrase: request.networkPassphrase,
        expectedNetworkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      });
      if (!parsedTx.ok) {
        throw new Error(parsedTx.error);
      }
      const unsignedXdr = (request.unsignedXdr ?? "").trim();
      const rpcUrl = getStellarRpcUrl();
      const expLedger = await stellarXdr.resolveExpirationLedger(rpcUrl);
      const signOnce = () =>
        stellarXdr.signAndEnforceEnvelope({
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
          await deployAccount(identity.public_key_hex);
          enforced = await signOnce();
        } else {
          throw firstErr;
        }
      }
      return {
        cAddress: identity.c_address,
        signedXdr: enforced.enforcingTxXdr,
        minResourceFeeStroops: enforced.minResourceFeeStroops,
      };
    }
  }
}

export function DappApprovalReview({
  request,
  requestingOrigin,
  walletCAddress,
  busy,
  onApprove,
  onReject,
  approveTestId,
  originTestId,
  showFooter = true,
  confirmDisabled = false,
  hideWarningBanner = false,
  compact = false,
  beforeReview,
  afterReview,
}: DappApprovalReviewProps) {
  const copy = getDappReviewCopy(request, requestingOrigin);
  const { inspectedTx, txInspectionError, inspectedAuth, authPreimageError, inspectionLoading } =
    useDappRequestInspection(request, walletCAddress);
  const isSorobanInspectionMethod =
    request?.method === "turq:sign_transaction" || request?.method === "turq:sign_auth_entry";
  const inspectionLoadingText =
    request?.method === "turq:sign_transaction"
      ? "Inspecting transaction details…"
      : request?.method === "turq:sign_auth_entry"
        ? "Inspecting authorization details…"
        : null;

  const plainSummary = inspectedAuth
    ? summarizeSorobanAuthPreimage(inspectedAuth, walletCAddress)
    : inspectedTx
      ? summarizeSorobanTransaction(inspectedTx, walletCAddress)
      : null;

  const plainActionLabel = plainSummary
    ? plainSummary.actionLabel
    : request?.method === "turq:connect"
      ? "Share public wallet address"
      : request?.method === "turq:sign_message"
        ? "Sign message"
        : inspectionLoading
          ? "Checking requested action…"
          : "App request";

  const inspectedNetwork = inspectedAuth ?? inspectedTx;

  return (
    <FullReviewScaffold
      headerLabel={copy.headerLabel}
      title={request ? copy.title : "Invalid request"}
      subtitle={request ? copy.subtitle : undefined}
      accountAddress={walletCAddress}
      compact={compact}
      footer={
        request && showFooter ? (
          <ReviewTwoButtonFooter
            cancelLabel="Reject"
            onCancel={onReject}
            confirmLabel={busy ? "Signing…" : inspectionLoading ? "Inspecting…" : copy.confirmLabel}
            onConfirm={onApprove}
            cancelDisabled={busy}
            confirmDisabled={
              busy ||
              confirmDisabled ||
              inspectionLoading ||
              Boolean(authPreimageError) ||
              Boolean(txInspectionError)
            }
            confirmDanger={Boolean(
              inspectedAuth?.risks.isHighRisk || inspectedTx?.risks.isHighRisk,
            )}
            confirmTestId={approveTestId}
          />
        ) : undefined
      }
    >
      {beforeReview}

      {request && (
        <>
          <ReviewErrorBox
            title={
              authPreimageError ? "Invalid Authorization Preimage" : "Invalid Soroban Transaction"
            }
            compact={compact}
            testId={authPreimageError ? "invalid-auth-preimage-alert" : "invalid-soroban-tx-alert"}
          >
            {authPreimageError ?? txInspectionError ?? null}
          </ReviewErrorBox>

          {(() => {
            const showRiskBanners = !authPreimageError && !txInspectionError && !hideWarningBanner;
            const activeRiskInspection = showRiskBanners
              ? inspectedAuth && inspectedAuth.risks.warnings.length > 0
                ? inspectedAuth
                : inspectedTx && inspectedTx.risks.warnings.length > 0
                  ? inspectedTx
                  : null
              : null;

            return (
              <>
                <SorobanAuthRiskBanners inspected={activeRiskInspection} compact={compact} />
                {showRiskBanners && !activeRiskInspection && (
                  <ReviewWarningBox title={copy.warningTitle} compact={compact}>
                    {copy.warningBody}
                  </ReviewWarningBox>
                )}
              </>
            );
          })()}

          {isSorobanInspectionMethod && (
            <StatusMessage
              data-testid="dapp-inspection-loading"
              className={
                compact
                  ? "rounded-2xl border border-hairline bg-well p-2.5 text-center text-xs text-muted"
                  : "rounded-2xl border border-hairline bg-well p-3 text-center text-xs text-muted @sm/wallet:p-3.5"
              }
            >
              {inspectionLoading ? inspectionLoadingText : null}
            </StatusMessage>
          )}

          <ReviewSummaryWell
            compact={compact}
            footer={
              request.method === "turq:sign_auth_entry" ||
              request.method === "turq:sign_transaction"
                ? (inspectedAuth || inspectedTx) &&
                  request.summary && (
                    <UnverifiedAppSummaryNote summary={request.summary} compact={compact} />
                  )
                : request.summary && (
                    <p
                      className={
                        compact
                          ? "py-1.5 text-xs font-medium text-ink wrap-anywhere"
                          : "py-2.5 text-xs font-medium text-ink wrap-anywhere @sm/wallet:py-3"
                      }
                    >
                      {request.summary}
                    </p>
                  )
            }
          >
            <ReviewRow
              label="Website"
              value={requestingOrigin}
              valueClassName="text-primary"
              breakAll
              compact={compact}
              testId={originTestId}
            />
            <ReviewRow
              label="Action"
              value={plainActionLabel}
              compact={compact}
              testId="dapp-review-action"
            />
            {plainSummary?.balanceImpactLabel && (
              <ReviewRow
                label="Balance impact"
                value={plainSummary.balanceImpactLabel}
                valueClassName={
                  plainSummary.balanceImpactLabel.startsWith("+") ? "text-success" : "text-ink"
                }
                compact={compact}
                testId="dapp-review-balance-impact"
              />
            )}
            {inspectedNetwork && (
              <ReviewRow
                label="Network"
                value={formatNetworkStatus(
                  inspectedNetwork.networkName,
                  inspectedNetwork.networkMatchesExpected,
                )}
                valueClassName={
                  inspectedNetwork.networkMatchesExpected ? "text-ink" : "text-danger"
                }
                compact={compact}
                testId="dapp-review-network"
              />
            )}
            <ReviewRow
              label="Network fee"
              value={isSorobanInspectionMethod ? "Free (Sponsored)" : "Free"}
              valueClassName="text-success"
              compact={compact}
              testId="dapp-review-network-fee"
            />
            {request.message && (
              <div className={compact ? "min-w-0 py-1.5" : "min-w-0 py-2.5 @sm/wallet:py-3"}>
                <dt className="text-muted">Message</dt>
                <dd className="m-0">
                  <ScrollableRegion
                    as="pre"
                    label="Message to sign"
                    className={
                      compact
                        ? "mt-1 w-full max-w-full overflow-auto whitespace-pre-wrap wrap-anywhere rounded-xl border border-hairline bg-card p-2 font-mono text-caption text-ink"
                        : "mt-1.5 w-full max-w-full overflow-auto whitespace-pre-wrap wrap-anywhere rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-ink @sm/wallet:p-3 @sm/wallet:text-xs"
                    }
                  >
                    {request.message}
                  </ScrollableRegion>
                </dd>
              </div>
            )}
          </ReviewSummaryWell>

          <TechDetails label="View Details">
            <div className="min-w-0 space-y-2">
              {inspectedAuth && (
                <>
                  <dl className="m-0 divide-y divide-hairline">
                    <SorobanAuthReviewRows
                      inspected={inspectedAuth}
                      walletCAddress={walletCAddress}
                      compact={compact}
                    />
                  </dl>
                  {inspectedAuth.hasTruncatedValues && (
                    <p
                      className="text-caption text-caution"
                      data-testid="soroban-auth-truncated-note"
                    >
                      Some deep or large values were truncated for safe display. Inspect the raw XDR
                      below.
                    </p>
                  )}
                </>
              )}
              {inspectedTx && (
                <>
                  <dl className="m-0 divide-y divide-hairline">
                    <SorobanTransactionReviewRows
                      inspected={inspectedTx}
                      walletCAddress={walletCAddress}
                      compact={compact}
                    />
                  </dl>
                  {inspectedTx.hasTruncatedValues && (
                    <p
                      className="text-caption text-caution"
                      data-testid="soroban-tx-truncated-note"
                    >
                      Some deep or large values were truncated for safe display. Inspect the raw XDR
                      below.
                    </p>
                  )}
                </>
              )}
              <div className="min-w-0 space-y-1.5 border-t border-hairline pt-2 @sm/wallet:space-y-2">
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
                {request.preimageXdr && (
                  <div className="space-y-1">
                    <p className="text-ink">Preimage XDR (base64):</p>
                    <ScrollableRegion
                      as="pre"
                      code
                      label="Preimage XDR"
                      data-testid="soroban-auth-raw-xdr"
                      className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2 font-mono text-2xs text-muted @sm/wallet:p-2.5"
                    >
                      {request.preimageXdr}
                    </ScrollableRegion>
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
                        {inspectedTx.totalAuthEntryCount} (
                        {inspectedTx.matchingWalletAuthEntryCount} matching your Smart Account)
                      </span>
                    </p>
                  </>
                )}
                {request.unsignedXdr && (
                  <ScrollableRegion
                    as="pre"
                    code
                    label="Unsigned transaction XDR"
                    className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2 font-mono text-2xs text-muted @sm/wallet:p-2.5"
                  >
                    {request.unsignedXdr}
                  </ScrollableRegion>
                )}
              </div>
            </div>
          </TechDetails>

          {afterReview}
        </>
      )}
    </FullReviewScaffold>
  );
}
