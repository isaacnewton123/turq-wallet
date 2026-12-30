"use client";

import type {
  DecodedSorobanAuthReviewEntry,
  DecodedSorobanInvocation,
  InspectedSorobanTxAuth,
} from "@turq/wallet-core/stellar-xdr";
import { truncateStrKey } from "@turq/wallet-core/stroops-format";
import { ReviewErrorBox, ReviewRow, ReviewSummaryWell, ReviewWarningBox } from "./review-card";

function InvocationSubtree({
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
                  className={`font-mono text-[10px] ${
                    isSelfCall ? "font-semibold text-danger" : "text-muted"
                  }`}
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
                    <span className="text-muted/75">#{argIdx + 1}:</span>{" "}
                    <span className="text-ink">{arg}</span>
                  </li>
                ))}
              </ol>
            )}
            {inv.subInvocations.length > 0 && (
              <InvocationSubtree
                invocations={inv.subInvocations}
                walletCAddress={walletCAddress}
                depth={depth + 1}
              />
            )}
            {inv.subInvocationsTruncated && (
              <p className="mt-1 text-[10px] text-caution">
                Additional nested sub-invocations truncated.
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TxAuthEntryCard({
  entry,
  totalEntries,
  walletCAddress,
}: {
  entry: DecodedSorobanAuthReviewEntry;
  totalEntries: number;
  walletCAddress?: string | null;
}) {
  const { rootInvocation } = entry;
  const isRootSelfCall = Boolean(walletCAddress && rootInvocation.contractId === walletCAddress);
  const signerLabel = entry.authorizingAddress
    ? `${truncateStrKey(entry.authorizingAddress, 6, 5)}${entry.matchesWallet ? " (Your Smart Account)" : ""}`
    : entry.credentialType === "sorobanCredentialsSourceAccount"
      ? "Source Account"
      : "Unknown signer";

  return (
    <ReviewSummaryWell className="space-y-0" >
      <div
        className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[11px] sm:py-3"
        data-testid={`approval-auth-entry-${entry.index}`}
      >
        <span className="font-semibold text-ink">
          Authorization {totalEntries > 1 ? `#${entry.index + 1}` : "entry"}
        </span>
        <span
          className={`font-mono text-[10px] ${entry.matchesWallet ? "font-semibold text-primary" : "text-muted"}`}
          title={entry.authorizingAddress ?? undefined}
          translate="no"
        >
          {signerLabel}
          {entry.usesDelegates ? " (Delegated)" : ""}
        </span>
      </div>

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
        />
      ) : (
        <ReviewRow label="Action" value="Create Contract (Host Function)" />
      )}

      <ReviewRow
        label="Method"
        value={rootInvocation.functionName}
        valueClassName={isRootSelfCall ? "text-danger" : "text-ink"}
        mono
      />

      {rootInvocation.args.length > 0 ? (
        <div className="min-w-0 py-2.5 sm:py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Arguments ({rootInvocation.args.length})</span>
            {rootInvocation.argsTruncated && (
              <span className="text-[10px] font-medium text-caution">Truncated</span>
            )}
          </div>
          <ol className="mt-1.5 max-h-32 space-y-1 overflow-auto rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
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

      {rootInvocation.subInvocations.length > 0 ? (
        <div
          className="min-w-0 py-2.5 sm:py-3"
          data-testid={`approval-auth-sub-invocations-${entry.index}`}
        >
          <p className="mb-1.5 font-medium text-caution">
            Nested sub-invocations ({rootInvocation.subInvocations.length})
          </p>
          <InvocationSubtree
            invocations={rootInvocation.subInvocations}
            walletCAddress={walletCAddress}
          />
          {rootInvocation.subInvocationsTruncated && (
            <p className="mt-1.5 text-[10px] text-caution">
              Additional nested sub-invocations were truncated.
            </p>
          )}
        </div>
      ) : (
        <ReviewRow
          label="Sub-invocations"
          value="None (leaf call)"
          valueClassName="text-success"
        />
      )}

      {entry.hasTruncatedValues && (
        <p className="py-2 text-[11px] text-caution">
          Some deep or large values were truncated for safe display.
        </p>
      )}
    </ReviewSummaryWell>
  );
}

export function SorobanTxAuthReview({
  inspected,
  walletCAddress,
}: {
  inspected: InspectedSorobanTxAuth;
  walletCAddress?: string | null;
}) {
  return (
    <div className="space-y-3" data-testid="approval-decoded-auth-section">
      {inspected.risks.warnings.length > 0 && (
        <div className="space-y-2.5" data-testid="approval-auth-risk-banners">
          {inspected.risks.warnings.map((warning) =>
            warning.severity === "danger" ? (
              <ReviewErrorBox
                key={`${warning.code}-${warning.title}`}
                title={warning.title}
                testId={`approval-auth-risk-${warning.code.toLowerCase()}`}
              >
                {warning.description}
              </ReviewErrorBox>
            ) : (
              <ReviewWarningBox
                key={`${warning.code}-${warning.title}`}
                title={warning.title}
                testId={`approval-auth-risk-${warning.code.toLowerCase()}`}
              >
                {warning.description}
              </ReviewWarningBox>
            ),
          )}
        </div>
      )}

      {inspected.entries.length > 0 && (
        <div className="space-y-2.5" data-testid="approval-auth-tree">
          <div className="flex items-center justify-between px-1 text-[11px]">
            <span className="font-semibold text-ink">
              Decoded authorizations ({inspected.entries.length})
            </span>
            <span className="text-muted">
              {inspected.networkMatchesExpected
                ? `${inspected.networkName} (Verified)`
                : `${inspected.networkName} (Mismatch)`}
            </span>
          </div>
          {inspected.entries.map((entry) => (
            <TxAuthEntryCard
              key={entry.index}
              entry={entry}
              totalEntries={inspected.entries.length}
              walletCAddress={walletCAddress}
            />
          ))}
        </div>
      )}
    </div>
  );
}
