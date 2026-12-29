"use client";

import { CheckCircle2, ChevronDown, Eye, Lock, ShieldAlert, Sparkles } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
  useFormErrors,
  type FieldErrors,
} from "@/components/form-field";
import { FullReviewScaffold } from "@/components/full-approval-screen";
import {
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "@/components/review-card";
import { StatusBanner } from "@/components/status-banner";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { formatFriendlyAmount, parseUnits7ToStroops } from "@turq/wallet-core";
import type { PairingSessionPublic, TokenScope } from "@turq/wallet-core";
import { useWallet } from "@/context/wallet-context";

const ALL_SCOPES: Array<{ scope: TokenScope; label: string }> = [
  { scope: "read:balances", label: "View balances" },
  { scope: "read:policy", label: "View limits" },
  { scope: "read:audit", label: "Check classic accounts" },
  { scope: "read:dapps", label: "Browse apps" },
  { scope: "read:activity", label: "View activity" },
  { scope: "propose:transfer", label: "Propose transfers" },
  { scope: "propose:contract_call", label: "Propose app actions" },
];

const EXPIRATION_OPTIONS = [
  { label: "1 hour", seconds: 3600 },
  { label: "24 hours", seconds: 86_400 },
  { label: "7 days", seconds: 604_800 },
  { label: "30 days", seconds: 2_592_000 },
] as const;

export function AgentPairView() {
  const router = useRouter();
  const params = useParams<{ pairingId: string }>();
  const searchParams = useSearchParams();
  const pairingId = params?.pairingId ?? "";
  const urlCode = searchParams.get("code")?.trim() ?? "";

  const { status, identity, refreshWalletState, announceNotice } = useWallet();

  const [session, setSession] = useState<PairingSessionPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>([]);
  const [perTxXlm, setPerTxXlm] = useState("25");
  const [dailyXlm, setDailyXlm] = useState("100");
  const [ttlSeconds, setTtlSeconds] = useState<number>(86_400);
  const expirationGroupName = useId();

  const { errors, setErrors, clearError, clearAllErrors } = useFormErrors<
    "perTx" | "daily" | "scopes"
  >();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const perTxRef = useRef<HTMLInputElement>(null);
  const dailyRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pairingId) return;
    let active = true;
    void turqApi
      .getPairingSession(pairingId)
      .then((res) => {
        if (!active) return;
        setSession(res);
        setLabel(res.client_name);
        setScopes(res.requested_scopes);
        setPerTxXlm(formatFriendlyAmount(res.requested_per_tx_limit_stroops));
        setDailyXlm(formatFriendlyAmount(res.requested_daily_limit_stroops));
        setTtlSeconds(res.requested_ttl_seconds);
        setLoadError(null);
      })
      .catch((err) => {
        if (active) setLoadError(formatActionableError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pairingId]);

  if (status !== "unlocked" || !identity) {
    return (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title="Unlock to connect assistant"
        subtitle="Unlock your wallet to review and approve this AI assistant connection."
      >
        <ReviewInlineGateCard
          status={status}
          contextSubtitle="Unlock your wallet to review and approve this AI assistant connection."
          noVaultSubtitle="Create or import a Turq wallet before connecting AI assistants."
          loadingText="Loading pairing request…"
        />
      </FullReviewScaffold>
    );
  }

  if (loading) {
    return (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title="Loading request…"
        accountAddress={identity.c_address}
        onBack={() => router.push("/agents")}
      >
        <div className="rounded-2xl border border-hairline bg-well p-6 text-center text-xs text-muted">
          Loading assistant connection request…
        </div>
      </FullReviewScaffold>
    );
  }

  if (loadError || !session) {
    return (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title="Connection link unavailable"
        accountAddress={identity.c_address}
        onBack={() => router.push("/agents")}
        footer={
          <Link
            href="/agents"
            className="inline-flex h-11 w-full items-center justify-center rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Back to AI Assistants
          </Link>
        }
      >
        <ReviewErrorBox>{loadError ?? "Pairing session not found."}</ReviewErrorBox>
      </FullReviewScaffold>
    );
  }

  const codeMismatch =
    Boolean(urlCode) && urlCode.toUpperCase() !== session.user_code.toUpperCase();
  const isPending = session.status === "PENDING";
  const isApproved = session.status === "APPROVED" || session.status === "CLAIMED";
  const hasProposeScope =
    scopes.includes("propose:transfer") || scopes.includes("propose:contract_call");

  const toggleScope = (scope: TokenScope) => {
    clearError("scopes");
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleApprove = async () => {
    if (busy || !isPending) return;
    const nextErrors: FieldErrors<"perTx" | "daily" | "scopes"> = {};

    let perTxStroops: bigint | null = null;
    try {
      perTxStroops = parseUnits7ToStroops(perTxXlm);
    } catch (err) {
      nextErrors.perTx = formatActionableError(err);
    }

    let dailyStroops: bigint | null = null;
    try {
      dailyStroops = parseUnits7ToStroops(dailyXlm);
    } catch (err) {
      nextErrors.daily = formatActionableError(err);
    }

    if (perTxStroops !== null && dailyStroops !== null && perTxStroops > dailyStroops) {
      nextErrors.perTx = "Max per request cannot be higher than the daily limit.";
    }

    if (scopes.length === 0) {
      nextErrors.scopes = "Select at least one permission before connecting.";
    }

    if (Object.keys(nextErrors).length > 0 || perTxStroops === null || dailyStroops === null) {
      setErrors(nextErrors);
      if (detailsRef.current) {
        detailsRef.current.open = true;
      }
      focusFirstInvalidField(["perTx", "daily", "scopes"], nextErrors, {
        perTx: perTxRef,
        daily: dailyRef,
        scopes: firstScopeRef,
      });
      return;
    }

    clearAllErrors();

    setBusy(true);
    try {
      const res = await turqApi.approvePairing(
        session.pairing_id,
        {
          c_address: identity.c_address,
          label: label.trim() || session.client_name,
          scopes,
          per_tx_limit_stroops: perTxStroops.toString(),
          daily_limit_stroops: dailyStroops.toString(),
          allowed_recipients: [],
          allowed_contracts: [],
          ttl_seconds: ttlSeconds,
        },
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      setSession(res.pairing);
      announceNotice("success", `Connected "${res.token.label}".`);
      await refreshWalletState();
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (busy || !isPending) return;
    setBusy(true);
    try {
      const updated = await turqApi.rejectPairing(
        session.pairing_id,
        "Declined by wallet owner",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      setSession(updated);
      announceNotice("info", "Connection request declined.");
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FullReviewScaffold
      headerLabel="Sign in with Turq"
      title={`${session.client_name} wants to connect to your wallet`}
      subtitle="Choose permissions and spending limits below before authorizing access."
      accountAddress={identity.c_address}
      onBack={() => router.push("/agents")}
      backLabel="Back to AI Assistants"
      backDisabled={busy}
      footer={
        isPending ? (
          <ReviewTwoButtonFooter
            cancelLabel="Cancel"
            onCancel={() => void handleReject()}
            confirmLabel={busy ? "Signing…" : "Allow & Sign In"}
            onConfirm={() => void handleApprove()}
            cancelDisabled={busy}
            confirmDisabled={busy}
            cancelTestId="pair-reject-btn"
            confirmTestId="pair-approve-btn"
          />
        ) : (
          <Link
            href="/agents"
            className="inline-flex h-11 w-full items-center justify-center rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high"
          >
            Go to AI Assistants
          </Link>
        )
      }
    >
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-hairline bg-well px-4 py-3 text-xs">
        <span className="text-muted">Confirmation code</span>
        <span
          data-testid="pair-user-code"
          translate="no"
          className="rounded-lg border border-hairline bg-card px-2.5 py-1 font-mono text-xs font-semibold tracking-wider text-primary"
        >
          {session.user_code}
        </span>
      </div>

      {codeMismatch && (
        <ReviewWarningBox title="Confirmation code mismatch">
          This link included code <code className="font-mono">{urlCode}</code>, which differs from{" "}
          <code className="font-mono">{session.user_code}</code>. Only continue if you started this pairing yourself.
        </ReviewWarningBox>
      )}

      <div className="space-y-2">
        <p className="px-1 text-xs font-medium text-muted">Permissions requested</p>
        <div className="divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline bg-well">
          <div className="flex items-start gap-3 p-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
              <Eye className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">See your balances and activity</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Read-only access to token balances, audit checks, and transaction status.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">
                {hasProposeScope ? "Propose actions for your approval" : "Read-only assistant session"}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                {hasProposeScope
                  ? "Any transfer or app action waits for your explicit ML-DSA-65 signature."
                  : "This assistant can inspect state but cannot propose outgoing transactions."}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
              <Lock className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">Your recovery words stay private</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Your 24-word seed phrase and ML-DSA-65 private key never leave this browser.
              </p>
            </div>
          </div>
        </div>
      </div>

      <details
        ref={detailsRef}
        className="group w-full min-w-0 overflow-hidden rounded-2xl border border-hairline bg-well"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container [&::-webkit-details-marker]:hidden">
          <span>View Details &amp; Limits</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="space-y-4 border-t border-hairline px-4 py-4 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">Daily Limit</span>
              <span className="font-mono font-semibold tabular-nums text-ink">
                {dailyXlm || "0"} XLM
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">Per-request Limit</span>
              <span className="font-mono font-semibold tabular-nums text-ink">
                {perTxXlm || "0"} XLM
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">Network</span>
              <span className="font-medium text-ink">Stellar Testnet</span>
            </div>
          </div>

          {isPending && (
            <div className="space-y-3 border-t border-hairline pt-3">
              <div>
                <label htmlFor="pair-label-input" className="block text-[11px] font-medium text-ink">
                  Assistant label
                </label>
                <input
                  id="pair-label-input"
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-input-border bg-card px-3 py-2 text-xs text-ink"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <FormField
                  id="pair-pertx-input"
                  label="Max per request (XLM)"
                  labelClassName="block text-[11px] font-medium text-ink"
                  error={errors.perTx}
                >
                  {(fieldProps) => (
                    <input
                      {...fieldProps}
                      ref={perTxRef}
                      type="text"
                      inputMode="decimal"
                      value={perTxXlm}
                      onChange={(e) => {
                        setPerTxXlm(e.target.value);
                        clearError("perTx");
                      }}
                      className={`mt-1 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs tabular-nums text-ink ${
                        errors.perTx ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>
                <FormField
                  id="pair-daily-input"
                  label="Daily limit (XLM)"
                  labelClassName="block text-[11px] font-medium text-ink"
                  error={errors.daily}
                >
                  {(fieldProps) => (
                    <input
                      {...fieldProps}
                      ref={dailyRef}
                      type="text"
                      inputMode="decimal"
                      value={dailyXlm}
                      onChange={(e) => {
                        setDailyXlm(e.target.value);
                        clearError("daily");
                      }}
                      className={`mt-1 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs tabular-nums text-ink ${
                        errors.daily ? "border-danger" : "border-input-border"
                      }`}
                    />
                  )}
                </FormField>
              </div>

              <fieldset className="min-w-0 border-0 p-0">
                <legend className="mb-1.5 block text-[11px] font-medium text-ink">
                  Expires after
                </legend>
                <div className="flex flex-wrap gap-1.5">
                  {EXPIRATION_OPTIONS.map((opt) => {
                    const active = ttlSeconds === opt.seconds;
                    return (
                      <label
                        key={opt.seconds}
                        className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold transition-colors duration-150 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary ${
                          active
                            ? "bg-tab-active text-ink"
                            : "border border-hairline bg-card text-muted hover:text-ink"
                        }`}
                      >
                        <input
                          type="radio"
                          name={expirationGroupName}
                          value={opt.seconds}
                          checked={active}
                          onChange={() => setTtlSeconds(opt.seconds)}
                          className="sr-only"
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <FieldsetGroup
                legend="Granted scopes"
                legendClassName="block text-[11px] font-medium text-ink"
                contentClassName="mt-1.5 flex flex-wrap gap-1.5"
                error={errors.scopes}
              >
                {ALL_SCOPES.map((item, idx) => (
                  <label
                    key={item.scope}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-card px-2.5 py-1 text-[11px] text-ink"
                  >
                    <input
                      ref={idx === 0 ? firstScopeRef : undefined}
                      type="checkbox"
                      checked={scopes.includes(item.scope)}
                      onChange={() => toggleScope(item.scope)}
                      className="h-3 w-3 accent-[var(--primary)]"
                    />
                    {item.label}
                  </label>
                ))}
              </FieldsetGroup>
            </div>
          )}
        </div>
      </details>

      {isApproved && (
        <StatusBanner
          tone="status"
          data-testid="pair-approved-banner"
          className="flex items-start gap-2.5 rounded-2xl border border-success/35 bg-secondary-container p-4 text-xs text-on-secondary-container"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <p className="font-semibold">Connected! You can return to {session.client_name}.</p>
            <p className="text-[11px] opacity-90">
              {session.status === "CLAIMED"
                ? "Your assistant has retrieved its scoped connection key."
                : "Your assistant is picking up its scoped connection key now."}
            </p>
          </div>
        </StatusBanner>
      )}

      {session.status === "REJECTED" && (
        <StatusBanner
          tone="status"
          data-testid="pair-rejected-banner"
          className="flex items-start gap-2.5 rounded-2xl border border-caution/35 bg-well p-4 text-xs text-caution"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Connection declined. Nothing was authorized.</span>
        </StatusBanner>
      )}

      {session.status === "EXPIRED" && (
        <ReviewErrorBox title="Connection link expired">
          Ask {session.client_name} to start a fresh Turq pairing session.
        </ReviewErrorBox>
      )}
    </FullReviewScaffold>
  );
}
