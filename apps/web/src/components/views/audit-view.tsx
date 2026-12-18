"use client";

import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { buildClassicMigrationXdrAndCli } from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  formatFriendlyAmount,
  isValidGAddress,
  truncateStrKey,
} from "@/lib/stroops";
import type { ClassicAuditReport, ExposureTier } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

function tierSummary(tier: ExposureTier): { title: string; style: string } {
  switch (tier) {
    case "EXPOSED_ACTIVE_ED25519":
      return {
        title: "Recommend upgrading — signing key is visible on Stellar",
        style: "border-danger/30 bg-danger-container/50 text-on-danger-container",
      };
    case "EXPOSED_MULTISIG_ED25519":
      return {
        title: "Recommend upgrading — multisig keys are visible on Stellar",
        style: "border-danger/30 bg-danger-container/50 text-on-danger-container",
      };
    case "DORMANT_STRKEY_PUBLIC":
      return {
        title: "Low immediate risk — account has never signed outbound transactions",
        style: "border-caution/40 bg-caution/10 text-caution",
      };
    case "LOCKED_ISSUER_OR_CONTRACT_MANAGED":
      return {
        title: "Locked — classic signing key is disabled",
        style: "border-primary/30 bg-secondary-container/60 text-on-secondary-container",
      };
    case "UNFUNDED":
      return {
        title: "Not yet activated on Stellar",
        style: "border-hairline bg-well text-muted",
      };
  }
}

export function AuditView() {
  const searchParams = useSearchParams();
  const { identity, relayerGAddress, refreshWalletState } = useWallet();

  const initialQueryG = searchParams.get("g") ?? "";
  const [gAddressInput, setGAddressInput] = useState(initialQueryG);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [report, setReport] = useState<ClassicAuditReport | null>(null);

  const [selectedAssetSac, setSelectedAssetSac] = useState<string>(NATIVE_XLM_SAC_TESTNET);
  const [migrationCustomAmount, setMigrationCustomAmount] = useState<string>("");
  const [copiedXdr, setCopiedXdr] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const runAudit = useCallback(async (targetG: string) => {
    const clean = targetG.trim();
    if (!isValidGAddress(clean)) {
      setErrorMsg("Enter a classic Stellar address starting with G.");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await turqApi.auditClassicAccount(clean);
      setReport(res);
      setSelectedAssetSac(NATIVE_XLM_SAC_TESTNET);
      setMigrationCustomAmount(res.xlm_migratable_stroops);
    } catch (err) {
      setErrorMsg(formatActionableError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialQueryG || !isValidGAddress(initialQueryG)) return;
    let active = true;
    void turqApi
      .auditClassicAccount(initialQueryG.trim())
      .then((res) => {
        if (active) {
          setReport(res);
          setSelectedAssetSac(NATIVE_XLM_SAC_TESTNET);
          setMigrationCustomAmount(res.xlm_migratable_stroops);
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (active) setErrorMsg(formatActionableError(err));
      });
    return () => {
      active = false;
    };
  }, [initialQueryG]);

  const migrationPlan = useMemo(() => {
    if (!report || !identity?.c_address) return null;
    try {
      const amt = BigInt(migrationCustomAmount || "0");
      if (amt <= 0n) return null;
      return buildClassicMigrationXdrAndCli({
        fromGAddress: report.g_address,
        toCAddress: identity.c_address,
        sacAddress: selectedAssetSac,
        amountStroops: amt,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      });
    } catch {
      return null;
    }
  }, [identity, migrationCustomAmount, report, selectedAssetSac]);

  if (!identity) return null;

  const copyText = async (text: string, which: "xdr" | "cli") => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "xdr") {
        setCopiedXdr(true);
        setTimeout(() => setCopiedXdr(false), 1800);
      } else {
        setCopiedCli(true);
        setTimeout(() => setCopiedCli(false), 1800);
      }
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
          Safety Check & Upgrade
        </h1>
        <p className="mt-1 text-sm text-muted">
          Check whether an older Stellar <code className="font-mono text-primary">G…</code> address is exposed and build a safe transfer plan into your Turq wallet—you never need to paste your secret key here.
        </p>
      </div>

      <section className="space-y-4 rounded-xl border border-hairline bg-card p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAudit(gAddressInput);
          }}
          className="space-y-3"
        >
          <label htmlFor="audit-g-input" className="block text-xs font-medium text-ink">
            Classic Stellar address (G…)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="audit-g-input"
              type="text"
              value={gAddressInput}
              onChange={(e) => setGAddressInput(e.target.value)}
              placeholder="Paste G… address to check…"
              spellCheck={false}
              className="min-w-64 flex-1 rounded-lg border border-hairline bg-well px-3.5 py-2.5 font-mono text-sm text-ink placeholder:text-outline focus:border-primary focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {loading ? "Checking…" : "Check account"}
            </button>
          </div>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted">Try a Testnet sample:</span>
          {relayerGAddress && (
            <button
              type="button"
              onClick={() => {
                setGAddressInput(relayerGAddress);
                void runAudit(relayerGAddress);
              }}
              className="rounded-lg border border-hairline bg-well px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-high"
            >
              Active Testnet sponsor ({truncateStrKey(relayerGAddress, 4, 4)})
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setGAddressInput(USDC_ISSUER_TESTNET);
              void runAudit(USDC_ISSUER_TESTNET);
            }}
            className="rounded-lg border border-hairline bg-well px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-high"
          >
            USDC Issuer ({truncateStrKey(USDC_ISSUER_TESTNET, 4, 4)})
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-danger/30 bg-danger-container/50 p-3 text-xs text-on-danger-container"
          >
            {errorMsg}
          </div>
        )}
      </section>

      {report && (
        <div
          className="grid grid-cols-1 gap-6 lg:grid-cols-12"
          data-testid="audit-report-panel"
        >
          <div className="space-y-6 lg:col-span-7">
            <section className="space-y-4 rounded-xl border border-hairline bg-card p-6">
              <div
                data-testid="audit-exposure-tier"
                className={`rounded-lg border p-4 text-sm font-semibold ${tierSummary(report.exposure_tier).style}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {tierSummary(report.exposure_tier).title}
                  </span>
                  <span className="font-mono text-xs opacity-80" translate="no">
                    {truncateStrKey(report.g_address, 6, 6)}
                  </span>
                </div>
              </div>

              <p className="text-sm leading-relaxed text-ink">{report.recommended_action}</p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-hairline bg-well p-3.5 text-xs">
                  <span className="text-muted">Total XLM on account</span>
                  <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">
                    {formatFriendlyAmount(report.xlm_balance_stroops)} XLM
                  </p>
                </div>
                <div className="rounded-lg border border-hairline bg-well p-3.5 text-xs">
                  <span className="text-muted">Required Stellar reserve</span>
                  <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-muted">
                    {formatFriendlyAmount(report.xlm_reserve_stroops)} XLM
                  </p>
                </div>
                <div className="rounded-lg border border-primary/25 bg-secondary-container/70 p-3.5 text-xs">
                  <span className="font-medium text-on-secondary-container">Ready to move</span>
                  <p
                    data-testid="audit-migratable-xlm"
                    className="mt-1 font-mono text-lg font-bold tabular-nums text-primary"
                  >
                    {formatFriendlyAmount(report.xlm_migratable_stroops)} XLM
                  </p>
                </div>
              </div>

              <TechDetails label="View technical audit details" testId="audit-tech-details">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <span className="text-muted">Classification</span>
                    <p className="mt-0.5 font-mono text-ink">{report.exposure_tier}</p>
                  </div>
                  <div>
                    <span className="text-muted">Master key weight</span>
                    <p className="mt-0.5 font-mono tabular-nums text-ink">{report.master_key_weight}</p>
                  </div>
                  <div>
                    <span className="text-muted">Ed25519 signers</span>
                    <p className="mt-0.5 font-mono tabular-nums text-ink">{report.ed25519_signers_count}</p>
                  </div>
                  <div>
                    <span className="text-muted">Thresholds (L/M/H)</span>
                    <p className="mt-0.5 font-mono tabular-nums text-ink">
                      {report.thresholds.low}/{report.thresholds.med}/{report.thresholds.high}
                    </p>
                  </div>
                </div>
              </TechDetails>
            </section>

            {/* Other Tokens & Restrictions */}
            <section className="space-y-4 rounded-xl border border-hairline bg-card p-6">
              <h2 className="font-display text-base font-bold text-ink">
                Tokens & issuer rules
              </h2>

              {report.assets.length === 0 ? (
                <p className="text-xs text-muted">Only XLM is held on this classic account.</p>
              ) : (
                <div className="space-y-3">
                  {report.assets.map((asset) => (
                    <div
                      key={`${asset.code}-${asset.issuer}`}
                      data-testid={`audit-asset-${asset.code}`}
                      className="space-y-2.5 rounded-lg border border-hairline bg-well p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-sm font-bold text-ink">{asset.code}</span>
                          <span className="ml-2 text-muted" translate="no">
                            Issued by {truncateStrKey(asset.issuer, 5, 5)}
                          </span>
                        </div>
                        <span className="font-mono text-sm font-semibold tabular-nums text-ink">
                          {formatFriendlyAmount(asset.balance_stroops)} {asset.code}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {asset.flags.auth_clawback_enabled && (
                          <span className="rounded-full border border-caution/40 bg-caution/15 px-2.5 py-0.5 text-[11px] font-medium text-caution">
                            Issuer can reclaim tokens (Clawback enabled)
                          </span>
                        )}
                        {asset.flags.auth_required && (
                          <span className="rounded-full border border-caution/40 bg-caution/15 px-2.5 py-0.5 text-[11px] font-medium text-caution">
                            Issuer approval required
                          </span>
                        )}
                        {asset.flags.auth_revocable && (
                          <span className="rounded-full border border-caution/40 bg-caution/15 px-2.5 py-0.5 text-[11px] font-medium text-caution">
                            Issuer can freeze transfers
                          </span>
                        )}
                      </div>

                      {asset.blocking_reasons.length > 0 && (
                        <div className="flex items-start gap-2 rounded-lg border border-caution/40 bg-caution/10 p-3 text-caution">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <ul className="list-disc space-y-0.5 pl-4">
                            {asset.blocking_reasons.map((reason, idx) => (
                              <li key={idx}>{reason}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Non-Custodial Guided Migration Steps */}
          <section
            data-testid="migration-wizard"
            className="h-fit space-y-4 rounded-xl border border-primary/25 bg-card p-6 lg:col-span-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-ink">
                  Move funds to your Turq wallet
                </h2>
              </div>
              <span className="rounded-full border border-primary/25 bg-secondary-container px-2.5 py-0.5 text-[11px] font-medium text-on-secondary-container">
                Non-custodial
              </span>
            </div>

            <p className="text-xs leading-relaxed text-muted">
              Turq prepares an unsigned transfer you sign safely inside Stellar Lab or your own Stellar CLI—no classic private key ever touches this app.
            </p>

            <div className="space-y-3">
              <div>
                <label htmlFor="migrate-asset-select" className="block text-xs font-medium text-ink">
                  1. Choose token to move
                </label>
                <select
                  id="migrate-asset-select"
                  value={selectedAssetSac}
                  onChange={(e) => {
                    const nextSac = e.target.value;
                    setSelectedAssetSac(nextSac);
                    if (nextSac === NATIVE_XLM_SAC_TESTNET) {
                      setMigrationCustomAmount(report.xlm_migratable_stroops);
                    } else {
                      const match = report.assets.find((a) => a.sac_address === nextSac);
                      setMigrationCustomAmount(match?.migratable_stroops ?? "0");
                    }
                  }}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3 py-2 text-xs text-ink focus:border-primary focus:outline-none"
                >
                  <option value={NATIVE_XLM_SAC_TESTNET}>
                    XLM ({formatFriendlyAmount(report.xlm_migratable_stroops)} ready to move)
                  </option>
                  {report.assets.map((a) => (
                    <option key={a.sac_address} value={a.sac_address}>
                      {a.code} ({formatFriendlyAmount(a.migratable_stroops)} ready to move)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="migrate-amount-stroops" className="block text-xs font-medium text-ink">
                  2. Destination Turq wallet ({truncateStrKey(identity.c_address, 5, 5)})
                </label>
                <input
                  id="migrate-amount-stroops"
                  type="text"
                  value={migrationCustomAmount}
                  onChange={(e) => setMigrationCustomAmount(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono text-xs tabular-nums text-ink focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            {migrationPlan ? (
              <div className="space-y-3 rounded-lg border border-hairline bg-well p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <a
                    href={`https://lab.stellar.org/xdr/view?xdr=${encodeURIComponent(
                      migrationPlan.unsignedXdrB64,
                    )}&network=testnet`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
                  >
                    3. Sign safely in Stellar Lab
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => void refreshWalletState()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-card px-3.5 py-2 font-medium text-ink hover:bg-high"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Refresh balance
                  </button>
                </div>

                <TechDetails label="View unsigned XDR & Stellar CLI command">
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-ink">Stellar CLI command</span>
                        <button
                          type="button"
                          onClick={() => void copyText(migrationPlan.cliCommand, "cli")}
                          className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-high"
                        >
                          {copiedCli ? (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                          {copiedCli ? "Copied" : "Copy CLI"}
                        </button>
                      </div>
                      <pre
                        data-testid="migration-cli-command"
                        className="mt-1.5 overflow-x-auto rounded-lg border border-hairline bg-surface p-2 font-mono text-[11px] text-ink"
                      >
                        {migrationPlan.cliCommand}
                      </pre>
                    </div>
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-ink">Unsigned transaction XDR</span>
                        <button
                          type="button"
                          onClick={() => void copyText(migrationPlan.unsignedXdrB64, "xdr")}
                          className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-card px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-high"
                        >
                          {copiedXdr ? (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                          {copiedXdr ? "Copied" : "Copy XDR"}
                        </button>
                      </div>
                      <pre
                        data-testid="migration-unsigned-xdr"
                        className="mt-1.5 max-h-24 overflow-auto break-all rounded-lg border border-hairline bg-surface p-2 font-mono text-[11px] text-muted"
                      >
                        {migrationPlan.unsignedXdrB64}
                      </pre>
                    </div>
                  </div>
                </TechDetails>
              </div>
            ) : (
              <p className="text-xs text-muted">
                No funds above the minimum reserve are available to move. Choose an asset with balance above to generate your transfer.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
