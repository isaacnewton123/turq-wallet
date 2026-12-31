"use client";

import { useId, type ReactNode, type RefObject } from "react";
import { ALL_SCOPES, EXPIRATION_OPTIONS, type AgentPolicyField } from "../lib/agent-policy";
import { NON_PROSE_INPUT_PROPS } from "../lib/non-prose-input";
import type { TokenScope } from "../types";
import { FieldsetGroup, FormField, type FieldErrors } from "./form-field";
import { SegmentedControl } from "./segmented-control";

export type AgentPolicyDensity = "compact" | "comfortable";
export type AgentPolicySectionOrder = "expiration-first" | "scopes-first";

const DENSITY_STYLES: Record<
  AgentPolicyDensity,
  {
    limitsGridClassName: string;
    labelClassName: string;
    inputClassName: string;
    expirationLegendClassName: string;
    expirationClassName: string;
    expirationItemClassName: string;
    scopesLegendClassName: string;
    scopesContentClassName: string;
    scopeLabelClassName: string;
    scopeCheckboxClassName: string;
  }
> = {
  compact: {
    limitsGridClassName: "grid grid-cols-2 gap-2.5 @sm/wallet:gap-3",
    labelClassName: "block text-caption font-medium text-ink",
    inputClassName:
      "mt-1 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs tabular-nums text-ink",
    expirationLegendClassName: "mb-1.5 block text-caption font-medium text-ink",
    expirationClassName: "inline-flex flex-wrap gap-1 rounded-2xl p-1",
    expirationItemClassName: "px-2.5 py-1 text-caption font-semibold @sm/wallet:px-3",
    scopesLegendClassName: "block text-caption font-medium text-ink",
    scopesContentClassName: "mt-1.5 flex flex-wrap gap-1.5",
    scopeLabelClassName:
      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-card px-2.5 py-1 text-caption text-ink",
    scopeCheckboxClassName: "h-3 w-3",
  },
  comfortable: {
    limitsGridClassName: "grid grid-cols-1 gap-4 @sm/wallet:grid-cols-2 @lg/wallet:grid-cols-4",
    labelClassName: "block text-xs font-medium text-ink",
    inputClassName:
      "mt-1.5 w-full rounded-2xl border bg-card px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink",
    expirationLegendClassName: "mb-2 block text-xs font-medium text-ink",
    expirationClassName: "inline-flex flex-wrap gap-1.5 rounded-2xl p-1.5",
    expirationItemClassName: "px-3 py-1.5 text-xs font-semibold @sm/wallet:px-3.5",
    scopesLegendClassName: "block text-xs font-medium text-ink",
    scopesContentClassName: "mt-2 flex flex-wrap gap-2",
    scopeLabelClassName:
      "inline-flex cursor-pointer items-center gap-2 rounded-full border border-hairline bg-card px-3 py-1.5 text-xs text-ink @sm/wallet:px-3.5",
    scopeCheckboxClassName: "h-3.5 w-3.5",
  },
};

export interface AgentPolicyFieldsProps {
  perTxXlm: string;
  onPerTxXlmChange: (value: string) => void;
  onPerTxXlmBlur?: () => void;
  dailyXlm: string;
  onDailyXlmChange: (value: string) => void;
  onDailyXlmBlur?: () => void;
  ttlSeconds: number;
  onTtlSecondsChange: (seconds: number) => void;
  scopes: readonly TokenScope[];
  onToggleScope: (scope: TokenScope) => void;
  errors: FieldErrors<AgentPolicyField>;
  perTxId: string;
  dailyId: string;
  perTxLabel?: string;
  dailyLabel?: string;
  dailyEnterKeyHint?: "next" | "done";
  expirationLegend?: string;
  scopesLegend?: string;
  scopeIdPrefix?: string;
  density?: AgentPolicyDensity;
  sectionOrder?: AgentPolicySectionOrder;
  leadingLimitsSlot?: ReactNode;
  perTxRef?: RefObject<HTMLInputElement | null>;
  dailyRef?: RefObject<HTMLInputElement | null>;
  firstScopeRef?: RefObject<HTMLInputElement | null>;
  limitsGridClassName?: string;
  labelClassName?: string;
  inputClassName?: string;
  expirationLegendClassName?: string;
  expirationClassName?: string;
  expirationItemClassName?: string;
  scopesLegendClassName?: string;
  scopesContentClassName?: string;
  scopeLabelClassName?: string;
  scopeCheckboxClassName?: string;
}

export function AgentPolicyFields({
  perTxXlm,
  onPerTxXlmChange,
  onPerTxXlmBlur,
  dailyXlm,
  onDailyXlmChange,
  onDailyXlmBlur,
  ttlSeconds,
  onTtlSecondsChange,
  scopes,
  onToggleScope,
  errors,
  perTxId,
  dailyId,
  perTxLabel = "Max per request (XLM)",
  dailyLabel = "Daily limit (XLM)",
  dailyEnterKeyHint = "next",
  expirationLegend = "Expires after",
  scopesLegend = "Permissions",
  scopeIdPrefix,
  density = "comfortable",
  sectionOrder = "scopes-first",
  leadingLimitsSlot,
  perTxRef,
  dailyRef,
  firstScopeRef,
  limitsGridClassName,
  labelClassName,
  inputClassName,
  expirationLegendClassName,
  expirationClassName,
  expirationItemClassName,
  scopesLegendClassName,
  scopesContentClassName,
  scopeLabelClassName,
  scopeCheckboxClassName,
}: AgentPolicyFieldsProps) {
  const expirationGroupName = useId();
  const generatedScopePrefix = useId();
  const effectiveScopePrefix = scopeIdPrefix ?? `${generatedScopePrefix}-scope`;
  const styles = DENSITY_STYLES[density];

  const resolvedLabelClassName = labelClassName ?? styles.labelClassName;
  const resolvedInputClassName = inputClassName ?? styles.inputClassName;

  const expirationSection = (
    <SegmentedControl
      variant="radio"
      name={expirationGroupName}
      legend={expirationLegend}
      legendClassName={expirationLegendClassName ?? styles.expirationLegendClassName}
      className={expirationClassName ?? styles.expirationClassName}
      itemClassName={expirationItemClassName ?? styles.expirationItemClassName}
      items={EXPIRATION_OPTIONS.map((opt) => ({
        value: opt.seconds,
        label: opt.label,
        checked: ttlSeconds === opt.seconds,
        onChange: () => onTtlSecondsChange(opt.seconds),
      }))}
    />
  );

  const scopesSection = (
    <FieldsetGroup
      legend={scopesLegend}
      legendClassName={scopesLegendClassName ?? styles.scopesLegendClassName}
      contentClassName={scopesContentClassName ?? styles.scopesContentClassName}
      error={errors.scopes}
    >
      {ALL_SCOPES.map((item, idx) => {
        const checkboxId = `${effectiveScopePrefix}-${item.scope}`;
        return (
          <label
            key={item.scope}
            htmlFor={checkboxId}
            className={scopeLabelClassName ?? styles.scopeLabelClassName}
          >
            <input
              ref={idx === 0 ? firstScopeRef : undefined}
              id={checkboxId}
              name="scopes"
              value={item.scope}
              type="checkbox"
              checked={scopes.includes(item.scope)}
              onChange={() => onToggleScope(item.scope)}
              className={scopeCheckboxClassName ?? styles.scopeCheckboxClassName}
            />
            {item.label}
          </label>
        );
      })}
    </FieldsetGroup>
  );

  return (
    <>
      <div className={limitsGridClassName ?? styles.limitsGridClassName}>
        {leadingLimitsSlot}

        <FormField
          id={perTxId}
          label={perTxLabel}
          labelClassName={resolvedLabelClassName}
          error={errors.perTx}
        >
          {(fieldProps) => (
            <input
              {...fieldProps}
              {...NON_PROSE_INPUT_PROPS}
              ref={perTxRef}
              name="perTxXlm"
              type="text"
              inputMode="decimal"
              enterKeyHint="next"
              value={perTxXlm}
              onChange={(e) => onPerTxXlmChange(e.target.value)}
              onBlur={onPerTxXlmBlur}
              className={`${resolvedInputClassName} ${
                errors.perTx ? "border-danger" : "border-input-border"
              }`}
            />
          )}
        </FormField>

        <FormField
          id={dailyId}
          label={dailyLabel}
          labelClassName={resolvedLabelClassName}
          error={errors.daily}
        >
          {(fieldProps) => (
            <input
              {...fieldProps}
              {...NON_PROSE_INPUT_PROPS}
              ref={dailyRef}
              name="dailyXlm"
              type="text"
              inputMode="decimal"
              enterKeyHint={dailyEnterKeyHint}
              value={dailyXlm}
              onChange={(e) => onDailyXlmChange(e.target.value)}
              onBlur={onDailyXlmBlur}
              className={`${resolvedInputClassName} ${
                errors.daily ? "border-danger" : "border-input-border"
              }`}
            />
          )}
        </FormField>
      </div>

      {sectionOrder === "expiration-first" ? (
        <>
          {expirationSection}
          {scopesSection}
        </>
      ) : (
        <>
          {scopesSection}
          {expirationSection}
        </>
      )}
    </>
  );
}
