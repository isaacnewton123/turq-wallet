"use client";

import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { buildClassicMigrationXdrAndCli } from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  formatStroopsToUnits7,
  isValidGAddress,
  truncateStrKey,
} from "@/lib/stroops";
import type { ClassicAuditReport, ExposureTier } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

function tierBadgeStyle(tier: ExposureTier): string {
  switch (tier) {
    case "EXPOSED_ACTIVE_ED25519":
    case "EXPOSED_MULTISIG_ED25519":
      return "border-danger/50 bg-danger/15 text-danger";
    case "DORMANT_STRKEY_PUBLIC":
      return "border-caution/50 bg-caution/15 text-caution";
    case "LOCKED_ISSUER_OR_CONTRACT_MANAGED":
      return "border-turq/50 bg-turq/15 text-turq";
    default:
      return "border-hairline bg-elevated text-muted";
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

  // Guided 4-step migration wizard state
  const [selectedAssetSac, setSelectedAssetSac] = useState<string>(NATIVE_XLM_SAC_TESTNET);
  const [migrationCustomAmount, setMigrationCustomAmount] = useState<string>("");
  const [copiedXdr, setCopiedXdr] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const runAudit = useCallback(async (targetG: string) => {
    const clean = targetG.trim();
    if (!isValidGAddress(clean)) {
      setErrorMsg("Enter a valid classic Stellar G… StrKey address.");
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
      // Ignore clipboard error
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-ink">Classic Account Quantum Exposure Audit</h1>
        <p className="text-sm text-muted">
          Inspect classic Stellar <code className="font-mono text-turq">G…</code> accounts for Shor-vulnerable Ed25519 exposure, asset clawback flags, and generate a non-custodial SAC migration plan to your{" "}
          <code className="font-mono text-turq">C…</code> Smart Account.
        </p>
      </div>

      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAudit(gAddressInput);
          }}
          className="space-y-3"
        >
          <label htmlFor="audit-g-input" className="block text-xs font-medium text-ink">
            Classic Stellar Address (G…)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="audit-g-input"
              type="text"
              value={gAddressInput}
              onChange={(e) => setGAddressInput(e.target.value)}
              placeholder="G…"
              spellCheck={false}
              className="min-w-64 flex-1 rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-sm text-ink placeholder:text-muted/60"
            />
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2 text-sm font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {loading ? "Auditing…" : "Run Quantum Audit"}
            </button>
          </div>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted">Quick Testnet Samples:</span>
          {relayerGAddress && (
            <button
              type="button"
              onClick={() => {
                setGAddressInput(relayerGAddress);
                void runAudit(relayerGAddress);
              }}
              className="rounded-md border border-hairline bg-elevated px-2.5 py-1 font-mono text-[11px] text-turq hover:border-turq/60"
            >
              Relayer ({truncateStrKey(relayerGAddress, 5, 5)})
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setGAddressInput(USDC_ISSUER_TESTNET);
              void runAudit(USDC_ISSUER_TESTNET);
            }}
            className="rounded-md border border-hairline bg-elevated px-2.5 py-1 font-mono text-[11px] text-ink hover:border-turq/60"
          >
            USDC Issuer ({truncateStrKey(USDC_ISSUER_TESTNET, 5, 5)})
          </button>
        </div>

        {errorMsg && (
          <div role="alert" className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
            {errorMsg}
          </div>
        )}
      </section>

      {report && (
        <div className="space-y-6" data-testid="audit-report-panel">
          <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldAlert className="h-5 w-5 text-caution" aria-hidden="true" />
                <div>
                  <span
                    data-testid="audit-exposure-tier"
                    className={`inline-block rounded-full border px-3 py-0.5 font-mono text-xs font-semibold ${tierBadgeStyle(
                      report.exposure_tier,
                    )}`}
                  >
                    {report.exposure_tier}
                  </span>
                </div>
              </div>
              <span className="font-mono text-xs text-muted" translate="no">
                {truncateStrKey(report.g_address, 8, 8)}
              </span>
            </div>

            <p className="text-sm leading-relaxed text-ink">{report.recommended_action}</p>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-hairline bg-obsidian/70 p-3 text-xs">
                <span className="text-muted">Master Key Weight</span>
                <p className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                  {report.master_key_weight}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-obsidian/70 p-3 text-xs">
                <span className="text-muted">Ed25519 Signers</span>
                <p className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                  {report.ed25519_signers_count}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-obsidian/70 p-3 text-xs">
                <span className="text-muted">Outbound Txs Sampled</span>
                <p className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                  {report.outbound_tx_count_sampled}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-obsidian/70 p-3 text-xs">
                <span className="text-muted">Thresholds (L/M/H)</span>
                <p className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                  {report.thresholds.low}/{report.thresholds.med}/{report.thresholds.high}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-hairline pt-4 sm:grid-cols-3">
              <div className="rounded-lg border border-hairline bg-elevated/50 p-3 text-xs">
                <span className="text-muted">Total Classic XLM</span>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">
                  {formatStroopsToUnits7(report.xlm_balance_stroops)}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-elevated/50 p-3 text-xs">
                <span className="text-muted">Stellar Base Reserve Floor</span>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-muted">
                  {formatStroopsToUnits7(report.xlm_reserve_stroops)}
                </p>
              </div>
              <div className="rounded-lg border border-turq/30 bg-turq/10 p-3 text-xs">
                <span className="text-turq">Migratable XLM</span>
                <p
                  data-testid="audit-migratable-xlm"
                  className="mt-1 font-mono text-lg font-bold tabular-nums text-turq"
                >
                  {formatStroopsToUnits7(report.xlm_migratable_stroops)}
                </p>
              </div>
            </div>
          </section>

          {/* Trustlines & Compliance Flags */}
          <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
            <h2 className="text-base font-semibold text-ink">
              Classic Assets & Issuer Compliance Flags
            </h2>

            {report.assets.length === 0 ? (
              <p className="text-xs text-muted">No non-native asset trustlines found on this classic account.</p>
            ) : (
              <div className="space-y-3">
                {report.assets.map((asset) => (
                  <div
                    key={`${asset.code}-${asset.issuer}`}
                    data-testid={`audit-asset-${asset.code}`}
                    className="rounded-xl border border-hairline bg-obsidian/70 p-4 text-xs space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-bold text-ink">{asset.code}</span>
                        <span className="ml-2 font-mono text-muted" translate="no">
                          Issuer: {truncateStrKey(asset.issuer, 6, 6)}
                        </span>
                      </div>
                      <span className="font-mono text-sm font-semibold tabular-nums text-ink">
                        Balance: {formatStroopsToUnits7(asset.balance_stroops)}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {asset.flags.auth_clawback_enabled && (
                        <span className="rounded border border-caution/50 bg-caution/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-caution">
                          AUTH_CLAWBACK_ENABLED
                        </span>
                      )}
                      {asset.flags.auth_required && (
                        <span className="rounded border border-caution/50 bg-caution/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-caution">
                          AUTH_REQUIRED
                        </span>
                      )}
                      {asset.flags.auth_revocable && (
                        <span className="rounded border border-caution/50 bg-caution/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-caution">
                          AUTH_REVOCABLE
                        </span>
                      )}
                      <span className="rounded border border-hairline bg-elevated px-2 py-0.5 font-mono text-[10px] text-muted">
                        SAC: {truncateStrKey(asset.sac_address, 6, 6)}
                      </span>
                    </div>

                    {asset.blocking_reasons.length > 0 && (
                      <div className="flex items-start gap-2 rounded-lg border border-caution/40 bg-caution/10 p-2.5 text-caution">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <ul className="list-disc pl-4 space-y-0.5">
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

          {/* 4-Step Non-Custodial Guided SAC Migration Wizard */}
          <section
            data-testid="migration-wizard"
            className="rounded-2xl border border-turq/30 bg-slate-panel p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-turq" aria-hidden="true" />
                <h2 className="text-base font-bold text-ink">
                  Guided Non-Custodial SAC Migration Plan
                </h2>
              </div>
              <span className="rounded border border-turq/30 bg-turq/10 px-2 py-0.5 font-mono text-[10px] text-turq">
                Zero S… Seed Entry
              </span>
            </div>

            <p className="text-xs text-muted">
              Turq never asks you to paste your classic Ed25519 <code className="font-mono">S…</code> secret key. Sign the generated unsigned SAC transfer externally via Stellar Lab or <code className="font-mono">stellar contract invoke</code>.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="migrate-asset-select" className="block text-xs font-medium text-ink">
                  1. Asset to Migrate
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
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs text-ink"
                >
                  <option value={NATIVE_XLM_SAC_TESTNET}>
                    XLM ({formatStroopsToUnits7(report.xlm_migratable_stroops)} migratable)
                  </option>
                  {report.assets.map((a) => (
                    <option key={a.sac_address} value={a.sac_address}>
                      {a.code} ({formatStroopsToUnits7(a.migratable_stroops)} migratable)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="migrate-amount-stroops" className="block text-xs font-medium text-ink">
                  2. Amount (Stroops) → {truncateStrKey(identity.c_address, 6, 6)}
                </label>
                <input
                  id="migrate-amount-stroops"
                  type="text"
                  value={migrationCustomAmount}
                  onChange={(e) => setMigrationCustomAmount(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs tabular-nums text-ink"
                />
              </div>
            </div>

            {migrationPlan ? (
              <div className="space-y-3 rounded-xl border border-hairline bg-obsidian/80 p-4 text-xs">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">3a. Unsigned Transaction Envelope XDR</span>
                    <button
                      type="button"
                      onClick={() => void copyText(migrationPlan.unsignedXdrB64, "xdr")}
                      className="inline-flex items-center gap-1 rounded border border-hairline bg-elevated px-2.5 py-1 text-[11px] text-turq hover:border-turq/60"
                    >
                      {copiedXdr ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                      {copiedXdr ? "Copied XDR" : "Copy XDR"}
                    </button>
                  </div>
                  <pre
                    data-testid="migration-unsigned-xdr"
                    className="mt-1.5 max-h-24 overflow-auto break-all rounded bg-obsidian p-2 font-mono text-[11px] text-muted"
                  >
                    {migrationPlan.unsignedXdrB64}
                  </pre>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">3b. Stellar CLI Command</span>
                    <button
                      type="button"
                      onClick={() => void copyText(migrationPlan.cliCommand, "cli")}
                      className="inline-flex items-center gap-1 rounded border border-hairline bg-elevated px-2.5 py-1 text-[11px] text-turq hover:border-turq/60"
                    >
                      {copiedCli ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                      {copiedCli ? "Copied CLI" : "Copy CLI"}
                    </button>
                  </div>
                  <pre
                    data-testid="migration-cli-command"
                    className="mt-1.5 overflow-x-auto rounded bg-obsidian p-2 font-mono text-[11px] text-ink"
                  >
                    {migrationPlan.cliCommand}
                  </pre>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
                  <a
                    href={`https://lab.stellar.org/xdr/view?xdr=${encodeURIComponent(
                      migrationPlan.unsignedXdrB64,
                    )}&network=testnet`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-medium text-turq hover:underline"
                  >
                    4. Open in Stellar Lab Transaction Signer
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => void refreshWalletState()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:border-turq/60"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Verify Destination C… Balance
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Migratable balance is 0 stroops (or account holds only minimum XLM reserve). Fund or select a migratable asset above to generate the unsigned migration XDR.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
