"use client";

import type {
  DecodedSorobanInvocation,
  InspectedSorobanAuthPreimage,
  InspectedSorobanTransaction,
} from "@turq/wallet-core/stellar-xdr";
import { truncateStrKey } from "@turq/wallet-core/stroops-format";
import { ReviewErrorBox, ReviewRow, ReviewWarningBox } from "@turq/wallet-ui/review-card";

export function SorobanAuthRiskBanners({
  inspected,
}: {
  inspected: Pick<InspectedSorobanAuthPreimage, "risks">;
}) {
  if (inspected.risks.warnings.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2.5" data-testid="soroban-auth-risk-banners">
      {inspected.risks.warnings.map((warning) =>
        warning.severity === "danger" ? (
          <ReviewErrorBox
            key={`${warning.code}-${warning.title}`}
            title={warning.title}
            testId={`soroban-auth-risk-${warning.code.toLowerCase()}`}
          >
            {warning.description}
          </ReviewErrorBox>
        ) : (
          <ReviewWarningBox
            key={`${warning.code}-${warning.title}`}
            title={warning.title}
            testId={`soroban-auth-risk-${warning.code.toLowerCase()}`}
          >
            {warning.description}
          </ReviewWarningBox>
        ),
      )}
    </div>
  );
}

function SubInvocationTree({
  invocations,
  walletCAddress,
  depth = 0,
}: {
  invocations: DecodedSorobanInvocation[];
  walletCAddress?: string | null;
  depth?: number;
}) {
  return (
    <ul className={depth > 0 ? "mt-2 space-y-2 border-l border-hairline pl-3" : "space-y-2"}>
      {invocations.map((inv, idx) => {
        const isSelfCall = Boolean(walletCAddress && inv.contractId === walletCAddress);
        return (
          <li
            key={`${depth}-${idx}-${inv.functionName}-${inv.contractId ?? inv.kind}`}
            className="rounded-xl border border-hairline bg-card p-2.5 text-[11px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                className={`font-mono font-semibold ${isSelfCall ? "text-danger" : "text-ink"}`}
                translate="no"
              >
                {inv.functionName}
              </span>
              {inv.contractId ? (
                <span
                  className={`font-mono text-[10px] ${isSelfCall ? "font-semibold text-danger" : "text-muted"}`}
                  title={inv.contractId}
                  translate="no"
                >
                  {truncateStrKey(inv.contractId, 6, 5)}
                  {isSelfCall ? " (Your Smart Account)" : ""}
                </span>
              ) : (
                <span className="font-mono text-[10px] text-muted">{inv.kind}</span>
              )}
            </div>
            {inv.args.length > 0 && (
              <ol className="mt-1.5 space-y-0.5 font-mono text-[10px] text-muted">
                {inv.args.map((arg, argIdx) => (
                  <li key={argIdx} className="break-words [overflow-wrap:anywhere]">
                    <span className="text-muted">#{argIdx + 1}:</span>{" "}
                    <span className="text-ink">{arg}</span>
                  </li>
                ))}
              </ol>
            )}
            {inv.subInvocations.length > 0 && (
              <SubInvocationTree
                invocations={inv.subInvocations}
                walletCAddress={walletCAddress}
                depth={depth + 1}
              />
            )}
            {inv.subInvocationsTruncated && (
              <p className="mt-1 text-[10px] text-caution">
                Additional nested sub-invocations truncated — see View Details.
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SorobanAuthReviewRows({
  inspected,
  walletCAddress,
}: {
  inspected: InspectedSorobanAuthPreimage;
  walletCAddress?: string | null;
}) {
  const { rootInvocation } = inspected;
  const isRootSelfCall = Boolean(
    walletCAddress && rootInvocation.contractId === walletCAddress,
  );

  return (
    <>
      <ReviewRow
        label="Network"
        value={
          inspected.networkMatchesExpected
            ? `${inspected.networkName} (Verified)`
            : `${inspected.networkName} (Mismatch)`
        }
        valueClassName={inspected.networkMatchesExpected ? "text-ink" : "text-danger"}
        testId="soroban-auth-network"
      />

      {rootInvocation.contractId ? (
        <ReviewRow
          label="Contract"
          value={
            <span title={rootInvocation.contractId}>
              {truncateStrKey(rootInvocation.contractId, 6, 5)}
              {isRootSelfCall ? " (Your Smart Account)" : ""}
            </span>
          }
          valueClassName={isRootSelfCall ? "text-danger" : "text-ink"}
          mono
          testId="soroban-auth-contract"
        />
      ) : (
        <ReviewRow
          label="Action"
          value="Create Contract (Host Function)"
          testId="soroban-auth-contract"
        />
      )}

      <ReviewRow
        label="Function"
        value={rootInvocation.functionName}
        valueClassName={isRootSelfCall ? "text-danger" : "text-ink"}
        mono
        testId="soroban-auth-function"
      />

      {rootInvocation.createContractDetails?.deployerAddress && (
        <ReviewRow
          label="Deployer"
          value={truncateStrKey(rootInvocation.createContractDetails.deployerAddress, 6, 5)}
          mono
        />
      )}

      {rootInvocation.createContractDetails?.wasmHashHex && (
        <ReviewRow
          label="WASM Hash"
          value={truncateStrKey(rootInvocation.createContractDetails.wasmHashHex, 8, 8)}
          mono
        />
      )}

      {rootInvocation.args.length > 0 ? (
        <div className="min-w-0 py-3" data-testid="soroban-auth-args">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Arguments ({rootInvocation.args.length})</span>
            {rootInvocation.argsTruncated && (
              <span className="text-[10px] font-medium text-caution">Truncated</span>
            )}
          </div>
          <ol className="mt-1.5 max-h-36 space-y-1 overflow-auto rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
            {rootInvocation.args.map((arg, idx) => (
              <li key={idx} className="break-words [overflow-wrap:anywhere]">
                <span className="text-muted">#{idx + 1}:</span> {arg}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <ReviewRow label="Arguments" value="None" valueClassName="text-muted" />
      )}

      {rootInvocation.subInvocations.length > 0 && (
        <div className="min-w-0 py-3" data-testid="soroban-auth-sub-invocations">
          <p className="mb-1.5 text-muted">
            Sub-invocations ({rootInvocation.subInvocations.length})
          </p>
          <SubInvocationTree
            invocations={rootInvocation.subInvocations}
            walletCAddress={walletCAddress}
          />
          {rootInvocation.subInvocationsTruncated && (
            <p className="mt-1.5 text-[10px] text-caution">
              Additional sub-invocations were truncated. Inspect the raw XDR in View Details.
            </p>
          )}
        </div>
      )}

      <ReviewRow
        label="Expires Ledger"
        value={inspected.signatureExpirationLedger.toLocaleString("en-US")}
        mono
        testId="soroban-auth-expiration"
      />

      <ReviewRow
        label="Nonce"
        value={inspected.nonce}
        mono
        breakAll
        testId="soroban-auth-nonce"
      />

      {inspected.hasTruncatedValues && (
        <p className="py-2.5 text-[11px] text-caution" data-testid="soroban-auth-truncated-note">
          Some deep or large values were truncated for safe display. Inspect the raw XDR in View Details.
        </p>
      )}
    </>
  );
}

export function SorobanTransactionReviewRows({
  inspected,
  walletCAddress,
}: {
  inspected: InspectedSorobanTransaction;
  walletCAddress?: string | null;
}) {
  const { outerInvocation, authEntries } = inspected;
  const isOuterSelfCall = Boolean(
    walletCAddress && outerInvocation.contractId === walletCAddress,
  );

  return (
    <>
      <ReviewRow
        label="Network"
        value={
          inspected.networkMatchesExpected
            ? `${inspected.networkName} (Verified)`
            : `${inspected.networkName} (Mismatch)`
        }
        valueClassName={inspected.networkMatchesExpected ? "text-ink" : "text-danger"}
        testId="soroban-tx-network"
      />

      {outerInvocation.contractId ? (
        <ReviewRow
          label="Contract"
          value={
            <span title={outerInvocation.contractId}>
              {truncateStrKey(outerInvocation.contractId, 6, 5)}
              {isOuterSelfCall ? " (Your Smart Account)" : ""}
            </span>
          }
          valueClassName={isOuterSelfCall ? "text-danger" : "text-ink"}
          mono
          testId="soroban-tx-contract"
        />
      ) : (
        <ReviewRow
          label="Action"
          value={
            outerInvocation.kind === "upload_contract_wasm"
              ? "Upload Contract WASM"
              : "Create Contract (Host Function)"
          }
          testId="soroban-tx-contract"
        />
      )}

      <ReviewRow
        label="Function"
        value={outerInvocation.functionName}
        valueClassName={isOuterSelfCall ? "text-danger" : "text-ink"}
        mono
        testId="soroban-tx-function"
      />

      {outerInvocation.createContractDetails?.deployerAddress && (
        <ReviewRow
          label="Deployer"
          value={truncateStrKey(outerInvocation.createContractDetails.deployerAddress, 6, 5)}
          mono
        />
      )}

      {outerInvocation.createContractDetails?.wasmHashHex && (
        <ReviewRow
          label="WASM Hash"
          value={truncateStrKey(outerInvocation.createContractDetails.wasmHashHex, 8, 8)}
          mono
        />
      )}

      {outerInvocation.args.length > 0 ? (
        <div className="min-w-0 py-3" data-testid="soroban-tx-args">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Arguments ({outerInvocation.args.length})</span>
            {outerInvocation.argsTruncated && (
              <span className="text-[10px] font-medium text-caution">Truncated</span>
            )}
          </div>
          <ol className="mt-1.5 max-h-36 space-y-1 overflow-auto rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
            {outerInvocation.args.map((arg, idx) => (
              <li key={idx} className="break-words [overflow-wrap:anywhere]">
                <span className="text-muted">#{idx + 1}:</span> {arg}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <ReviewRow label="Arguments" value="None" valueClassName="text-muted" />
      )}

      {authEntries.length > 0 ? (
        <div className="min-w-0 py-3" data-testid="soroban-tx-auth-entries">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-muted">
              Authorizations ({inspected.totalAuthEntryCount})
            </span>
            {inspected.matchingWalletAuthEntryCount > 0 && (
              <span className="text-[10px] font-semibold text-primary">
                {inspected.matchingWalletAuthEntryCount} for your Smart Account
              </span>
            )}
          </div>
          <div className="space-y-2.5">
            {authEntries.map((entry, idx) => (
              <div
                key={`${idx}-${entry.credentialAddress ?? entry.credentialsType}`}
                className="space-y-1.5 rounded-xl border border-hairline bg-well/60 p-2.5"
                data-testid={`soroban-tx-auth-entry-${idx}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                  <span className="font-semibold text-muted">
                    Auth #{idx + 1}
                    {entry.matchesWallet ? " · Your Smart Account" : ""}
                  </span>
                  {entry.credentialAddress ? (
                    <span
                      className={`font-mono ${entry.matchesWallet ? "text-primary" : "text-muted"}`}
                      title={entry.credentialAddress}
                      translate="no"
                    >
                      {truncateStrKey(entry.credentialAddress, 6, 5)}
                    </span>
                  ) : (
                    <span className="font-mono text-muted">{entry.credentialsType}</span>
                  )}
                </div>
                <SubInvocationTree
                  invocations={[entry.rootInvocation]}
                  walletCAddress={walletCAddress}
                />
              </div>
            ))}
          </div>
          {inspected.authEntriesTruncated && (
            <p className="mt-1.5 text-[10px] text-caution">
              Additional authorization entries were truncated. Inspect the raw XDR in View Details.
            </p>
          )}
        </div>
      ) : (
        <ReviewRow label="Authorizations" value="None" valueClassName="text-muted" />
      )}

      {inspected.hasTruncatedValues && (
        <p className="py-2.5 text-[11px] text-caution" data-testid="soroban-tx-truncated-note">
          Some deep or large values were truncated for safe display. Inspect the raw XDR in View Details.
        </p>
      )}
    </>
  );
}

export function UnverifiedAppSummaryNote({ summary }: { summary: string }) {
  const trimmed = summary.trim();
  if (!trimmed) return null;

  return (
    <div
      className="min-w-0 py-3"
      data-testid="unverified-app-summary"
    >
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
        App-provided note (unverified)
      </span>
      <p className="mt-1.5 rounded-xl border border-dashed border-hairline bg-card/60 p-2.5 text-xs text-muted break-words [overflow-wrap:anywhere]">
        {trimmed}
      </p>
    </div>
  );
}
