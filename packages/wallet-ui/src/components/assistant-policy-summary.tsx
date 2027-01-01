"use client";

import { friendlyKnownContractLabel } from "@turq/wallet-core/stroops-format";
import { Eye, Lock, ShieldAlert, Sparkles } from "lucide-react";
import { useState } from "react";
import { ALL_SCOPES } from "../lib/agent-policy";
import type { TokenScope } from "../types";
import { InspectableAddress } from "./inspectable-address";

export interface AssistantPolicySummaryProps {
  scopes: readonly TokenScope[];
  expiresAt?: string | null;
  isExpired?: boolean;
  perTxLimit?: string | null;
  dailyLimit?: string | null;
  allowedRecipients?: readonly string[];
  allowedContracts?: readonly string[];
  heading?: string;
  showPrivateKeyNote?: boolean;
  testId?: string;
}

function parseIsoTimestamp(value: string): Date | null {
  if (!value || !/\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

let cachedExpiryDateFormatter: Intl.DateTimeFormat | null = null;

function getExpiryDateFormatter(): Intl.DateTimeFormat {
  if (!cachedExpiryDateFormatter) {
    cachedExpiryDateFormatter = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return cachedExpiryDateFormatter;
}

export function formatExpiryDate(date: Date): string {
  return getExpiryDateFormatter().format(date);
}

let cachedListFormatter: Intl.ListFormat | null = null;

function getListFormatter(): Intl.ListFormat {
  if (!cachedListFormatter) {
    cachedListFormatter = new Intl.ListFormat("en", {
      style: "long",
      type: "conjunction",
    });
  }
  return cachedListFormatter;
}

export function formatList(items: readonly string[]): string {
  return getListFormatter().format(items);
}

export function AssistantPolicySummary({
  scopes,
  expiresAt,
  isExpired,
  perTxLimit,
  dailyLimit,
  allowedRecipients,
  allowedContracts,
  heading,
  showPrivateKeyNote = true,
  testId = "assistant-policy-summary",
}: AssistantPolicySummaryProps) {
  const selectedOptions = ALL_SCOPES.filter((opt) => scopes.includes(opt.scope));
  const readOptions = selectedOptions.filter((opt) => opt.scope.startsWith("read:"));
  const proposeOptions = selectedOptions.filter((opt) => opt.scope.startsWith("propose:"));

  const hasReadBalancesOrActivity = readOptions.some(
    (opt) => opt.scope === "read:balances" || opt.scope === "read:activity",
  );
  const readTitle = hasReadBalancesOrActivity
    ? "See your balances and activity"
    : "Read selected wallet info";
  const readDescription = `Can ${formatList(readOptions.map((opt) => opt.label.toLowerCase()))}.`;

  const proposeDescription = `Can ${formatList(proposeOptions.map((opt) => opt.label.toLowerCase()))}. Every action waits for your approval.`;

  const [renderedAtMs] = useState(() => Date.now());
  const parsedExpiry = expiresAt ? parseIsoTimestamp(expiresAt) : null;
  const expiryPassed =
    isExpired ?? (parsedExpiry !== null && parsedExpiry.getTime() <= renderedAtMs);
  const hasPolicyDetails =
    Boolean(dailyLimit) ||
    Boolean(perTxLimit) ||
    Boolean(expiresAt) ||
    allowedRecipients !== undefined ||
    allowedContracts !== undefined;

  return (
    <div data-testid={testId} className="space-y-2.5">
      {heading && <p className="px-1 text-xs font-medium text-muted">{heading}</p>}

      <div className="divide-y divide-hairline overflow-clip rounded-2xl border border-hairline bg-well">
        {readOptions.length > 0 && (
          <div className="flex items-start gap-2.5 p-3 @sm/wallet:gap-3 @sm/wallet:p-4">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container @sm/wallet:h-8 @sm/wallet:w-8">
              <Eye className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">{readTitle}</p>
              <p className="mt-0.5 text-caption leading-relaxed text-muted">{readDescription}</p>
            </div>
          </div>
        )}

        {selectedOptions.length === 0 ? (
          <div className="flex items-start gap-2.5 p-3 @sm/wallet:gap-3 @sm/wallet:p-4">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-danger-container text-on-danger-container @sm/wallet:h-8 @sm/wallet:w-8">
              <ShieldAlert
                className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4"
                aria-hidden="true"
              />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">No permissions selected</p>
              <p className="mt-0.5 text-caption leading-relaxed text-muted">
                Select at least one permission to grant this assistant access.
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-2.5 p-3 @sm/wallet:gap-3 @sm/wallet:p-4">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container @sm/wallet:h-8 @sm/wallet:w-8">
              <Sparkles className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">
                {proposeOptions.length > 0
                  ? "Propose actions for your approval"
                  : "Read-only assistant session"}
              </p>
              <p className="mt-0.5 text-caption leading-relaxed text-muted">
                {proposeOptions.length > 0
                  ? proposeDescription
                  : "This AI Assistant can inspect state but cannot propose outgoing transactions."}
              </p>
            </div>
          </div>
        )}

        {showPrivateKeyNote && (
          <div className="flex items-start gap-2.5 p-3 @sm/wallet:gap-3 @sm/wallet:p-4">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container @sm/wallet:h-8 @sm/wallet:w-8">
              <Lock className="h-3.5 w-3.5 @sm/wallet:h-4 @sm/wallet:w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">Your Recovery phrase stays private</p>
              <p className="mt-0.5 text-caption leading-relaxed text-muted">
                Your 24-word Recovery phrase and signing keys never leave this browser.
              </p>
            </div>
          </div>
        )}

        {selectedOptions.length > 0 && (
          <div className="p-3 @sm/wallet:p-4">
            <p className="text-caption font-medium text-muted">Granted permissions</p>
            <ul
              role="list"
              data-testid={`${testId}-scopes`}
              className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0"
            >
              {selectedOptions.map((opt) => (
                <li
                  key={opt.scope}
                  className="rounded-full border border-hairline bg-card px-2.5 py-0.5 text-caption font-medium text-ink"
                >
                  {opt.label}
                </li>
              ))}
            </ul>
          </div>
        )}

        {hasPolicyDetails && (
          <dl className="m-0 space-y-2 p-3 text-xs @sm/wallet:p-4">
            {dailyLimit && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Daily limit</dt>
                <dd className="m-0 font-mono font-semibold tabular-nums text-ink">{dailyLimit}</dd>
              </div>
            )}
            {perTxLimit && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Max per request</dt>
                <dd className="m-0 font-mono font-semibold tabular-nums text-ink">{perTxLimit}</dd>
              </div>
            )}
            {expiresAt && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">{expiryPassed ? "Expired" : "Expires"}</dt>
                <dd className="m-0 font-medium text-ink">
                  {parsedExpiry ? (
                    <time dateTime={expiresAt}>{formatExpiryDate(parsedExpiry)}</time>
                  ) : (
                    expiresAt
                  )}
                </dd>
              </div>
            )}
            {allowedRecipients !== undefined && (
              <div className="space-y-1">
                <dt className="text-muted">Allowed recipients</dt>
                <dd className="m-0 text-ink">
                  {allowedRecipients.length === 0 ? (
                    <span className="font-medium">Any recipient</span>
                  ) : (
                    <ul role="list" className="m-0 space-y-1.5 list-none p-0">
                      {allowedRecipients.map((recipient) => (
                        <li
                          key={recipient}
                          className="rounded-xl border border-hairline bg-card px-2.5 py-1.5 text-caption text-ink"
                        >
                          <InspectableAddress
                            value={recipient}
                            label="Allowed recipient address"
                            align="start"
                            className="text-caption text-ink"
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
              </div>
            )}
            {allowedContracts !== undefined && (
              <div className="space-y-1">
                <dt className="text-muted">Allowed apps</dt>
                <dd className="m-0 text-ink">
                  {allowedContracts.length === 0 ? (
                    <span className="font-medium">Any app</span>
                  ) : (
                    <ul role="list" className="m-0 space-y-1.5 list-none p-0">
                      {allowedContracts.map((contractId) => {
                        const contractLabel = friendlyKnownContractLabel(contractId);
                        return (
                          <li
                            key={contractId}
                            className="flex flex-col items-start gap-0.5 rounded-xl border border-hairline bg-card px-2.5 py-1.5 text-caption text-ink"
                          >
                            {contractLabel && (
                              <span className="font-sans font-semibold text-ink">
                                {contractLabel}
                              </span>
                            )}
                            <InspectableAddress
                              value={contractId}
                              label={
                                contractLabel ? `${contractLabel} address` : "Allowed app address"
                              }
                              align="start"
                              className={
                                contractLabel ? "text-2xs text-muted" : "text-caption text-ink"
                              }
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </div>
  );
}
