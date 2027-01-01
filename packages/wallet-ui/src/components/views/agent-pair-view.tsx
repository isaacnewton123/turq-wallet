"use client";

import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveAnnouncer } from "../../context/live-announcer";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../../context/wallet-context";
import {
  formatExpirationLabel,
  toggleAgentScope,
  validateAgentPolicy,
  type AgentPolicyField,
} from "../../lib/agent-policy";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import type { PairingSessionPublic, PairingStatus, TokenScope } from "../../types";
import { AgentPolicyFields } from "../agent-policy-fields";
import { AssistantPolicySummary } from "../assistant-policy-summary";
import { fluidButtonClassName } from "../fluid-button";
import { focusFirstInvalidField, useFormErrors } from "../form-field";
import { FullReviewGateScaffold, FullReviewScaffold } from "../full-approval-screen";
import { ReviewErrorBox, ReviewTwoButtonFooter, ReviewWarningBox } from "../review-card";
import { StatusBanner } from "../status-banner";
import { StatusMessage } from "../status-message";
import { TechDetails } from "../tech-details";

export interface AgentPairHeaderCopy {
  title: string;
  subtitle: string;
  policyHeading: string;
}

export function getAgentPairHeaderCopy(
  status: PairingStatus,
  clientName: string,
): AgentPairHeaderCopy {
  switch (status) {
    case "PENDING":
      return {
        title: `${clientName} wants to connect to your wallet`,
        subtitle: "Choose permissions and spending limits below before authorizing access.",
        policyHeading: "Permissions requested",
      };
    case "APPROVED":
      return {
        title: "AI assistant connected",
        subtitle: `${clientName} is authorized and picking up its scoped connection key.`,
        policyHeading: "Permissions granted",
      };
    case "CLAIMED":
      return {
        title: "Connection complete",
        subtitle: `${clientName} has retrieved its scoped connection key and can use your wallet within these limits.`,
        policyHeading: "Active permissions",
      };
    case "REJECTED":
      return {
        title: "Connection declined",
        subtitle: `You declined ${clientName}'s request. Nothing was authorized.`,
        policyHeading: "Requested permissions (not granted)",
      };
    case "EXPIRED":
      return {
        title: "Connection link expired",
        subtitle: `This pairing link for ${clientName} expired before it was authorized.`,
        policyHeading: "Expired request permissions (not granted)",
      };
  }
}

export function AgentPairView() {
  const navigation = usePlatformNavigation();
  const { services } = usePlatformServices();
  const pairingId =
    navigation.params?.pairingId?.trim() || navigation.searchParams.get("id")?.trim() || "";
  const urlCode = navigation.searchParams.get("code")?.trim() ?? "";

  const Link = navigation.Link;
  const { status, identity } = useWalletAuth();
  const { refreshWalletState, announceNotice } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();

  const [session, setSession] = useState<PairingSessionPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>([]);
  const [perTxXlm, setPerTxXlm] = useState("25");
  const [dailyXlm, setDailyXlm] = useState("100");
  const [perTxDirty, setPerTxDirty] = useState(false);
  const [dailyDirty, setDailyDirty] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState<number>(86_400);

  const { errors, setError, setErrors, clearError, clearAllErrors } =
    useFormErrors<AgentPolicyField>();
  const perTxRef = useRef<HTMLInputElement>(null);
  const dailyRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLInputElement>(null);
  const lastAnnouncedStatusKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pairingId) {
      return;
    }
    const controller = new AbortController();
    void services.api
      .getPairingSession(pairingId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setSession(res);
        setLabel(res.client_name);
        setScopes(res.requested_scopes);
        setPerTxXlm(services.stroops.formatStroopsExact(res.requested_per_tx_limit_stroops));
        setDailyXlm(services.stroops.formatStroopsExact(res.requested_daily_limit_stroops));
        setTtlSeconds(res.requested_ttl_seconds);
        setLoadError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        const message = services.formatActionableError(err);
        setLoadError(message);
        announceLive("assertive", message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [announceLive, pairingId, services]);

  const isUnlocked = status === "unlocked" && Boolean(identity);
  const effectiveLoading = isUnlocked && Boolean(pairingId) && loading;
  const effectiveLoadError = pairingId ? loadError : "Missing pairing session ID.";

  const pairingStatusKey =
    isUnlocked && !effectiveLoading && !effectiveLoadError && session
      ? `${session.pairing_id}:${session.status}`
      : null;

  useEffect(() => {
    if (!pairingStatusKey || !session) {
      lastAnnouncedStatusKeyRef.current = null;
      return;
    }
    if (lastAnnouncedStatusKeyRef.current === pairingStatusKey) return;

    if (session.status === "APPROVED" || session.status === "CLAIMED") {
      lastAnnouncedStatusKeyRef.current = pairingStatusKey;
      const detail =
        session.status === "CLAIMED"
          ? "Your assistant has retrieved its scoped connection key."
          : "Your assistant is picking up its scoped connection key now.";
      announceLive("polite", `Connected! You can return to ${session.client_name}. ${detail}`);
    } else if (session.status === "REJECTED") {
      lastAnnouncedStatusKeyRef.current = pairingStatusKey;
      announceLive("polite", "Connection declined. Nothing was authorized.");
    } else if (session.status === "EXPIRED") {
      lastAnnouncedStatusKeyRef.current = pairingStatusKey;
      announceLive(
        "assertive",
        `Connection link expired. Ask ${session.client_name} to start a fresh Turq pairing session.`,
      );
    } else {
      lastAnnouncedStatusKeyRef.current = null;
    }
  }, [announceLive, pairingStatusKey, session]);

  let view: ReactNode;

  if (!isUnlocked || !identity) {
    view = (
      <FullReviewGateScaffold
        status={status}
        headerLabel="Sign in with Turq"
        lockedTitle="Unlock to connect AI Assistant"
        noVaultSubtitle="Create or import a Turq wallet before connecting AI Assistants."
        lockedSubtitle="Unlock your wallet to review and approve this AI Assistant connection."
        loadingText="Loading pairing request…"
      />
    );
  } else if (effectiveLoading) {
    view = (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title="Loading request…"
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
      >
        <div
          aria-hidden="true"
          className="rounded-2xl border border-hairline bg-well p-5 text-center text-xs text-muted @sm/wallet:p-6"
        >
          Loading assistant connection request…
        </div>
      </FullReviewScaffold>
    );
  } else if (effectiveLoadError || !session) {
    view = (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title="Connection link unavailable"
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
        footer={
          <Link
            href="/agents"
            className={fluidButtonClassName(
              "lg-to-xl",
              "w-full rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high",
            )}
          >
            Back to AI Assistants
          </Link>
        }
      >
        <ReviewErrorBox live={false}>
          {effectiveLoadError ?? "Pairing session not found."}
        </ReviewErrorBox>
      </FullReviewScaffold>
    );
  } else {
    const codeMismatch =
      Boolean(urlCode) && urlCode.toUpperCase() !== session.user_code.toUpperCase();
    const isPending = session.status === "PENDING";
    const isApproved = session.status === "APPROVED" || session.status === "CLAIMED";
    const headerCopy = getAgentPairHeaderCopy(session.status, session.client_name);

    const handleToggleScope = (scope: TokenScope) => {
      clearError("scopes");
      setScopes((prev) => toggleAgentScope(prev, scope));
    };

    const handleApprove = async () => {
      if (busy || !isPending) return;

      const policy = validateAgentPolicy({
        perTxXlm,
        dailyXlm,
        scopes,
        parseUnits7ToStroops: services.stroops.parseUserAmountToStroops,
        formatError: services.formatActionableError,
        emptyScopesError: "Select at least one permission before connecting.",
      });

      if (!policy.ok) {
        setErrors(policy.errors);
        focusFirstInvalidField(["perTx", "daily", "scopes"], policy.errors, {
          perTx: perTxRef,
          daily: dailyRef,
          scopes: firstScopeRef,
        });
        return;
      }

      const { perTxStroops, dailyStroops } = policy;

      clearAllErrors();

      setBusy(true);
      try {
        const res = await services.api.approvePairing(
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
          (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
        );
        setSession(res.pairing);
        announceNotice("success", `Connected "${res.token.label}".`);
        await refreshWalletState();
      } catch (err) {
        announceNotice("error", services.formatActionableError(err));
      } finally {
        setBusy(false);
      }
    };

    const handleReject = async () => {
      if (busy || !isPending) return;
      setBusy(true);
      try {
        const updated = await services.api.rejectPairing(
          session.pairing_id,
          "Declined by wallet owner",
          (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
        );
        setSession(updated);
        announceNotice("info", "Connection request declined.");
      } catch (err) {
        announceNotice("error", services.formatActionableError(err));
      } finally {
        setBusy(false);
      }
    };

    view = (
      <FullReviewScaffold
        headerLabel="Sign in with Turq"
        title={headerCopy.title}
        subtitle={headerCopy.subtitle}
        accountAddress={identity.c_address}
        onBack={() => navigation.push("/agents")}
        backLabel="Back to AI Assistants"
        backDisabled={busy}
        footer={
          isPending ? (
            <ReviewTwoButtonFooter
              cancelLabel="Cancel"
              onCancel={() => void handleReject()}
              confirmLabel={busy ? "Signing…" : "Allow & Sign In"}
              confirmForm="agent-pair-form"
              cancelDisabled={busy}
              confirmDisabled={busy}
              cancelTestId="pair-reject-btn"
              confirmTestId="pair-approve-btn"
            />
          ) : (
            <Link
              href="/agents"
              className={fluidButtonClassName(
                "lg-to-xl",
                "w-full rounded-full bg-well px-5 text-xs font-semibold text-ink hover:bg-container-high",
              )}
            >
              Go to AI Assistants
            </Link>
          )
        }
      >
        {isApproved && (
          <StatusBanner
            tone="status"
            live={false}
            data-testid="pair-approved-banner"
            className="flex items-start gap-2 rounded-2xl border border-success/35 bg-secondary-container p-3.5 text-xs text-on-secondary-container @sm/wallet:gap-2.5 @sm/wallet:p-4"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5 @sm/wallet:space-y-1">
              <p className="font-semibold">Connected! You can return to {session.client_name}.</p>
              <p className="text-caption opacity-90">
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
            live={false}
            data-testid="pair-rejected-banner"
            className="flex items-start gap-2.5 rounded-2xl border border-caution/35 bg-well p-3.5 text-xs text-caution @sm/wallet:p-4"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Connection declined. Nothing was authorized.</span>
          </StatusBanner>
        )}

        {session.status === "EXPIRED" && (
          <ReviewErrorBox title="Connection link expired" live={false} testId="pair-expired-banner">
            Ask {session.client_name} to start a fresh Turq pairing session.
          </ReviewErrorBox>
        )}

        <div className="flex items-center justify-between gap-3 rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs @sm/wallet:px-4 @sm/wallet:py-3">
          <span className="text-muted">Confirmation code</span>
          <span
            data-testid="pair-user-code"
            translate="no"
            className="rounded-lg border border-hairline bg-card px-2 py-0.5 font-mono text-xs font-semibold tracking-wider text-primary @sm/wallet:px-2.5 @sm/wallet:py-1"
          >
            {session.user_code}
          </span>
        </div>

        {codeMismatch && (
          <ReviewWarningBox title="Confirmation code mismatch">
            This link included code{" "}
            <code className="font-mono" translate="no">
              {urlCode}
            </code>
            , which differs from{" "}
            <code className="font-mono" translate="no">
              {session.user_code}
            </code>
            . Only continue if you started this pairing yourself.
          </ReviewWarningBox>
        )}

        <AssistantPolicySummary
          heading={headerCopy.policyHeading}
          scopes={scopes}
          dailyLimit={`${dailyXlm || "0"} XLM`}
          perTxLimit={`${perTxXlm || "0"} XLM`}
          expiresAt={formatExpirationLabel(ttlSeconds)}
          showPrivateKeyNote
          testId="pair-policy-summary"
        />

        {isPending && (
          <form
            id="agent-pair-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleApprove();
            }}
            className="space-y-3 rounded-2xl border border-hairline bg-well p-3.5 text-xs @sm/wallet:space-y-4 @sm/wallet:p-4"
          >
            <div>
              <label htmlFor="pair-label-input" className="block text-caption font-medium text-ink">
                AI Assistant label
              </label>
              <input
                id="pair-label-input"
                name="label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                {...NON_PROSE_INPUT_PROPS}
                enterKeyHint="next"
                className="mt-1 w-full rounded-xl border border-input-border bg-card px-3 py-2 text-xs text-ink"
              />
            </div>

            <AgentPolicyFields
              density="compact"
              sectionOrder="expiration-first"
              perTxId="pair-pertx-input"
              dailyId="pair-daily-input"
              perTxLabel="Max per request (XLM)"
              dailyLabel="Daily limit (XLM)"
              dailyEnterKeyHint="done"
              expirationLegend="Expires after"
              scopesLegend="Permissions"
              scopeIdPrefix="pair-scope"
              perTxXlm={perTxXlm}
              onPerTxXlmChange={(value) => {
                setPerTxXlm(value);
                setPerTxDirty(true);
                clearError("perTx");
              }}
              onPerTxXlmBlur={() => {
                if (!perTxDirty) return;
                const policy = validateAgentPolicy({
                  perTxXlm,
                  dailyXlm,
                  scopes,
                  parseUnits7ToStroops: services.stroops.parseUserAmountToStroops,
                  formatError: services.formatActionableError,
                });
                if (policy.errors.perTx) {
                  setError("perTx", policy.errors.perTx);
                } else {
                  clearError("perTx");
                }
              }}
              dailyXlm={dailyXlm}
              onDailyXlmChange={(value) => {
                setDailyXlm(value);
                setDailyDirty(true);
                clearError("daily");
              }}
              onDailyXlmBlur={() => {
                if (!dailyDirty) return;
                const policy = validateAgentPolicy({
                  perTxXlm,
                  dailyXlm,
                  scopes,
                  parseUnits7ToStroops: services.stroops.parseUserAmountToStroops,
                  formatError: services.formatActionableError,
                });
                if (policy.errors.daily) {
                  setError("daily", policy.errors.daily);
                } else {
                  clearError("daily");
                }
              }}
              ttlSeconds={ttlSeconds}
              onTtlSecondsChange={setTtlSeconds}
              scopes={scopes}
              onToggleScope={handleToggleScope}
              errors={errors}
              perTxRef={perTxRef}
              dailyRef={dailyRef}
              firstScopeRef={firstScopeRef}
            />
          </form>
        )}

        <TechDetails label="Connection details">
          <dl className="m-0 space-y-1.5 @sm/wallet:space-y-2">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Network</dt>
              <dd className="m-0 font-medium text-ink">Stellar Testnet</dd>
            </div>
          </dl>
        </TechDetails>
      </FullReviewScaffold>
    );
  }

  return (
    <>
      <StatusMessage className="sr-only">
        {effectiveLoading ? "Loading assistant connection request…" : null}
      </StatusMessage>
      {view}
    </>
  );
}
