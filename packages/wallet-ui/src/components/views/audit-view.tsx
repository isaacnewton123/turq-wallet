"use client";

import {
  AlertTriangle,
  ArrowRightLeft,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useCopyToClipboard } from "../../lib/use-copy-to-clipboard";
import {
  parseStroopsSafe,
  useMigrationTransferState,
} from "../../lib/use-migration-transfer-state";
import type { AssetAuditEntry, ClassicAuditReport, ExposureTier } from "../../types";
import { CompactTextButton } from "../compact-target";
import { CopyButton } from "../copy-button";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors } from "../form-field";
import { MigrationDestinationCard } from "../migration-destination-card";
import { ScrollableRegion } from "../scrollable-region";
import { StatusMessage } from "../status-message";
import { TechDetails } from "../tech-details";

const EAGER_ASSET_ROW_COUNT = 8;

function tierSummary(tier: ExposureTier): { title: string; style: string } {
  switch (tier) {
    case "EXPOSED_ACTIVE_ED25519":
      return {
        title: "Recommend upgrading: signing key is visible on Stellar",
        style: "border-danger/30 bg-danger-container text-on-danger-container",
      };
    case "EXPOSED_MULTISIG_ED25519":
      return {
        title: "Recommend upgrading: multisig keys are visible on Stellar",
        style: "border-danger/30 bg-danger-container text-on-danger-container",
      };
    case "DORMANT_STRKEY_PUBLIC":
      return {
        title: "Low immediate risk: account has never signed outbound transactions",
        style: "border-caution/30 bg-container text-caution",
      };
    case "LOCKED_ISSUER_OR_CONTRACT_MANAGED":
      return {
        title: "Locked: classic signing key is disabled",
        style: "border-primary/25 bg-secondary-container text-on-secondary-container",
      };
    case "UNFUNDED":
      return {
        title: "Not yet activated on Stellar",
        style: "border-hairline bg-well text-muted",
      };
  }
}

const FALLBACK_BLOCKING_REASON_MESSAGES: Record<string, string> = {
  TRUSTLINE_FROZEN: "This token balance is currently frozen by its issuer and cannot be moved.",
  CLAWBACK_ENABLED: "The issuer can reclaim this token, so review issuer rules before moving it.",
  AUTH_REQUIRED: "The issuer must approve your Turq wallet before you can move this token.",
  LIABILITIES_LOCKED:
    "Part of this balance is locked in open offers and cannot be moved until those offers are cancelled.",
  SAC_NOT_DEPLOYED: "This token is not yet set up for smart-wallet transfers on this network.",
};

function resolveBlockingReasonMessages(asset: AssetAuditEntry): string[] {
  if (asset.blocking_reason_details && asset.blocking_reason_details.length > 0) {
    return asset.blocking_reason_details.map((detail) => detail.message);
  }
  return asset.blocking_reasons.map(
    (code) =>
      FALLBACK_BLOCKING_REASON_MESSAGES[code] ??
      "This token has a transfer restriction set by its issuer.",
  );
}

function resolvePlainRecommendation(
  report: ClassicAuditReport,
  formatAmount: (stroops: string) => string,
): string {
  const serverPlain = report.recommended_action_plain?.trim();
  if (serverPlain) return serverPlain;

  const hasRegulatedBlockers = report.assets.some((asset) =>
    asset.blocking_reasons.some(
      (code) =>
        code === "TRUSTLINE_FROZEN" || code === "AUTH_REQUIRED" || code === "CLAWBACK_ENABLED",
    ),
  );
  const hasXlm = parseStroopsSafe(report.xlm_migratable_stroops) > 0n;
  const formattedXlm = formatAmount(report.xlm_migratable_stroops);

  switch (report.exposure_tier) {
    case "EXPOSED_ACTIVE_ED25519":
      if (hasRegulatedBlockers) {
        return hasXlm
          ? `This account's signing key is already visible on Stellar. Move ${formattedXlm} XLM to your Turq wallet soon, and review the issuer restrictions below before moving restricted tokens.`
          : "This account's signing key is already visible on Stellar. Review the issuer restrictions below before moving any remaining tokens to your Turq wallet.";
      }
      return hasXlm
        ? `This account's signing key is already visible from past Stellar transactions. Move ${formattedXlm} XLM and any eligible tokens to your Turq wallet for stronger protection.`
        : "This account's signing key is already visible from past Stellar transactions. Move any eligible tokens to your Turq wallet for stronger protection.";
    case "EXPOSED_MULTISIG_ED25519":
      return hasXlm
        ? `This shared account uses classic signing keys that are visible on Stellar. Coordinate with the other signers to move ${formattedXlm} XLM to your Turq wallet.`
        : "This shared account uses classic signing keys that are visible on Stellar. Coordinate with the other signers to move any eligible balances to your Turq wallet.";
    case "DORMANT_STRKEY_PUBLIC":
      return hasXlm
        ? `This account has no recent outgoing transactions, so immediate risk is lower. You can move ${formattedXlm} XLM to your Turq wallet when ready.`
        : "This account has no recent outgoing transactions, so immediate risk is lower. No XLM above the minimum reserve is available to move right now.";
    case "LOCKED_ISSUER_OR_CONTRACT_MANAGED":
      return "Classic signing is disabled on this account, so no funds can be moved with a classic key.";
    case "UNFUNDED":
      return "This classic account has not been activated on Stellar yet. Fund your Turq wallet directly instead of activating an older account.";
  }
}

export function AuditView() {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const { identity, relayerGAddress } = useWalletAuth();
  const { refreshWalletState, announceNotice } = useWalletActions();

  const initialQueryG = navigation.searchParams.get("g") ?? "";
  const [gAddressInput, setGAddressInput] = useState(initialQueryG);
  const tokenGroupName = useId();
  const exportCopy = useCopyToClipboard<"cli" | "xdr">({
    onSuccess: (which) => {
      announceNotice(
        "success",
        which === "xdr" ? "Transaction payload copied." : "CLI command copied.",
        { durationMs: 2400 },
      );
    },
    onError: (_error, which) => {
      announceNotice(
        "error",
        which === "xdr"
          ? "Could not copy transaction payload. Select and copy it manually."
          : "Could not copy CLI command. Select and copy it manually.",
      );
    },
  });
  const migrationCopy = useCopyToClipboard({
    onSuccess: () => {
      announceNotice("success", "Unsigned transfer copied. Paste it in Stellar Lab to sign.");
    },
    onError: () => {
      announceNotice(
        "error",
        "Could not copy the unsigned transfer. Open Advanced export below to copy it manually.",
      );
    },
  });
  const { errors, setError, clearError } = useFormErrors<"gAddress">();
  const gAddressRef = useRef<HTMLInputElement>(null);
  const migrationAmountRef = useRef<HTMLInputElement>(null);
  const copyTransferRef = useRef<HTMLButtonElement>(null);

  const {
    auditLoading,
    report,
    selectedAssetSac,
    selectedAssetCode,
    selectedMaxStroopsBigInt,
    migrationUnitsInput,
    migrationAmountBlurred,
    migrationAmountError,
    migrationWizardState,
    transferState,
    migrationPlan,
    xdrError,
    isRefreshing,
    runAudit: executeAudit,
    selectAsset,
    setMigrationUnitsInput,
    setMigrationAmountBlurred,
    setMaxAmount,
    retryXdr,
    refreshBalances,
  } = useMigrationTransferState({
    initialQueryG,
    identityCAddress: identity?.c_address,
    services,
    refreshWalletState,
    announceNotice,
    onReportApplied: migrationCopy.reset,
  });

  const currentUnsignedXdr = migrationPlan?.unsignedXdrB64 ?? null;
  const prevUnsignedXdrRef = useRef<string | null>(currentUnsignedXdr);
  const resetMigrationCopy = migrationCopy.reset;
  const resetExportCopy = exportCopy.reset;

  useEffect(() => {
    const prevUnsignedXdr = prevUnsignedXdrRef.current;
    prevUnsignedXdrRef.current = currentUnsignedXdr;
    if (prevUnsignedXdr !== null && prevUnsignedXdr !== currentUnsignedXdr) {
      resetMigrationCopy();
      resetExportCopy();
    }
  }, [currentUnsignedXdr, resetExportCopy, resetMigrationCopy]);

  const hasNonEmptyMigrationAmountDraft = migrationUnitsInput.trim().length > 0;
  const visibleMigrationAmountError =
    selectedMaxStroopsBigInt > 0n && (hasNonEmptyMigrationAmountDraft || migrationAmountBlurred)
      ? migrationAmountError
      : null;
  const showMigrationStep3 =
    selectedMaxStroopsBigInt > 0n &&
    (transferState === "idle" || transferState === "ready" || transferState === "refreshing");
  const canCopyTransfer = migrationPlan !== null && transferState !== "idle";

  const runAudit = useCallback(
    async (targetG: string) => {
      const clean = targetG.trim();
      if (!services.stroops.isValidGAddress(clean)) {
        const message = "Enter a classic Stellar address starting with G.";
        setError("gAddress", message);
        focusFirstInvalidField(["gAddress"], { gAddress: message }, { gAddress: gAddressRef });
        return;
      }
      clearError("gAddress");
      await executeAudit(clean);
    },
    [clearError, executeAudit, services.stroops, setError],
  );

  const plainRecommendation = useMemo(() => {
    if (!report) return "";
    return resolvePlainRecommendation(report, (stroops) =>
      services.stroops.formatFriendlyAmount(stroops),
    );
  }, [report, services.stroops]);

  const technicalRestrictionCodes = useMemo(() => {
    if (!report) return [];
    return report.assets
      .filter((asset) => asset.blocking_reasons.length > 0)
      .map((asset) => ({
        code: asset.code,
        reasons: asset.blocking_reasons,
      }));
  }, [report]);

  if (!identity) return null;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[640px] space-y-4 @sm/wallet:space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-ink @sm/wallet:text-2xl @md/wallet:text-display-sm">
          Safety Check &amp; Upgrade
        </h1>
        <p className="mt-1 text-xs text-muted @sm/wallet:text-sm">
          Check an older Stellar account and prepare a safe transfer into your Turq wallet.
        </p>
      </div>

      <section className="surface-sheet min-w-0 space-y-4 p-4 @sm/wallet:p-6 @md/wallet:p-7">
        <search aria-label="Check classic Stellar account">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAudit(gAddressInput);
            }}
            noValidate
            className="space-y-3"
          >
            <FormField
              id="audit-g-input"
              label="Classic Stellar address"
              error={errors.gAddress}
              className="space-y-3"
            >
              {(fieldProps) => (
                <div className="flex flex-col gap-2.5 @sm/wallet:flex-row @sm/wallet:flex-wrap">
                  <input
                    {...fieldProps}
                    {...NON_PROSE_INPUT_PROPS}
                    ref={gAddressRef}
                    name="gAddress"
                    type="text"
                    value={gAddressInput}
                    onChange={(e) => {
                      setGAddressInput(e.target.value);
                      clearError("gAddress");
                    }}
                    placeholder="Paste your classic Stellar address"
                    enterKeyHint="search"
                    required
                    className={`min-w-0 w-full rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-xs text-ink placeholder:text-muted @sm/wallet:flex-1 @sm/wallet:px-4 @sm/wallet:py-3 @sm/wallet:text-sm ${
                      errors.gAddress ? "border-danger" : "border-input-border"
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={auditLoading}
                    aria-busy={auditLoading}
                    className={fluidButtonClassName(
                      "lg-to-xl-wallet",
                      "gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 @sm/wallet:px-6 @sm/wallet:text-sm",
                    )}
                  >
                    <Search className="h-4 w-4" aria-hidden="true" />
                    {auditLoading ? "Checking…" : "Check account"}
                  </button>
                </div>
              )}
            </FormField>
          </form>
        </search>

        <StatusMessage
          data-testid={auditLoading && !report ? "audit-loading-indicator" : undefined}
          className="text-xs text-muted"
        >
          {auditLoading && !report ? "Checking classic account…" : null}
        </StatusMessage>

        <TechDetails label="Sample Testnet accounts" testId="audit-sample-accounts-details">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted">Quick check:</span>
            {relayerGAddress && (
              <CompactTextButton
                onClick={() => {
                  setGAddressInput(relayerGAddress);
                  void runAudit(relayerGAddress);
                }}
                className="rounded-full bg-card px-3 py-1 text-caption font-medium text-primary hover:bg-container-high"
              >
                Active Testnet sponsor (
                <span translate="no">{services.stroops.truncateStrKey(relayerGAddress, 4, 4)}</span>
                )
              </CompactTextButton>
            )}
            <CompactTextButton
              onClick={() => {
                setGAddressInput(services.stroops.USDC_ISSUER_TESTNET);
                void runAudit(services.stroops.USDC_ISSUER_TESTNET);
              }}
              className="rounded-full bg-card px-3 py-1 text-caption font-medium text-ink hover:bg-container-high"
            >
              USDC Issuer (
              <span translate="no">
                {services.stroops.truncateStrKey(services.stroops.USDC_ISSUER_TESTNET, 4, 4)}
              </span>
              )
            </CompactTextButton>
          </div>
        </TechDetails>
      </section>

      {report && (
        <div className="space-y-4 @sm/wallet:space-y-5" data-testid="audit-report-panel">
          <div className="min-w-0 space-y-4 @sm/wallet:space-y-5">
            <section className="surface-sheet min-w-0 space-y-4 p-4 @sm/wallet:space-y-5 @sm/wallet:p-6 @md/wallet:p-7">
              <div
                data-testid="audit-exposure-tier"
                className={`rounded-2xl border p-3.5 text-xs font-semibold @sm/wallet:p-4 @sm/wallet:text-sm ${tierSummary(report.exposure_tier).style}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-2 wrap-anywhere">
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{tierSummary(report.exposure_tier).title}</span>
                  </span>
                  <a
                    href={services.stroops.stellarExpertAccountUrl(report.g_address)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-mono text-xs underline-offset-2 hover:underline"
                    translate="no"
                  >
                    <span>{services.stroops.truncateStrKey(report.g_address, 6, 6)}</span>
                    <span className="sr-only"> on StellarExpert</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <p
                data-testid="audit-recommended-action"
                className="text-xs leading-relaxed text-ink wrap-anywhere @sm/wallet:text-sm"
              >
                {plainRecommendation}
              </p>

              <dl className="m-0 grid grid-cols-1 gap-2.5 @sm/wallet:grid-cols-3 @sm/wallet:gap-3">
                <div className="min-w-0 rounded-2xl bg-well p-3.5 text-xs @sm/wallet:p-4">
                  <dt className="text-muted">
                    Total <span translate="no">XLM</span> on account
                  </dt>
                  <dd className="m-0 mt-1 text-base font-semibold tabular-nums text-ink @sm/wallet:text-lg">
                    {services.stroops.formatFriendlyAmount(report.xlm_balance_stroops)}{" "}
                    <span translate="no">XLM</span>
                  </dd>
                </div>
                <div className="min-w-0 rounded-2xl bg-well p-3.5 text-xs @sm/wallet:p-4">
                  <dt className="text-muted">Required Stellar reserve</dt>
                  <dd className="m-0 mt-1 text-base font-semibold tabular-nums text-muted @sm/wallet:text-lg">
                    {services.stroops.formatFriendlyAmount(report.xlm_reserve_stroops)}{" "}
                    <span translate="no">XLM</span>
                  </dd>
                </div>
                <div className="min-w-0 rounded-2xl bg-secondary-container p-3.5 text-xs @sm/wallet:p-4">
                  <dt className="font-medium text-on-secondary-container">Ready to move</dt>
                  <dd
                    data-testid="audit-migratable-xlm"
                    className="m-0 mt-1 text-base font-semibold tabular-nums text-primary @sm/wallet:text-lg"
                  >
                    {services.stroops.formatFriendlyAmount(report.xlm_migratable_stroops)}{" "}
                    <span translate="no">XLM</span>
                  </dd>
                </div>
              </dl>

              <TechDetails label="Account security details" testId="audit-tech-details">
                <dl className="m-0 grid grid-cols-1 gap-2.5 @sm/wallet:grid-cols-2 @sm/wallet:gap-3">
                  <div className="min-w-0">
                    <dt className="text-muted">Classification</dt>
                    <dd className="m-0 mt-0.5 break-all font-mono text-ink" translate="no">
                      {report.exposure_tier}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted">Master key weight</dt>
                    <dd className="m-0 mt-0.5 font-mono tabular-nums text-ink">
                      {report.master_key_weight}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted">Ed25519 signers</dt>
                    <dd className="m-0 mt-0.5 font-mono tabular-nums text-ink">
                      {report.ed25519_signers_count}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted">Thresholds (L/M/H)</dt>
                    <dd className="m-0 mt-0.5 font-mono tabular-nums text-ink">
                      {report.thresholds.low}/{report.thresholds.med}/{report.thresholds.high}
                    </dd>
                  </div>
                </dl>
                {technicalRestrictionCodes.length > 0 && (
                  <div className="mt-2.5 border-t border-hairline pt-2.5 @sm/wallet:mt-3 @sm/wallet:pt-3">
                    <p className="text-muted">Restriction codes</p>
                    <p className="mt-0.5 break-all font-mono text-ink" translate="no">
                      {technicalRestrictionCodes
                        .map((entry) => `${entry.code}: ${entry.reasons.join(", ")}`)
                        .join(" · ")}
                    </p>
                  </div>
                )}
              </TechDetails>
            </section>

            {/* Other Tokens & Restrictions */}
            <section className="surface-sheet space-y-3 p-4 @sm/wallet:space-y-4 @sm/wallet:p-6 @md/wallet:p-7">
              <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
                Tokens &amp; issuer rules
              </h2>

              {report.assets.length === 0 ? (
                <p className="text-xs text-muted">Only XLM is held on this classic account.</p>
              ) : (
                <ul role="list" className="list-none m-0 p-0 divide-y divide-hairline">
                  {report.assets.map((asset, idx) => {
                    const isDeferred = idx >= EAGER_ASSET_ROW_COUNT;
                    return (
                      <li
                        key={`${asset.code}-${asset.issuer}`}
                        data-testid={`audit-asset-${asset.code}`}
                        className={`space-y-2 py-3.5 text-xs first:pt-1 last:pb-1 @sm/wallet:space-y-2.5 @sm/wallet:py-4${
                          isDeferred ? " turq-deferred-row" : ""
                        }`}
                        style={
                          isDeferred
                            ? ({ "--turq-row-intrinsic-height": "112px" } as CSSProperties)
                            : undefined
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="text-sm font-semibold text-ink" translate="no">
                              {asset.code}
                            </span>
                            <span className="ml-2 text-muted">
                              Issued by{" "}
                              <span translate="no">
                                {services.stroops.truncateStrKey(asset.issuer, 5, 5)}
                              </span>
                            </span>
                          </div>
                          <span className="text-sm font-semibold tabular-nums text-ink">
                            {services.stroops.formatFriendlyAmount(asset.balance_stroops)}{" "}
                            <span translate="no">{asset.code}</span>
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {asset.flags.auth_clawback_enabled && (
                            <span className="rounded-full border border-caution/40 bg-container px-2.5 py-0.5 text-caption font-medium text-caution">
                              Issuer can reclaim tokens (Clawback enabled)
                            </span>
                          )}
                          {asset.flags.auth_required && (
                            <span className="rounded-full border border-caution/40 bg-container px-2.5 py-0.5 text-caption font-medium text-caution">
                              Issuer approval required
                            </span>
                          )}
                          {asset.flags.auth_revocable && (
                            <span className="rounded-full border border-caution/40 bg-container px-2.5 py-0.5 text-caption font-medium text-caution">
                              Issuer can freeze transfers
                            </span>
                          )}
                        </div>

                        {(() => {
                          const blockerMessages = resolveBlockingReasonMessages(asset);
                          if (blockerMessages.length === 0) return null;
                          return (
                            <div className="flex items-start gap-2 rounded-2xl border border-caution/30 bg-container p-3 text-caution">
                              <AlertTriangle
                                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <ul className="min-w-0 flex-1 list-disc space-y-0.5 pl-4 wrap-anywhere">
                                {blockerMessages.map((reason, reasonIdx) => (
                                  <li key={reasonIdx}>{reason}</li>
                                ))}
                              </ul>
                            </div>
                          );
                        })()}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Guided Transfer Steps */}
          <section
            data-testid="migration-wizard"
            className="surface-sheet h-fit min-w-0 space-y-4 p-4 @sm/wallet:p-6 @md/wallet:p-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-ink @sm/wallet:text-base">
                  Move funds to your Turq wallet
                </h2>
              </div>
              <span className="turq-pill-badge rounded-full bg-secondary-container px-2.5 py-0.5 text-caption font-semibold text-on-secondary-container">
                Signed by you
              </span>
            </div>

            {migrationWizardState === "unfunded" && (
              <div
                data-testid="migration-status-card"
                className="rounded-2xl border border-hairline bg-well p-3.5 text-xs leading-relaxed text-muted @sm/wallet:p-4"
              >
                This classic account is not yet activated on Stellar, so there are no funds to move.
                Fund your Turq wallet directly instead.
              </div>
            )}

            {migrationWizardState === "locked" && (
              <div
                data-testid="migration-status-card"
                className="rounded-2xl border border-hairline bg-well p-3.5 text-xs leading-relaxed text-muted @sm/wallet:p-4"
              >
                Classic signing is disabled on this account, so funds cannot be moved with a classic
                key.
              </div>
            )}

            {migrationWizardState === "no-funds" && (
              <div
                data-testid="migration-status-card"
                className="rounded-2xl border border-hairline bg-well p-3.5 text-xs leading-relaxed text-muted @sm/wallet:p-4"
              >
                No funds above the minimum Stellar reserve are available to move from this account.
              </div>
            )}

            {migrationWizardState === "editable" && (
              <div className="space-y-4">
                <p className="text-xs leading-relaxed text-muted">
                  Turq prepares an unsigned transfer that you review and sign yourself in Stellar
                  Lab. Turq never asks for your secret key.
                </p>

                <div className="space-y-4">
                  <fieldset className="min-w-0 border-0 p-0">
                    <legend className="mb-2 block text-xs font-medium text-ink">
                      1. Choose token to move
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {(() => {
                        const xlmDisabled = parseStroopsSafe(report.xlm_migratable_stroops) <= 0n;
                        const xlmActive =
                          selectedAssetSac === services.stroops.NATIVE_XLM_SAC_TESTNET;
                        return (
                          <label
                            className={`rounded-full border px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary @sm/wallet:px-3.5 ${
                              xlmDisabled
                                ? "cursor-not-allowed border-hairline bg-well text-muted opacity-50"
                                : xlmActive
                                  ? "cursor-pointer border-primary bg-secondary-container text-on-secondary-container"
                                  : "cursor-pointer border-hairline bg-well text-ink hover:bg-container-high"
                            }`}
                          >
                            <input
                              type="radio"
                              name={tokenGroupName}
                              value={services.stroops.NATIVE_XLM_SAC_TESTNET}
                              checked={xlmActive}
                              disabled={xlmDisabled}
                              onChange={() =>
                                selectAsset(
                                  services.stroops.NATIVE_XLM_SAC_TESTNET,
                                  report.xlm_migratable_stroops,
                                )
                              }
                              className="sr-only"
                            />
                            <span>
                              XLM (
                              {services.stroops.formatFriendlyAmount(report.xlm_migratable_stroops)}
                              )
                            </span>
                          </label>
                        );
                      })()}
                      {report.assets.map((a) => {
                        const active = selectedAssetSac === a.sac_address;
                        const assetDisabled = parseStroopsSafe(a.migratable_stroops) <= 0n;
                        return (
                          <label
                            key={a.sac_address}
                            className={`rounded-full border px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary @sm/wallet:px-3.5 ${
                              assetDisabled
                                ? "cursor-not-allowed border-hairline bg-well text-muted opacity-50"
                                : active
                                  ? "cursor-pointer border-primary bg-secondary-container text-on-secondary-container"
                                  : "cursor-pointer border-hairline bg-well text-ink hover:bg-container-high"
                            }`}
                          >
                            <input
                              type="radio"
                              name={tokenGroupName}
                              value={a.sac_address}
                              checked={active}
                              disabled={assetDisabled}
                              onChange={() => selectAsset(a.sac_address, a.migratable_stroops)}
                              className="sr-only"
                            />
                            <span>
                              {a.code} (
                              {services.stroops.formatFriendlyAmount(a.migratable_stroops)})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>

                  <FormField
                    id="migrate-amount-units"
                    label="2. Amount to move to your Turq wallet"
                    labelClassName="text-xs font-medium text-ink"
                    labelTrailing={
                      <CompactTextButton
                        disabled={selectedMaxStroopsBigInt <= 0n}
                        onClick={setMaxAmount}
                        className="rounded-full bg-well px-2.5 py-0.5 text-caption font-semibold text-primary hover:bg-container-high disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Max
                      </CompactTextButton>
                    }
                    error={visibleMigrationAmountError}
                    required
                  >
                    {(fieldProps) => (
                      <input
                        {...fieldProps}
                        {...NON_PROSE_INPUT_PROPS}
                        ref={migrationAmountRef}
                        name="migrationAmount"
                        type="text"
                        inputMode="decimal"
                        enterKeyHint="done"
                        disabled={selectedMaxStroopsBigInt <= 0n}
                        value={migrationUnitsInput}
                        onChange={(e) => {
                          setMigrationUnitsInput(e.target.value);
                          setMigrationAmountBlurred(false);
                        }}
                        onBlur={() => setMigrationAmountBlurred(true)}
                        className={`mt-1.5 w-full rounded-2xl border bg-well px-3.5 py-2.5 font-mono text-sm tabular-nums text-ink disabled:cursor-not-allowed disabled:opacity-50 @sm/wallet:px-4 ${
                          visibleMigrationAmountError ? "border-danger" : "border-input-border"
                        }`}
                      />
                    )}
                  </FormField>
                </div>

                {selectedMaxStroopsBigInt <= 0n && (
                  <p className="text-xs text-muted">
                    No migratable {selectedAssetCode} balance is available. Choose another token
                    above with an available balance to prepare a transfer.
                  </p>
                )}

                <StatusMessage className="text-xs text-muted">
                  {transferState === "loading-xdr" ? "Preparing your unsigned transfer…" : null}
                </StatusMessage>

                <StatusMessage
                  politeness="assertive"
                  data-testid={transferState === "xdr-error" ? "migration-xdr-error" : undefined}
                  restoreFocusTo={() =>
                    copyTransferRef.current && !copyTransferRef.current.disabled
                      ? copyTransferRef.current
                      : migrationAmountRef.current
                  }
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container @sm/wallet:p-4"
                >
                  {transferState === "xdr-error" ? (
                    <>
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <p className="min-w-0 flex-1 wrap-anywhere">
                          {xdrError ?? "Could not prepare your unsigned transfer."}
                        </p>
                      </div>
                      <button
                        type="button"
                        data-testid="migration-retry-xdr-button"
                        onClick={retryXdr}
                        className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-card px-3.5 py-1.5 font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Retry
                      </button>
                    </>
                  ) : null}
                </StatusMessage>

                {showMigrationStep3 && (
                  <div
                    data-testid="migration-step3-panel"
                    className="space-y-3 rounded-2xl bg-well p-3.5 text-xs @sm/wallet:p-4"
                  >
                    <div className="space-y-1.5">
                      <p className="font-medium text-ink">3. Sign the transfer in Stellar Lab</p>
                      <ol className="list-decimal space-y-1 pl-4 text-muted">
                        <li>Click Copy unsigned transfer below to copy the transaction payload.</li>
                        <li>
                          Click Open Stellar Lab, paste the transfer, review the details, and sign
                          with your classic account.
                        </li>
                        <li>
                          Return here and refresh your balance once Stellar confirms the transfer.
                        </li>
                      </ol>
                      <p className="text-caption text-muted">
                        Turq copies only the unsigned transfer and never asks for your secret key.
                      </p>
                    </div>

                    <MigrationDestinationCard
                      selectedAssetSac={selectedAssetSac}
                      selectedAssetCode={selectedAssetCode}
                      isRefreshing={isRefreshing}
                    />

                    {transferState === "idle" && (
                      <p data-testid="migration-idle-hint" className="text-caption text-muted">
                        Enter a valid amount in Step 2 to prepare your unsigned transfer.
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <CopyButton
                          ref={copyTransferRef}
                          status={canCopyTransfer ? migrationCopy.status : "idle"}
                          disabled={!canCopyTransfer}
                          onCopy={() => {
                            if (migrationPlan) {
                              void migrationCopy.copy(migrationPlan.unsignedXdrB64);
                            }
                          }}
                          label="Copy unsigned transfer"
                          copiedLabel="Copied"
                          errorLabel="Copy failed"
                          iconClassName="h-3.5 w-3.5"
                          errorClassName="bg-danger text-on-danger"
                          liveStatus={{
                            copiedMessage: "Copied",
                            errorMessage: "Copy failed",
                            testId: "migration-copy-status",
                          }}
                          data-testid="copy-unsigned-transfer-button"
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-primary px-4 py-2 font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        />
                        <a
                          href={services.stroops.STELLAR_LAB_TESTNET_IMPORT_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="open-stellar-lab-link"
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-hairline bg-card px-4 py-2 font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                        >
                          <span>Open Stellar Lab</span>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      </div>
                      <button
                        type="button"
                        data-testid="migration-refresh-balance-button"
                        disabled={isRefreshing}
                        aria-busy={isRefreshing}
                        onClick={() => void refreshBalances()}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-card px-3.5 py-2 font-medium text-ink transition-colors duration-150 hover:bg-container-high disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isRefreshing ? "motion-safe:animate-spin" : ""}`}
                          aria-hidden="true"
                        />
                        {isRefreshing ? "Refreshing…" : "Refresh balance"}
                      </button>
                    </div>

                    {canCopyTransfer && migrationCopy.status === "error" && (
                      <p className="text-caption text-danger">
                        Clipboard access was denied. Open Advanced export below to copy the unsigned
                        transfer manually.
                      </p>
                    )}

                    {canCopyTransfer && migrationPlan && (
                      <TechDetails label="Advanced export">
                        <div className="min-w-0 space-y-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-ink">Command-line export</span>
                              <CopyButton
                                status={exportCopy.getStatus("cli")}
                                onCopy={() => exportCopy.copy(migrationPlan.cliCommand, "cli")}
                                label="Copy command"
                                copiedLabel="Copied"
                                errorLabel="Copy failed"
                                iconClassName="h-3 w-3"
                                errorIconClassName="text-danger"
                                errorClassName="text-danger"
                                className="inline-flex items-center justify-center touch-target-24 gap-1 rounded-full bg-card px-2.5 py-0.5 text-caption font-medium text-primary transition-colors duration-150 hover:bg-container-high"
                              />
                            </div>
                            <ScrollableRegion
                              as="pre"
                              code
                              label="Migration CLI command"
                              data-testid="migration-cli-command"
                              className="mt-1.5 w-full max-w-full overflow-x-auto rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-ink"
                            >
                              {migrationPlan.cliCommand}
                            </ScrollableRegion>
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-ink">Transaction payload</span>
                              <CopyButton
                                status={exportCopy.getStatus("xdr")}
                                onCopy={() => exportCopy.copy(migrationPlan.unsignedXdrB64, "xdr")}
                                label="Copy payload"
                                copiedLabel="Copied"
                                errorLabel="Copy failed"
                                iconClassName="h-3 w-3"
                                errorIconClassName="text-danger"
                                errorClassName="text-danger"
                                className="inline-flex items-center justify-center touch-target-24 gap-1 rounded-full bg-card px-2.5 py-0.5 text-caption font-medium text-primary transition-colors duration-150 hover:bg-container-high"
                              />
                            </div>
                            <ScrollableRegion
                              as="pre"
                              code
                              label="Migration transaction payload XDR"
                              data-testid="migration-unsigned-xdr"
                              className="mt-1.5 max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-caption text-muted"
                            >
                              {migrationPlan.unsignedXdrB64}
                            </ScrollableRegion>
                          </div>
                        </div>
                      </TechDetails>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
