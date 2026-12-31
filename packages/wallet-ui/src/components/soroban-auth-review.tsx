"use client";

import type {
  DecodedSorobanAuthReviewEntry,
  DecodedSorobanInvocation,
  InspectedSorobanAuthPreimage,
  InspectedSorobanTransaction,
  InspectedSorobanTxAuth,
} from "@turq/wallet-core/stellar-xdr";
import { truncateStrKey } from "@turq/wallet-core/stroops-format";
import { useOptionalPlatformServices } from "../context/platform-adapter";
import { ReviewErrorBox, ReviewRow, ReviewSummaryWell, ReviewWarningBox } from "./review-card";
import { ScrollableRegion } from "./scrollable-region";

function useIsCompact(compact?: boolean): boolean {
  const services = useOptionalPlatformServices();
  return compact ?? services?.surface.isCompact ?? false;
}

export function SorobanAuthRiskBanners({
  inspected,
  compact,
}: {
  inspected: Pick<InspectedSorobanAuthPreimage, "risks">;
  compact?: boolean;
}) {
  const isCompact = useIsCompact(compact);
  if (inspected.risks.warnings.length === 0) {
    return null;
  }

  return (
    <div
      className={isCompact ? "space-y-2" : "space-y-2.5"}
      data-testid="soroban-auth-risk-banners"
    >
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
  compact = false,
}: {
  invocations: DecodedSorobanInvocation[];
  walletCAddress?: string | null;
  depth?: number;
  compact?: boolean;
}) {
  return (
    <ul
      className={
        depth > 0
          ? compact
            ? "mt-1.5 space-y-1.5 border-l border-hairline pl-2.5"
            : "mt-2 space-y-2 border-l border-hairline pl-3"
          : compact
            ? "space-y-1.5"
            : "space-y-2"
      }
    >
      {invocations.map((inv, idx) => {
        const isSelfCall = Boolean(walletCAddress && inv.contractId === walletCAddress);
        return (
          <li
            key={`${depth}-${idx}-${inv.functionName}-${inv.contractId ?? inv.kind}`}
            className={`rounded-xl border border-hairline bg-card ${compact ? "p-2" : "p-2.5"} text-[11px]`}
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
              <ol
                className={`${compact ? "mt-1" : "mt-1.5"} space-y-0.5 font-mono text-[10px] text-muted`}
              >
                {inv.args.map((arg, argIdx) => (
                  <li key={argIdx} className="wrap-anywhere">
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
                compact={compact}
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
  compact,
}: {
  inspected: InspectedSorobanAuthPreimage;
  walletCAddress?: string | null;
  compact?: boolean;
}) {
  const isCompact = useIsCompact(compact);
  const { rootInvocation } = inspected;
  const isRootSelfCall = Boolean(walletCAddress && rootInvocation.contractId === walletCAddress);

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
        <div className={`min-w-0 ${isCompact ? "py-2.5" : "py-3"}`} data-testid="soroban-auth-args">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Arguments ({rootInvocation.args.length})</span>
            {rootInvocation.argsTruncated && (
              <span className="text-[10px] font-medium text-caution">Truncated</span>
            )}
          </div>
          <ScrollableRegion
            label="Contract arguments"
            className={`mt-1.5 ${isCompact ? "max-h-32 p-2" : "max-h-36 p-2.5"} overflow-auto rounded-xl border border-hairline bg-card`}
          >
            <ol className="space-y-1 font-mono text-[11px] text-ink">
              {rootInvocation.args.map((arg, idx) => (
                <li key={idx} className="wrap-anywhere">
                  <span className="text-muted">#{idx + 1}:</span> {arg}
                </li>
              ))}
            </ol>
          </ScrollableRegion>
        </div>
      ) : (
        <ReviewRow label="Arguments" value="None" valueClassName="text-muted" />
      )}

      {rootInvocation.subInvocations.length > 0 && (
        <div
          className={`min-w-0 ${isCompact ? "py-2.5" : "py-3"}`}
          data-testid="soroban-auth-sub-invocations"
        >
          <p className="mb-1.5 text-muted">
            Sub-invocations ({rootInvocation.subInvocations.length})
          </p>
          <SubInvocationTree
            invocations={rootInvocation.subInvocations}
            walletCAddress={walletCAddress}
            compact={isCompact}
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

      <ReviewRow label="Nonce" value={inspected.nonce} mono breakAll testId="soroban-auth-nonce" />

      {inspected.hasTruncatedValues && (
        <p
          className={`${isCompact ? "py-2" : "py-2.5"} text-[11px] text-caution`}
          data-testid="soroban-auth-truncated-note"
        >
          Some deep or large values were truncated for safe display. Inspect the raw XDR in View
          Details.
        </p>
      )}
    </>
  );
}

export function SorobanTransactionReviewRows({
  inspected,
  walletCAddress,
  compact,
}: {
  inspected: InspectedSorobanTransaction;
  walletCAddress?: string | null;
  compact?: boolean;
}) {
  const isCompact = useIsCompact(compact);
  const { outerInvocation, authEntries } = inspected;
  const isOuterSelfCall = Boolean(walletCAddress && outerInvocation.contractId === walletCAddress);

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
        <div className={`min-w-0 ${isCompact ? "py-2.5" : "py-3"}`} data-testid="soroban-tx-args">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Arguments ({outerInvocation.args.length})</span>
            {outerInvocation.argsTruncated && (
              <span className="text-[10px] font-medium text-caution">Truncated</span>
            )}
          </div>
          <ScrollableRegion
            label="Transaction arguments"
            className={`mt-1.5 ${isCompact ? "max-h-32 p-2" : "max-h-36 p-2.5"} overflow-auto rounded-xl border border-hairline bg-card`}
          >
            <ol className="space-y-1 font-mono text-[11px] text-ink">
              {outerInvocation.args.map((arg, idx) => (
                <li key={idx} className="wrap-anywhere">
                  <span className="text-muted">#{idx + 1}:</span> {arg}
                </li>
              ))}
            </ol>
          </ScrollableRegion>
        </div>
      ) : (
        <ReviewRow label="Arguments" value="None" valueClassName="text-muted" />
      )}

      {authEntries.length > 0 ? (
        <div
          className={`min-w-0 ${isCompact ? "py-2.5" : "py-3"}`}
          data-testid="soroban-tx-auth-entries"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-muted">Authorizations ({inspected.totalAuthEntryCount})</span>
            {inspected.matchingWalletAuthEntryCount > 0 && (
              <span className="text-[10px] font-semibold text-primary">
                {inspected.matchingWalletAuthEntryCount} for your Smart Account
              </span>
            )}
          </div>
          <div className={isCompact ? "space-y-2" : "space-y-2.5"}>
            {authEntries.map((entry, idx) => (
              <div
                key={`${idx}-${entry.credentialAddress ?? entry.credentialsType}`}
                className={`space-y-1.5 rounded-xl border border-hairline bg-well/60 ${isCompact ? "p-2" : "p-2.5"}`}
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
                  compact={isCompact}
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
        <p
          className={`${isCompact ? "py-2" : "py-2.5"} text-[11px] text-caution`}
          data-testid="soroban-tx-truncated-note"
        >
          Some deep or large values were truncated for safe display. Inspect the raw XDR in View
          Details.
        </p>
      )}
    </>
  );
}

export function UnverifiedAppSummaryNote({
  summary,
  compact,
}: {
  summary: string;
  compact?: boolean;
}) {
  const isCompact = useIsCompact(compact);
  const trimmed = summary.trim();
  if (!trimmed) return null;

  return (
    <div
      className={`min-w-0 ${isCompact ? "py-2.5" : "py-3"}`}
      data-testid="unverified-app-summary"
    >
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
        App-provided note (unverified)
      </span>
      <p
        className={`${isCompact ? "mt-1 p-2" : "mt-1.5 p-2.5"} rounded-xl border border-dashed border-hairline bg-card/60 text-xs text-muted wrap-anywhere`}
      >
        {trimmed}
      </p>
    </div>
  );
}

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
                  <li key={argIdx} className="wrap-anywhere">
                    <span className="text-muted">#{argIdx + 1}:</span>{" "}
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
    <ReviewSummaryWell className="space-y-0">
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
          <ScrollableRegion
            label={
              totalEntries > 1
                ? `Authorization #${entry.index + 1} arguments`
                : "Authorization arguments"
            }
            className="mt-1.5 max-h-32 overflow-auto rounded-xl border border-hairline bg-card p-2.5"
          >
            <ol className="space-y-1 font-mono text-[11px] text-ink">
              {rootInvocation.args.map((arg, idx) => (
                <li key={idx} className="wrap-anywhere">
                  <span className="text-muted">#{idx + 1}:</span> {arg}
                </li>
              ))}
            </ol>
          </ScrollableRegion>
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
        <ReviewRow label="Sub-invocations" value="None (leaf call)" valueClassName="text-success" />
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
