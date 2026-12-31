"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  DecodedSorobanAuthReviewEntry,
  DecodedSorobanInvocation,
  InspectedSorobanAuthPreimage,
  InspectedSorobanTransaction,
  InspectedSorobanTxAuth,
  SorobanAuthRiskWarning,
} from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
  formatFriendlyAmount,
  friendlyAssetMeta,
  isValidRecipientAddress,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import { useLiveAnnouncer } from "../context/live-announcer";
import { CopyButton } from "./copy-button";
import { ReviewErrorBox, ReviewRow, ReviewSummaryWell, ReviewWarningBox } from "./review-card";
import { ScrollableRegion } from "./scrollable-region";

export interface PlainLanguageSorobanSummary {
  actionLabel: string;
  balanceImpactLabel: string | null;
  recipientAddress: string | null;
  tokenSymbol: string | null;
  additionalActionsCount: number;
}

export interface ApprovalBundledActionItem {
  id: string;
  actionLabel: string;
  balanceImpactLabel: string | null;
  recipientAddress: string | null;
  isSelfCall: boolean;
  depth: number;
  authIndex?: number;
  isPrimary?: boolean;
}

const KNOWN_TOKEN_SACS = new Set<string>([NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET]);
const UNSIGNED_INT_REGEX = /^\d+$/;

function parseUnsignedStroopsArg(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!UNSIGNED_INT_REGEX.test(trimmed)) return null;
  return trimmed;
}

function summarizeSingleInvocation(
  invocation: DecodedSorobanInvocation,
  walletCAddress?: string | null,
): Omit<PlainLanguageSorobanSummary, "additionalActionsCount"> {
  if (invocation.kind === "upload_contract_wasm") {
    return {
      actionLabel: "Upload smart contract code",
      balanceImpactLabel: null,
      recipientAddress: null,
      tokenSymbol: null,
    };
  }
  if (invocation.kind === "create_contract" || invocation.kind === "create_contract_v2") {
    return {
      actionLabel: "Deploy a new smart contract",
      balanceImpactLabel: null,
      recipientAddress: null,
      tokenSymbol: null,
    };
  }

  const fnLower = invocation.functionName.toLowerCase();
  const isSelfCall = Boolean(walletCAddress && invocation.contractId === walletCAddress);

  if (isSelfCall) {
    switch (fnLower) {
      case "rotate_signer":
        return {
          actionLabel: "Replace wallet signing key",
          balanceImpactLabel: null,
          recipientAddress: null,
          tokenSymbol: null,
        };
      case "upgrade":
        return {
          actionLabel: "Upgrade wallet contract",
          balanceImpactLabel: null,
          recipientAddress: null,
          tokenSymbol: null,
        };
      case "set_frozen":
        return {
          actionLabel: "Change wallet pause status",
          balanceImpactLabel: null,
          recipientAddress: null,
          tokenSymbol: null,
        };
      case "set_max_per_tx":
        return {
          actionLabel: "Update per-transaction spending limit",
          balanceImpactLabel: null,
          recipientAddress: null,
          tokenSymbol: null,
        };
      default:
        return {
          actionLabel: "Update wallet account settings",
          balanceImpactLabel: null,
          recipientAddress: null,
          tokenSymbol: null,
        };
    }
  }

  if (invocation.contractId && KNOWN_TOKEN_SACS.has(invocation.contractId)) {
    const asset = friendlyAssetMeta(invocation.contractId);
    const args = invocation.args;

    if (fnLower === "transfer" || fnLower === "transfer_from") {
      const arg0 = args[0]?.trim();
      const arg1 = args[1]?.trim();
      const arg2 = parseUnsignedStroopsArg(args[2]);
      if (arg0 && arg1 && arg2 && isValidRecipientAddress(arg0) && isValidRecipientAddress(arg1)) {
        const formatted = formatFriendlyAmount(arg2);
        if (walletCAddress && arg1 === walletCAddress && arg0 !== walletCAddress) {
          return {
            actionLabel: `Receive ${formatted} ${asset.symbol}`,
            balanceImpactLabel: `+${formatted} ${asset.symbol}`,
            recipientAddress: arg1,
            tokenSymbol: asset.symbol,
          };
        }
        return {
          actionLabel: `Send ${formatted} ${asset.symbol}`,
          balanceImpactLabel: `-${formatted} ${asset.symbol}`,
          recipientAddress: arg1,
          tokenSymbol: asset.symbol,
        };
      }

      const fallbackAmount = args.findLast((a) => parseUnsignedStroopsArg(a) !== null);
      if (fallbackAmount) {
        const formatted = formatFriendlyAmount(fallbackAmount);
        return {
          actionLabel: `Send ${formatted} ${asset.symbol}`,
          balanceImpactLabel: `-${formatted} ${asset.symbol}`,
          recipientAddress: null,
          tokenSymbol: asset.symbol,
        };
      }

      return {
        actionLabel: `Transfer ${asset.symbol}`,
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: asset.symbol,
      };
    }

    if (fnLower === "approve") {
      const amountArg = parseUnsignedStroopsArg(args[2]) ?? parseUnsignedStroopsArg(args[0]);
      if (amountArg) {
        const formatted = formatFriendlyAmount(amountArg);
        return {
          actionLabel: `Allow app to spend up to ${formatted} ${asset.symbol}`,
          balanceImpactLabel: `Up to ${formatted} ${asset.symbol}`,
          recipientAddress: null,
          tokenSymbol: asset.symbol,
        };
      }
      return {
        actionLabel: `Approve ${asset.symbol} spending permission`,
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: asset.symbol,
      };
    }

    if (fnLower === "burn" || fnLower === "burn_from") {
      const amountArg = args.findLast((a) => parseUnsignedStroopsArg(a) !== null);
      if (amountArg) {
        const formatted = formatFriendlyAmount(amountArg);
        return {
          actionLabel: `Burn ${formatted} ${asset.symbol}`,
          balanceImpactLabel: `-${formatted} ${asset.symbol}`,
          recipientAddress: null,
          tokenSymbol: asset.symbol,
        };
      }
      return {
        actionLabel: `Burn ${asset.symbol}`,
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: asset.symbol,
      };
    }

    if (fnLower === "mint") {
      const amountArg = args.findLast((a) => parseUnsignedStroopsArg(a) !== null);
      if (amountArg) {
        const formatted = formatFriendlyAmount(amountArg);
        return {
          actionLabel: `Mint ${formatted} ${asset.symbol}`,
          balanceImpactLabel: `+${formatted} ${asset.symbol}`,
          recipientAddress: null,
          tokenSymbol: asset.symbol,
        };
      }
      return {
        actionLabel: `Mint ${asset.symbol}`,
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: asset.symbol,
      };
    }

    return {
      actionLabel: `Run ${asset.symbol} token action`,
      balanceImpactLabel: null,
      recipientAddress: null,
      tokenSymbol: asset.symbol,
    };
  }

  switch (fnLower) {
    case "transfer":
    case "transfer_from":
      return {
        actionLabel: "Transfer tokens",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "approve":
      return {
        actionLabel: "Approve token spending permission",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "swap":
    case "swap_exact_in":
    case "swap_exact_out":
      return {
        actionLabel: "Swap tokens",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "deposit":
    case "supply":
    case "stake":
      return {
        actionLabel: "Deposit funds",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "withdraw":
    case "unstake":
    case "redeem":
      return {
        actionLabel: "Withdraw funds",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "claim":
    case "claim_reward":
    case "claim_rewards":
      return {
        actionLabel: "Claim reward",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "mint":
      return {
        actionLabel: "Mint token",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "burn":
    case "burn_from":
      return {
        actionLabel: "Burn token",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    case "attest":
      return {
        actionLabel: "Create on-chain attestation",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
    default:
      return {
        actionLabel: "Run app contract action",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: null,
      };
  }
}

function findFirstTokenImpactInTree(
  invocation: DecodedSorobanInvocation,
  walletCAddress?: string | null,
): Omit<PlainLanguageSorobanSummary, "additionalActionsCount"> | null {
  const current = summarizeSingleInvocation(invocation, walletCAddress);
  if (current.balanceImpactLabel) {
    return current;
  }
  for (const sub of invocation.subInvocations) {
    const found = findFirstTokenImpactInTree(sub, walletCAddress);
    if (found) return found;
  }
  return null;
}

export function summarizeSorobanAuthPreimage(
  inspected: InspectedSorobanAuthPreimage,
  walletCAddress?: string | null,
): PlainLanguageSorobanSummary {
  const base = summarizeSingleInvocation(inspected.rootInvocation, walletCAddress);
  const subImpact =
    base.balanceImpactLabel === null
      ? inspected.rootInvocation.subInvocations
          .map((sub) => findFirstTokenImpactInTree(sub, walletCAddress))
          .find((item) => item !== null)
      : null;

  return {
    actionLabel: base.actionLabel,
    balanceImpactLabel: base.balanceImpactLabel ?? subImpact?.balanceImpactLabel ?? null,
    recipientAddress: base.recipientAddress ?? subImpact?.recipientAddress ?? null,
    tokenSymbol: base.tokenSymbol ?? subImpact?.tokenSymbol ?? null,
    additionalActionsCount: Math.max(0, inspected.totalInvocationCount - 1),
  };
}

export function summarizeSorobanTransaction(
  inspected: InspectedSorobanTransaction,
  walletCAddress?: string | null,
): PlainLanguageSorobanSummary {
  const base = summarizeSingleInvocation(inspected.outerInvocation, walletCAddress);
  let balanceImpactLabel = base.balanceImpactLabel;
  let recipientAddress = base.recipientAddress;
  let tokenSymbol = base.tokenSymbol;

  if (!balanceImpactLabel) {
    const walletEntries = inspected.authEntries.filter((e) => e.matchesWallet);
    const entriesToScan = walletEntries.length > 0 ? walletEntries : inspected.authEntries;
    for (const entry of entriesToScan) {
      const found = findFirstTokenImpactInTree(entry.rootInvocation, walletCAddress);
      if (found?.balanceImpactLabel) {
        balanceImpactLabel = found.balanceImpactLabel;
        recipientAddress = recipientAddress ?? found.recipientAddress;
        tokenSymbol = tokenSymbol ?? found.tokenSymbol;
        break;
      }
    }
  }

  return {
    actionLabel: base.actionLabel,
    balanceImpactLabel,
    recipientAddress,
    tokenSymbol,
    additionalActionsCount: Math.max(0, inspected.totalInvocationCount - 1),
  };
}

export function summarizeSorobanTxAuth(
  inspected: InspectedSorobanTxAuth,
  walletCAddress?: string | null,
): PlainLanguageSorobanSummary {
  const primaryEntry =
    inspected.entries.find((entry) => entry.matchesWallet) ?? inspected.entries[0] ?? null;

  if (!primaryEntry) {
    return {
      actionLabel: "Run app contract action",
      balanceImpactLabel: null,
      recipientAddress: null,
      tokenSymbol: null,
      additionalActionsCount: 0,
    };
  }

  const base = summarizeSingleInvocation(primaryEntry.rootInvocation, walletCAddress);
  const subImpact =
    base.balanceImpactLabel === null
      ? primaryEntry.rootInvocation.subInvocations
          .map((sub) => findFirstTokenImpactInTree(sub, walletCAddress))
          .find((item) => item !== null)
      : null;

  const totalInvocations = inspected.entries.reduce(
    (sum, entry) => sum + entry.totalInvocationCount,
    0,
  );

  return {
    actionLabel: base.actionLabel,
    balanceImpactLabel: base.balanceImpactLabel ?? subImpact?.balanceImpactLabel ?? null,
    recipientAddress: base.recipientAddress ?? subImpact?.recipientAddress ?? null,
    tokenSymbol: base.tokenSymbol ?? subImpact?.tokenSymbol ?? null,
    additionalActionsCount: Math.max(0, totalInvocations - 1),
  };
}

export function summarizeContractAction(params: {
  contractId?: string | null;
  method: string;
  args?: string[];
  walletCAddress?: string | null;
}): PlainLanguageSorobanSummary {
  const base = summarizeSingleInvocation(
    {
      kind: "contract_fn",
      contractId: params.contractId ?? null,
      functionName: params.method,
      args: params.args ?? [],
      argsTruncated: false,
      subInvocations: [],
      subInvocationsTruncated: false,
    },
    params.walletCAddress,
  );
  return {
    ...base,
    additionalActionsCount: 0,
  };
}

function collectBundledInvocationItems(
  invocation: DecodedSorobanInvocation,
  options: {
    walletCAddress?: string | null;
    depth: number;
    idPrefix: string;
    authIndex?: number;
    isPrimary?: boolean;
  },
  out: ApprovalBundledActionItem[],
): void {
  const summary = summarizeSingleInvocation(invocation, options.walletCAddress);
  const isSelfCall = Boolean(
    options.walletCAddress && invocation.contractId === options.walletCAddress,
  );
  out.push({
    id: options.idPrefix,
    actionLabel: summary.actionLabel,
    balanceImpactLabel: summary.balanceImpactLabel,
    recipientAddress: summary.recipientAddress,
    isSelfCall,
    depth: options.depth,
    authIndex: options.authIndex,
    isPrimary: options.isPrimary,
  });
  invocation.subInvocations.forEach((sub, idx) => {
    collectBundledInvocationItems(
      sub,
      {
        walletCAddress: options.walletCAddress,
        depth: options.depth + 1,
        idPrefix: `${options.idPrefix}-sub-${idx}`,
        authIndex: options.authIndex,
      },
      out,
    );
  });
}

export function extractBundledActionsFromAuthPreimage(
  inspected: InspectedSorobanAuthPreimage,
  walletCAddress?: string | null,
): ApprovalBundledActionItem[] {
  const items: ApprovalBundledActionItem[] = [];
  collectBundledInvocationItems(
    inspected.rootInvocation,
    {
      walletCAddress,
      depth: 0,
      idPrefix: "auth-root",
      isPrimary: true,
    },
    items,
  );
  return items;
}

export function extractBundledActionsFromTransaction(
  inspected: InspectedSorobanTransaction,
  walletCAddress?: string | null,
): ApprovalBundledActionItem[] {
  const items: ApprovalBundledActionItem[] = [];
  collectBundledInvocationItems(
    inspected.outerInvocation,
    {
      walletCAddress,
      depth: 0,
      idPrefix: "tx-outer",
      isPrimary: true,
    },
    items,
  );
  inspected.authEntries.forEach((entry, idx) => {
    collectBundledInvocationItems(
      entry.rootInvocation,
      {
        walletCAddress,
        depth: 1,
        idPrefix: `tx-auth-${idx}`,
        authIndex: idx + 1,
      },
      items,
    );
  });
  return items;
}

export function extractBundledActionsFromTxAuth(
  inspected: InspectedSorobanTxAuth,
  walletCAddress?: string | null,
): ApprovalBundledActionItem[] {
  const items: ApprovalBundledActionItem[] = [];
  inspected.entries.forEach((entry, idx) => {
    collectBundledInvocationItems(
      entry.rootInvocation,
      {
        walletCAddress,
        depth: 0,
        idPrefix: `txauth-${entry.index}`,
        authIndex: inspected.entries.length > 1 ? idx + 1 : undefined,
        isPrimary: idx === 0,
      },
      items,
    );
  });
  return items;
}

export function RiskBannerList({
  warnings,
  containerTestId,
  itemTestIdPrefix,
  compact = false,
}: {
  warnings: SorobanAuthRiskWarning[];
  containerTestId: string;
  itemTestIdPrefix: string;
  compact?: boolean;
}) {
  const { announceLive } = useLiveAnnouncer();
  const lastAnnouncedDangerKeyRef = useRef<string | null>(null);
  const dangerWarnings = warnings.filter((warning) => warning.severity === "danger");
  const dangerKey =
    dangerWarnings.length > 0
      ? dangerWarnings
          .map((warning) => `${warning.code}:${warning.title}:${warning.description}`)
          .join("|")
      : null;
  const dangerAnnouncement =
    dangerWarnings.length > 0
      ? dangerWarnings.map((warning) => `${warning.title}. ${warning.description}`).join(" ")
      : "";

  useEffect(() => {
    if (!dangerKey || !dangerAnnouncement) {
      lastAnnouncedDangerKeyRef.current = null;
      return;
    }
    if (lastAnnouncedDangerKeyRef.current === dangerKey) return;
    lastAnnouncedDangerKeyRef.current = dangerKey;
    announceLive("assertive", dangerAnnouncement);
  }, [announceLive, dangerAnnouncement, dangerKey]);

  if (warnings.length === 0) {
    return null;
  }

  return (
    <div
      className={compact ? "space-y-1.5" : "space-y-2 @sm/wallet:space-y-2.5"}
      data-testid={containerTestId}
    >
      {warnings.map((warning) =>
        warning.severity === "danger" ? (
          <ReviewErrorBox
            key={`${warning.code}-${warning.title}`}
            title={warning.title}
            compact={compact}
            live={false}
            testId={`${itemTestIdPrefix}-${warning.code.toLowerCase()}`}
          >
            {warning.description}
          </ReviewErrorBox>
        ) : (
          <ReviewWarningBox
            key={`${warning.code}-${warning.title}`}
            title={warning.title}
            compact={compact}
            testId={`${itemTestIdPrefix}-${warning.code.toLowerCase()}`}
          >
            {warning.description}
          </ReviewWarningBox>
        ),
      )}
    </div>
  );
}

export function formatNetworkStatus(networkName: string, networkMatchesExpected: boolean): string {
  return networkMatchesExpected ? `${networkName} (Verified)` : `${networkName} (Mismatch)`;
}

function NetworkStatusRow({
  networkName,
  networkMatchesExpected,
  compact = false,
  testId,
}: {
  networkName: string;
  networkMatchesExpected: boolean;
  compact?: boolean;
  testId: string;
}) {
  return (
    <ReviewRow
      label="Network"
      value={formatNetworkStatus(networkName, networkMatchesExpected)}
      valueClassName={networkMatchesExpected ? "text-ink" : "text-danger"}
      compact={compact}
      testId={testId}
    />
  );
}

export interface InspectableAddressProps {
  value: string;
  label: string;
  head?: number;
  tail?: number;
  suffix?: string;
  className?: string;
  align?: "start" | "end";
}

export function InspectableAddress({
  value,
  label,
  head = 6,
  tail = 5,
  suffix,
  className = "",
  align = "end",
}: InspectableAddressProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const truncated = truncateStrKey(value, head, tail);
  const normalizedLabel = label.toLowerCase();

  return (
    <span
      className={`inline-flex max-w-full flex-col ${
        align === "end" ? "items-end" : "items-start"
      } gap-1`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        translate="no"
        className={`-mx-1 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 touch-target-24 font-mono underline decoration-hairline decoration-dotted underline-offset-2 transition-colors duration-150 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${className}`}
      >
        <span>
          {truncated}
          {suffix ?? ""}
        </span>
        {expanded ? (
          <ChevronUp className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <span
          id={panelId}
          className={`flex w-full max-w-full flex-col gap-1.5 rounded-lg border border-hairline bg-card/80 px-2 py-1.5 ${
            align === "end" ? "items-end text-right" : "items-start text-left"
          }`}
        >
          <span
            className="select-text break-all font-mono text-2xs font-normal text-ink"
            translate="no"
          >
            {value}
          </span>
          <CopyButton
            text={value}
            label="Copy"
            copiedLabel="Copied"
            errorLabel="Copy failed"
            srOnlyLabel={` ${normalizedLabel}`}
            iconClassName="h-3 w-3 shrink-0"
            idleIconClassName="text-muted"
            copiedIconClassName="text-success"
            errorIconClassName="text-danger"
            errorClassName="border-danger/60 text-danger"
            className="inline-flex items-center gap-1 rounded-md border border-hairline bg-well px-2 py-0.5 touch-target-24 font-sans text-2xs font-medium text-ink transition-colors duration-150 hover:border-primary/40 hover:bg-container-high"
            liveStatus={{
              copiedMessage: `${label} copied.`,
              errorMessage: `Could not copy ${normalizedLabel}. Select and copy it manually.`,
            }}
          />
        </span>
      )}
    </span>
  );
}

function InvocationTargetRows({
  invocation,
  walletCAddress,
  functionLabel,
  contractTestId,
  functionTestId,
  showCreateContractDetails = false,
  compact = false,
}: {
  invocation: DecodedSorobanInvocation;
  walletCAddress?: string | null;
  functionLabel: "Function" | "Method";
  contractTestId?: string;
  functionTestId?: string;
  showCreateContractDetails?: boolean;
  compact?: boolean;
}) {
  const isSelfCall = Boolean(walletCAddress && invocation.contractId === walletCAddress);

  return (
    <>
      {invocation.contractId ? (
        <ReviewRow
          label="Contract"
          value={
            <InspectableAddress
              value={invocation.contractId}
              label="Contract address"
              suffix={isSelfCall ? " (Your Smart Account)" : undefined}
              className={isSelfCall ? "text-danger" : "text-ink"}
            />
          }
          valueClassName={isSelfCall ? "text-danger" : "text-ink"}
          mono
          compact={compact}
          testId={contractTestId}
        />
      ) : (
        <ReviewRow
          label="Action"
          value={
            invocation.kind === "upload_contract_wasm"
              ? "Upload Contract WASM"
              : "Create Contract (Host Function)"
          }
          compact={compact}
          testId={contractTestId}
        />
      )}

      <ReviewRow
        label={functionLabel}
        value={invocation.functionName}
        valueClassName={isSelfCall ? "text-danger" : "text-ink"}
        mono
        compact={compact}
        testId={functionTestId}
      />

      {showCreateContractDetails && invocation.createContractDetails?.deployerAddress && (
        <ReviewRow
          label="Deployer"
          value={
            <InspectableAddress
              value={invocation.createContractDetails.deployerAddress}
              label="Deployer address"
              className="text-ink"
            />
          }
          mono
          compact={compact}
        />
      )}

      {showCreateContractDetails && invocation.createContractDetails?.wasmHashHex && (
        <ReviewRow
          label="WASM Hash"
          value={
            <InspectableAddress
              value={invocation.createContractDetails.wasmHashHex}
              label="WASM hash"
              head={8}
              tail={8}
              className="text-ink"
            />
          }
          mono
          compact={compact}
        />
      )}
    </>
  );
}

function InvocationArgumentsRow({
  args,
  argsTruncated,
  regionLabel,
  testId,
  containerClassName,
  regionClassName,
  compact = false,
}: {
  args: string[];
  argsTruncated: boolean;
  regionLabel: string;
  testId?: string;
  containerClassName?: string;
  regionClassName?: string;
  compact?: boolean;
}) {
  if (args.length === 0) {
    return (
      <ReviewRow label="Arguments" value="None" valueClassName="text-muted" compact={compact} />
    );
  }

  return (
    <div
      className={
        containerClassName ?? (compact ? "min-w-0 py-1.5" : "min-w-0 py-2.5 @sm/wallet:py-3")
      }
      data-testid={testId}
    >
      <dt className="flex items-center justify-between gap-2">
        <span className="text-muted">Arguments ({args.length})</span>
        {argsTruncated && <span className="text-2xs font-medium text-caution">Truncated</span>}
      </dt>
      <dd className="m-0">
        <ScrollableRegion
          label={regionLabel}
          className={
            regionClassName ??
            (compact
              ? "mt-1 max-h-24 overflow-auto rounded-xl border border-hairline bg-card p-1.5"
              : "mt-1.5 max-h-32 overflow-auto rounded-xl border border-hairline bg-card p-2 @sm/wallet:max-h-36 @sm/wallet:p-2.5")
          }
        >
          <ol className="space-y-1 font-mono text-caption text-ink">
            {args.map((arg, idx) => (
              <li key={idx} className="wrap-anywhere">
                <span className="text-muted">#{idx + 1}:</span> {arg}
              </li>
            ))}
          </ol>
        </ScrollableRegion>
      </dd>
    </div>
  );
}

function TruncatedValuesNotice({
  visible,
  testId,
  message = "Some large values were shortened for display. Review the raw XDR below if needed.",
}: {
  visible: boolean;
  testId?: string;
  message?: string;
}) {
  if (!visible) {
    return null;
  }

  return (
    <p className="py-2 text-caption text-caution @sm/wallet:py-2.5" data-testid={testId}>
      {message}
    </p>
  );
}

export function SorobanAuthRiskBanners({
  inspected,
  compact = false,
}: {
  inspected: Pick<InspectedSorobanAuthPreimage, "risks">;
  compact?: boolean;
}) {
  return (
    <RiskBannerList
      warnings={inspected.risks.warnings}
      containerTestId="soroban-auth-risk-banners"
      itemTestIdPrefix="soroban-auth-risk"
      compact={compact}
    />
  );
}

export function SorobanTxAuthRiskBanners({
  inspected,
  compact = false,
}: {
  inspected: Pick<InspectedSorobanTxAuth, "risks">;
  compact?: boolean;
}) {
  return (
    <RiskBannerList
      warnings={inspected.risks.warnings}
      containerTestId="approval-auth-risk-banners"
      itemTestIdPrefix="approval-auth-risk"
      compact={compact}
    />
  );
}

function SubInvocationTree({
  invocations,
  walletCAddress,
  depth = 0,
  truncationNote = "Additional nested sub-invocations truncated — see View Details.",
}: {
  invocations: DecodedSorobanInvocation[];
  walletCAddress?: string | null;
  depth?: number;
  truncationNote?: string;
}) {
  return (
    <ul
      className={
        depth > 0
          ? "mt-1.5 space-y-1.5 border-l border-hairline pl-2.5 @sm/wallet:mt-2 @sm/wallet:space-y-2 @sm/wallet:pl-3"
          : "space-y-1.5 @sm/wallet:space-y-2"
      }
    >
      {invocations.map((inv, idx) => {
        const isSelfCall = Boolean(walletCAddress && inv.contractId === walletCAddress);
        return (
          <li
            key={`${depth}-${idx}-${inv.functionName}-${inv.contractId ?? inv.kind}`}
            className="rounded-xl border border-hairline bg-card p-2 text-caption @sm/wallet:p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                className={`font-mono font-semibold ${isSelfCall ? "text-danger" : "text-ink"}`}
                translate="no"
              >
                {inv.functionName}
              </span>
              {inv.contractId ? (
                <InspectableAddress
                  value={inv.contractId}
                  label="Contract address"
                  suffix={isSelfCall ? " (Your Smart Account)" : undefined}
                  className={`text-2xs ${isSelfCall ? "font-semibold text-danger" : "text-muted"}`}
                />
              ) : (
                <span className="font-mono text-2xs text-muted">{inv.kind}</span>
              )}
            </div>
            {inv.args.length > 0 && (
              <ol className="mt-1 space-y-0.5 font-mono text-2xs text-muted @sm/wallet:mt-1.5">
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
                truncationNote={truncationNote}
              />
            )}
            {inv.subInvocationsTruncated && (
              <p className="mt-1 text-2xs text-caution">{truncationNote}</p>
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
  compact = false,
}: {
  inspected: InspectedSorobanAuthPreimage;
  walletCAddress?: string | null;
  compact?: boolean;
}) {
  const { rootInvocation } = inspected;

  return (
    <>
      <NetworkStatusRow
        networkName={inspected.networkName}
        networkMatchesExpected={inspected.networkMatchesExpected}
        compact={compact}
        testId="soroban-auth-network"
      />

      <InvocationTargetRows
        invocation={rootInvocation}
        walletCAddress={walletCAddress}
        functionLabel="Function"
        contractTestId="soroban-auth-contract"
        functionTestId="soroban-auth-function"
        showCreateContractDetails
        compact={compact}
      />

      <InvocationArgumentsRow
        args={rootInvocation.args}
        argsTruncated={rootInvocation.argsTruncated}
        regionLabel="Contract arguments"
        compact={compact}
        testId="soroban-auth-args"
      />

      {rootInvocation.subInvocations.length > 0 && (
        <div
          className={compact ? "min-w-0 py-1.5" : "min-w-0 py-2.5 @sm/wallet:py-3"}
          data-testid="soroban-auth-sub-invocations"
        >
          <dt className="mb-1.5 text-muted">
            Sub-invocations ({rootInvocation.subInvocations.length})
          </dt>
          <dd className="m-0">
            <SubInvocationTree
              invocations={rootInvocation.subInvocations}
              walletCAddress={walletCAddress}
            />
            {rootInvocation.subInvocationsTruncated && (
              <p className="mt-1.5 text-2xs text-caution">
                Additional nested actions were shortened for display. Review the raw XDR below if
                needed.
              </p>
            )}
          </dd>
        </div>
      )}

      <ReviewRow
        label="Expires Ledger"
        value={inspected.signatureExpirationLedger.toLocaleString("en-US")}
        mono
        compact={compact}
        testId="soroban-auth-expiration"
      />

      <ReviewRow
        label="Nonce"
        value={inspected.nonce}
        mono
        breakAll
        compact={compact}
        testId="soroban-auth-nonce"
      />
    </>
  );
}

export function SorobanTransactionReviewRows({
  inspected,
  walletCAddress,
  compact = false,
}: {
  inspected: InspectedSorobanTransaction;
  walletCAddress?: string | null;
  compact?: boolean;
}) {
  const { outerInvocation, authEntries } = inspected;

  return (
    <>
      <NetworkStatusRow
        networkName={inspected.networkName}
        networkMatchesExpected={inspected.networkMatchesExpected}
        compact={compact}
        testId="soroban-tx-network"
      />

      <InvocationTargetRows
        invocation={outerInvocation}
        walletCAddress={walletCAddress}
        functionLabel="Function"
        contractTestId="soroban-tx-contract"
        functionTestId="soroban-tx-function"
        showCreateContractDetails
        compact={compact}
      />

      <InvocationArgumentsRow
        args={outerInvocation.args}
        argsTruncated={outerInvocation.argsTruncated}
        regionLabel="Transaction arguments"
        compact={compact}
        testId="soroban-tx-args"
      />

      {authEntries.length > 0 ? (
        <div
          className={compact ? "min-w-0 py-1.5" : "min-w-0 py-2.5 @sm/wallet:py-3"}
          data-testid="soroban-tx-auth-entries"
        >
          <dt className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-muted">Authorizations ({inspected.totalAuthEntryCount})</span>
            {inspected.matchingWalletAuthEntryCount > 0 && (
              <span className="text-2xs font-semibold text-primary">
                {inspected.matchingWalletAuthEntryCount} for your Smart Account
              </span>
            )}
          </dt>
          <dd className="m-0">
            <div className={compact ? "space-y-1.5" : "space-y-2 @sm/wallet:space-y-2.5"}>
              {authEntries.map((entry, idx) => (
                <div
                  key={`${idx}-${entry.credentialAddress ?? entry.credentialsType}`}
                  className={
                    compact
                      ? "space-y-1 rounded-xl border border-hairline bg-well/60 p-1.5"
                      : "space-y-1.5 rounded-xl border border-hairline bg-well/60 p-2 @sm/wallet:p-2.5"
                  }
                  data-testid={`soroban-tx-auth-entry-${idx}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-2xs">
                    <span className="font-semibold text-muted">
                      Auth #{idx + 1}
                      {entry.matchesWallet ? " · Your Smart Account" : ""}
                    </span>
                    {entry.credentialAddress ? (
                      <InspectableAddress
                        value={entry.credentialAddress}
                        label="Credential address"
                        className={`text-2xs ${entry.matchesWallet ? "text-primary" : "text-muted"}`}
                      />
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
              <p className="mt-1.5 text-2xs text-caution">
                Additional authorization entries were shortened for display. Review the raw XDR
                below if needed.
              </p>
            )}
          </dd>
        </div>
      ) : (
        <ReviewRow
          label="Authorizations"
          value="None"
          valueClassName="text-muted"
          compact={compact}
        />
      )}
    </>
  );
}

export function UnverifiedAppSummaryNote({
  summary,
  compact = false,
}: {
  summary: string;
  compact?: boolean;
}) {
  const trimmed = summary.trim();
  if (!trimmed) return null;

  return (
    <div
      className={compact ? "min-w-0 py-1.5" : "min-w-0 py-2.5 @sm/wallet:py-3"}
      data-testid="unverified-app-summary"
    >
      <span className="text-2xs font-semibold uppercase tracking-wide text-muted">
        App-provided note (unverified)
      </span>
      <p
        className={
          compact
            ? "mt-1 rounded-xl border border-dashed border-hairline bg-card/60 p-1.5 text-xs text-muted wrap-anywhere"
            : "mt-1 rounded-xl border border-dashed border-hairline bg-card/60 p-2 text-xs text-muted wrap-anywhere @sm/wallet:mt-1.5 @sm/wallet:p-2.5"
        }
      >
        {trimmed}
      </p>
    </div>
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
  const plainSignerLabel =
    entry.credentialType === "sorobanCredentialsSourceAccount"
      ? "Source Account"
      : "Unknown signer";
  const authSuffix = `${entry.matchesWallet ? " (Your Smart Account)" : ""}${entry.usesDelegates ? " (Delegated)" : ""}`;

  return (
    <ReviewSummaryWell
      className="space-y-0"
      footer={
        <TruncatedValuesNotice
          visible={entry.hasTruncatedValues}
          message="Some deep or large values were truncated for safe display."
        />
      }
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-caption @sm/wallet:py-3"
        data-testid={`approval-auth-entry-${entry.index}`}
      >
        <dt className="font-semibold text-ink">
          Authorization {totalEntries > 1 ? `#${entry.index + 1}` : "entry"}
        </dt>
        <dd
          className={`m-0 font-mono text-2xs ${entry.matchesWallet ? "font-semibold text-primary" : "text-muted"}`}
          translate={entry.authorizingAddress ? undefined : "no"}
        >
          {entry.authorizingAddress ? (
            <InspectableAddress
              value={entry.authorizingAddress}
              label="Authorizing address"
              suffix={authSuffix || undefined}
              className={`text-2xs ${entry.matchesWallet ? "font-semibold text-primary" : "text-muted"}`}
            />
          ) : (
            <>
              {plainSignerLabel}
              {entry.usesDelegates ? " (Delegated)" : ""}
            </>
          )}
        </dd>
      </div>

      <InvocationTargetRows
        invocation={rootInvocation}
        walletCAddress={walletCAddress}
        functionLabel="Method"
      />

      <InvocationArgumentsRow
        args={rootInvocation.args}
        argsTruncated={rootInvocation.argsTruncated}
        regionLabel={
          totalEntries > 1
            ? `Authorization #${entry.index + 1} arguments`
            : "Authorization arguments"
        }
        regionClassName="mt-1.5 max-h-32 overflow-auto rounded-xl border border-hairline bg-card p-2.5"
      />

      {rootInvocation.subInvocations.length > 0 ? (
        <div
          className="min-w-0 py-2.5 @sm/wallet:py-3"
          data-testid={`approval-auth-sub-invocations-${entry.index}`}
        >
          <dt className="mb-1.5 font-medium text-caution">
            Nested sub-invocations ({rootInvocation.subInvocations.length})
          </dt>
          <dd className="m-0">
            <SubInvocationTree
              invocations={rootInvocation.subInvocations}
              walletCAddress={walletCAddress}
              truncationNote="Additional nested sub-invocations truncated."
            />
            {rootInvocation.subInvocationsTruncated && (
              <p className="mt-1.5 text-2xs text-caution">
                Additional nested sub-invocations were truncated.
              </p>
            )}
          </dd>
        </div>
      ) : (
        <ReviewRow label="Sub-invocations" value="None (leaf call)" valueClassName="text-success" />
      )}
    </ReviewSummaryWell>
  );
}

export function SorobanTxAuthReview({
  inspected,
  walletCAddress,
  showRiskBanners = true,
}: {
  inspected: InspectedSorobanTxAuth;
  walletCAddress?: string | null;
  showRiskBanners?: boolean;
}) {
  return (
    <div className="space-y-3" data-testid="approval-decoded-auth-section">
      {showRiskBanners && <SorobanTxAuthRiskBanners inspected={inspected} />}

      {inspected.entries.length > 0 && (
        <div className="space-y-2.5" data-testid="approval-auth-tree">
          <div className="flex items-center justify-between px-1 text-caption">
            <span className="font-semibold text-ink">
              Decoded authorizations ({inspected.entries.length})
            </span>
            <span className="text-muted">
              {formatNetworkStatus(inspected.networkName, inspected.networkMatchesExpected)}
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
