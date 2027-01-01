"use client";

import { buildOneLineAgentPrompt } from "@turq/wallet-core/agent-setup-prompt";
import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import {
  AlertTriangle,
  Bot,
  ExternalLink,
  KeyRound,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { usePlatformNavigation, usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { useRovingTablist } from "../../lib/a11y-controls";
import {
  ALL_SCOPES,
  resolveTokenLifecycleStatus,
  toggleAgentScope,
  validateAgentPolicy,
} from "../../lib/agent-policy";
import { restoreFocus } from "../../lib/dialog-focus";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useCopyToClipboard } from "../../lib/use-copy-to-clipboard";
import { useFocusTransition } from "../../lib/use-focus-transition";
import type {
  CreateTokenResponse,
  ScopedTokenSummary,
  TokenLifecycleStatus,
  TokenScope,
} from "../../types";
import { AccessibleDialog } from "../accessible-dialog";
import { AgentPolicyFields } from "../agent-policy-fields";
import { AgentSetupCard } from "../agent-setup-card";
import { isZeroValueContractCall, resolveAssistantRequesterLabel } from "../approval-review-shell";
import { AssistantPolicySummary } from "../assistant-policy-summary";
import { CopyButton } from "../copy-button";
import { fluidButtonClassName } from "../fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors, type FieldErrors } from "../form-field";
import { ScrollableRegion } from "../scrollable-region";
import { SegmentedControl } from "../segmented-control";
import { TechDetails } from "../tech-details";

const EAGER_LIST_ROW_COUNT = 8;

type AgentsTab = "requests" | "connected" | "new";
const AGENTS_TABS: readonly AgentsTab[] = ["requests", "connected", "new"];
type TokenStatusFilter = "active" | "disconnected";
type SnippetTab = "http" | "stdio" | "cli";

let cachedShortDateFormatter: Intl.DateTimeFormat | null = null;

function getShortDateFormatter(): Intl.DateTimeFormat {
  if (!cachedShortDateFormatter) {
    cachedShortDateFormatter = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }
  return cachedShortDateFormatter;
}

export function formatShortDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return getShortDateFormatter().format(date);
}

function tokenStatusBadgeProps(status: TokenLifecycleStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "active":
      return { label: "Connected", className: "text-success" };
    case "expired":
      return { label: "Expired", className: "text-muted" };
    case "revoked":
      return { label: "Disconnected", className: "text-danger" };
  }
}

export function AgentsView() {
  const navigation = usePlatformNavigation();
  const { extension, services } = usePlatformServices();
  const Link = navigation.Link;
  const { identity } = useWalletAuth();
  const { accountInfo, approvals } = useWalletData();
  const { openFreezeModal, refreshWalletState, announceNotice } = useWalletActions();

  const rawTab = navigation.searchParams.get("tab");
  const activeTab: AgentsTab =
    rawTab === "connected" || rawTab === "new" || rawTab === "requests" ? rawTab : "requests";
  const [issuedToken, setIssuedToken] = useState<CreateTokenResponse | null>(null);

  const switchTab = useCallback(
    (next: AgentsTab) => {
      if (next !== "new") {
        setIssuedToken(null);
      }
      navigation.replace(next === "requests" ? "/agents" : `/agents?tab=${next}`);
    },
    [navigation],
  );

  const sectionTabs = useRovingTablist({
    items: AGENTS_TABS,
    value: activeTab,
    onChange: switchTab,
    idPrefix: "agents-sections",
  });

  // Create scoped token form state
  const [label, setLabel] = useState("Claude Desktop");
  const [scopes, setScopes] = useState<TokenScope[]>(ALL_SCOPES.map((s) => s.scope));
  const [perTxXlm, setPerTxXlm] = useState("25");
  const [dailyXlm, setDailyXlm] = useState("100");
  const [perTxDirty, setPerTxDirty] = useState(false);
  const [dailyDirty, setDailyDirty] = useState(false);
  const [allowedRecipientsText, setAllowedRecipientsText] = useState("");
  const [allowedContractsText, setAllowedContractsText] = useState("");
  const [ttlSeconds, setTtlSeconds] = useState<number>(86_400);
  const [createBusy, setCreateBusy] = useState(false);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("http");
  const [tokenFilter, setTokenFilter] = useState<TokenStatusFilter>("active");
  const [inspectedTokenId, setInspectedTokenId] = useState<string | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const copyState = useCopyToClipboard<"one_line_prompt" | "raw_token" | "snippet">({
    onSuccess: (tag) => {
      announceNotice(
        "success",
        tag === "raw_token"
          ? "Connection key copied."
          : tag === "one_line_prompt"
            ? "AI Assistant setup prompt copied."
            : "Configuration snippet copied.",
        { durationMs: 2400 },
      );
    },
    onError: (_error, tag) => {
      announceNotice(
        "error",
        tag === "raw_token"
          ? "Could not copy connection key. Select and copy it manually."
          : tag === "one_line_prompt"
            ? "Could not copy setup prompt. Select and copy it manually."
            : "Could not copy configuration snippet. Select and copy it manually.",
      );
    },
  });

  const { errors, setError, setErrors, clearError, clearAllErrors } = useFormErrors<
    "label" | "perTx" | "daily" | "scopes" | "recipients" | "contracts"
  >();
  const labelRef = useRef<HTMLInputElement>(null);
  const perTxRef = useRef<HTMLInputElement>(null);
  const dailyRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLInputElement>(null);
  const recipientsRef = useRef<HTMLInputElement>(null);
  const contractsRef = useRef<HTMLInputElement>(null);
  const restrictionsDetailsRef = useRef<HTMLDetailsElement>(null);
  const oneLineSetupHeadingRef = useRef<HTMLHeadingElement>(null);
  const refreshTokensBtnRef = useRef<HTMLButtonElement>(null);
  const manageBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const disconnectBtnRef = useRef<HTMLButtonElement>(null);
  const cancelDisconnectRef = useRef<HTMLButtonElement>(null);
  const pendingRevokeFocusRef = useRef<{
    tokenId: string;
    activeIndex: number;
    triggerEl: HTMLButtonElement | null;
  } | null>(null);

  const { arm: armNewTabFocus } = useFocusTransition({
    transitionKey: activeTab,
    requireArmed: true,
    enabled: activeTab === "new",
    resolveTarget: () => oneLineSetupHeadingRef.current,
  });

  const handleConnectAssistantFromEmptyState = useCallback(() => {
    armNewTabFocus();
    switchTab("new");
  }, [armNewTabFocus, switchTab]);

  const oneLinePrompt = buildOneLineAgentPrompt(services.runtime.getWebAppUrl());

  // Connected assistants list state
  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);

  const cAddress = identity?.c_address;

  const loadTokens = useCallback(async (): Promise<boolean> => {
    if (!cAddress) return false;
    setTokensLoading(true);
    try {
      const list = await services.api.listTokens(cAddress, (m, p, b) =>
        services.cryptoWorker.signAdminProof(m, p, b),
      );
      setTokens(list);
      return true;
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
      return false;
    } finally {
      setTokensLoading(false);
    }
  }, [announceNotice, cAddress, services]);

  useEffect(() => {
    if (!cAddress) return;
    const controller = new AbortController();
    void services.api
      .listTokens(
        cAddress,
        (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
        controller.signal,
      )
      .then((list) => {
        if (!controller.signal.aborted) {
          setTokens(list);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        announceNotice("error", services.formatActionableError(err));
      });
    return () => {
      controller.abort();
    };
  }, [announceNotice, cAddress, services]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === "PENDING_APPROVAL"),
    [approvals],
  );
  const historyApprovals = useMemo(
    () => approvals.filter((a) => a.status !== "PENDING_APPROVAL"),
    [approvals],
  );
  const activeTokens = useMemo(
    () => tokens.filter((t) => resolveTokenLifecycleStatus(t) === "active"),
    [tokens],
  );
  const tokenLabelById = useMemo(() => new Map(tokens.map((t) => [t.token_id, t.label])), [tokens]);
  const disconnectedTokens = useMemo(() => {
    const list: ScopedTokenSummary[] = [];
    for (const t of tokens) {
      if (resolveTokenLifecycleStatus(t) !== "active") list.push(t);
    }
    return list;
  }, [tokens]);
  const activeTokensCount = activeTokens.length;
  const visibleTokens = tokenFilter === "active" ? activeTokens : disconnectedTokens;
  const inspectedToken = useMemo(
    () => (inspectedTokenId ? (tokens.find((t) => t.token_id === inspectedTokenId) ?? null) : null),
    [inspectedTokenId, tokens],
  );

  const { arm: armDisconnectConfirmFocus } = useFocusTransition({
    transitionKey: confirmingDisconnect,
    requireArmed: true,
    resolveTarget: (confirming) =>
      confirming ? cancelDisconnectRef.current : disconnectBtnRef.current,
  });

  useEffect(() => {
    const pending = pendingRevokeFocusRef.current;
    if (!pending || tokensLoading || typeof document === "undefined") {
      return;
    }
    if (activeTokens.some((t) => t.token_id === pending.tokenId)) {
      return;
    }
    pendingRevokeFocusRef.current = null;
    if (activeTab !== "connected") {
      return;
    }
    const active = document.activeElement;
    const focusWasLostOrInTrigger =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      !active.isConnected ||
      (pending.triggerEl !== null && pending.triggerEl.contains(active));
    if (!focusWasLostOrInTrigger) {
      return;
    }
    const nextToken = activeTokens[pending.activeIndex] ?? activeTokens[pending.activeIndex - 1];
    const target =
      (nextToken ? (manageBtnRefs.current.get(nextToken.token_id) ?? null) : null) ??
      refreshTokensBtnRef.current;
    restoreFocus(target, document);
  }, [activeTab, activeTokens, tokensLoading]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;

  const handleToggleScope = (scope: TokenScope) => {
    clearError("scopes");
    setScopes((prev) => toggleAgentScope(prev, scope));
  };

  const handleOpenInspector = (tokenId: string) => {
    setConfirmingDisconnect(false);
    setInspectedTokenId(tokenId);
  };

  const handleCloseInspector = () => {
    setConfirmingDisconnect(false);
    setInspectedTokenId(null);
  };

  const handleConfirmDisconnect = (tok: ScopedTokenSummary) => {
    const triggerEl = manageBtnRefs.current.get(tok.token_id) ?? null;
    handleCloseInspector();
    void handleRevokeToken(tok, triggerEl);
  };

  const handleCreateToken = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (createBusy) return;

    const policy = validateAgentPolicy({
      perTxXlm,
      dailyXlm,
      scopes,
      parseUnits7ToStroops: services.stroops.parseUserAmountToStroops,
      formatError: services.formatActionableError,
      emptyScopesError: "Select at least one permission for this assistant.",
    });

    const nextErrors: FieldErrors<
      "label" | "perTx" | "daily" | "scopes" | "recipients" | "contracts"
    > = {
      ...policy.errors,
    };

    const cleanLabel = label.trim();
    if (!cleanLabel) {
      nextErrors.label = "Enter a name for this assistant.";
    }

    const recipients = allowedRecipientsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const r of recipients) {
      if (!services.stroops.isValidRecipientAddress(r)) {
        nextErrors.recipients = `"${r}" is not a valid Stellar address.`;
        break;
      }
    }

    const contracts = allowedContractsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const c of contracts) {
      if (!services.stroops.isValidCAddress(c)) {
        nextErrors.contracts = `"${c}" is not a valid app contract address.`;
        break;
      }
    }

    if (Object.keys(nextErrors).length > 0 || !policy.ok) {
      setErrors(nextErrors);
      if ((nextErrors.recipients || nextErrors.contracts) && restrictionsDetailsRef.current) {
        restrictionsDetailsRef.current.open = true;
      }
      focusFirstInvalidField(
        ["label", "perTx", "daily", "scopes", "recipients", "contracts"],
        nextErrors,
        {
          label: labelRef,
          perTx: perTxRef,
          daily: dailyRef,
          scopes: firstScopeRef,
          recipients: recipientsRef,
          contracts: contractsRef,
        },
      );
      return;
    }

    const { perTxStroops, dailyStroops } = policy;

    clearAllErrors();

    setCreateBusy(true);
    try {
      const created = await services.api.createScopedToken(
        {
          c_address: identity.c_address,
          label: cleanLabel,
          scopes,
          per_tx_limit_stroops: perTxStroops.toString(),
          daily_limit_stroops: dailyStroops.toString(),
          allowed_recipients: recipients,
          allowed_contracts: contracts,
          ttl_seconds: ttlSeconds,
        },
        (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b),
      );
      setIssuedToken(created);
      announceNotice("success", `Connected "${created.token.label}".`);
      await loadTokens();
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    } finally {
      setCreateBusy(false);
    }
  };

  const handleRevokeToken = async (
    tok: ScopedTokenSummary,
    triggerEl: HTMLButtonElement | null,
  ) => {
    const activeIndex = activeTokens.findIndex((t) => t.token_id === tok.token_id);
    pendingRevokeFocusRef.current = {
      tokenId: tok.token_id,
      activeIndex: activeIndex >= 0 ? activeIndex : 0,
      triggerEl,
    };
    try {
      const res = await services.api.revokeToken(tok.token_id, (m, p, b) =>
        services.cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice(
        "info",
        `Disconnected "${tok.label}" and cancelled ${res.cancelled_approvals} waiting request(s).`,
      );
      const [reloaded] = await Promise.all([loadTokens(), refreshWalletState()]);
      if (!reloaded) {
        pendingRevokeFocusRef.current = null;
      }
    } catch (err) {
      pendingRevokeFocusRef.current = null;
      announceNotice("error", services.formatActionableError(err));
    }
  };

  const mcpHttpUrl = `${services.runtime.getTurqApiBaseUrl()}/mcp`;
  const rpcUrl = services.runtime.getStellarRpcUrl();
  const visibleIssuedToken = activeTab === "new" ? issuedToken : null;
  const activeBearer = visibleIssuedToken?.raw_token ?? "turq_tok_REPLACE_WITH_SCOPED_TOKEN";

  const httpConfigJson = JSON.stringify(
    {
      mcpServers: {
        "turq-wallet": {
          url: mcpHttpUrl,
          headers: {
            Authorization: `Bearer ${activeBearer}`,
          },
        },
      },
    },
    null,
    2,
  );

  const stdioConfigJson = JSON.stringify(
    {
      mcpServers: {
        "turq-wallet": {
          command: "cargo",
          args: ["run", "--quiet", "-p", "turq-server", "--", "--mcp-stdio"],
          env: {
            TURQ_AGENT_TOKEN: activeBearer,
            TURQ_DB_PATH: "./data/turq.db",
            STELLAR_RPC_URL: rpcUrl,
          },
        },
      },
    },
    null,
    2,
  );

  const cliCommand = `claude mcp add --transport http turq-wallet ${mcpHttpUrl} --header "Authorization: Bearer ${activeBearer}"`;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[680px] space-y-4 @sm/wallet:space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 @sm/wallet:gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink @sm/wallet:text-display-sm">
            AI Assistants
          </h1>
          <p className="mt-1 max-w-xl text-xs text-muted @sm/wallet:text-sm">
            Scoped access with daily limits. Nothing moves without your approval.
          </p>
        </div>

        <button
          type="button"
          onClick={openFreezeModal}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-opacity duration-150 hover:opacity-90 @sm/wallet:px-4 ${
            isFrozen ? "bg-primary text-on-primary" : "bg-danger-container text-on-danger-container"
          }`}
        >
          <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{isFrozen ? "Unpause wallet" : "Pause wallet"}</span>
        </button>
      </div>

      {/* Tabbed Sections */}
      <SegmentedControl
        variant="tabs"
        ariaLabel="AI Assistant sections"
        className="inline-flex max-w-full flex-nowrap gap-1 overflow-x-auto rounded-full p-1"
        itemClassName="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3.5 py-1.5 text-xs font-semibold @sm/wallet:px-4"
        items={[
          {
            value: "requests",
            dataTestId: "agents-tab-requests",
            active: activeTab === "requests",
            tabProps: sectionTabs.getTabProps("requests"),
            onSelect: () => switchTab("requests"),
            label: (
              <>
                <span>Requests</span>
                {pendingApprovals.length > 0 && (
                  <span className="turq-pill-badge-accent inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-2xs font-semibold tabular-nums text-on-primary">
                    {pendingApprovals.length}
                  </span>
                )}
              </>
            ),
          },
          {
            value: "connected",
            dataTestId: "agents-tab-connected",
            active: activeTab === "connected",
            tabProps: sectionTabs.getTabProps("connected"),
            onSelect: () => switchTab("connected"),
            label: (
              <>
                <span>Connected</span>
                <span className="turq-pill-badge rounded-full bg-well px-1.5 py-0.5 text-2xs tabular-nums text-muted">
                  {activeTokensCount}
                </span>
              </>
            ),
          },
          {
            value: "new",
            dataTestId: "agents-tab-connect",
            active: activeTab === "new",
            tabProps: sectionTabs.getTabProps("new"),
            onSelect: () => switchTab("new"),
            label: "Connect new",
          },
        ]}
      />

      <div className="min-w-0">
        {/* Tab 1: Requests (Pending + Past) */}
        <div
          {...sectionTabs.getTabPanelProps("requests", {
            hasFocusableContent:
              pendingApprovals.length > 0 ||
              activeTokensCount === 0 ||
              historyApprovals.some((item) => Boolean(item.tx_hash)),
          })}
        >
          <div className="min-w-0 space-y-4 @sm/wallet:space-y-6">
            <section
              data-testid="agent-pending-queue"
              className="surface-sheet min-w-0 space-y-4 p-4 @sm/wallet:p-6 @md/wallet:p-7"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-primary" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">
                    Waiting for your approval
                  </h2>
                </div>
                <span
                  data-testid="pending-approvals-count"
                  className="turq-pill-badge rounded-full bg-well px-3 py-1 text-xs font-semibold tabular-nums text-ink"
                >
                  {pendingApprovals.length} waiting
                </span>
              </div>

              {pendingApprovals.length === 0 ? (
                <div className="space-y-3 rounded-2xl bg-well p-4 text-center @sm/wallet:p-5">
                  <p className="text-xs leading-relaxed text-muted">
                    No pending requests right now. When a connected AI Assistant proposes a transfer
                    or app call, it appears here for your approval.
                  </p>
                  {activeTokensCount === 0 && (
                    <button
                      type="button"
                      onClick={handleConnectAssistantFromEmptyState}
                      className={fluidButtonClassName(
                        "md",
                        "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
                      )}
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      Connect an AI Assistant
                    </button>
                  )}
                </div>
              ) : (
                <ul
                  role="list"
                  className="list-none m-0 p-0 space-y-3"
                  data-testid="pending-approvals-list"
                >
                  {pendingApprovals.map((item) => {
                    const assetMeta = services.stroops.friendlyAssetMeta(item.asset_or_contract);
                    const assistantLabel = resolveAssistantRequesterLabel(
                      item.token_label,
                      item.token_id,
                      tokenLabelById.get(item.token_id),
                    );
                    const zeroValueContractCall = isZeroValueContractCall(
                      item.kind,
                      item.amount_stroops,
                    );
                    return (
                      <li
                        key={item.approval_id}
                        data-testid={`pending-approval-${item.approval_id}`}
                        className="min-w-0 space-y-3 overflow-clip rounded-2xl border border-caution/40 bg-well p-4"
                      >
                        <div className="flex min-w-0 flex-col gap-3 @sm/wallet:flex-row @sm/wallet:items-start @sm/wallet:justify-between">
                          <div className="min-w-0 flex-1">
                            <p
                              data-testid={`pending-approval-assistant-${item.approval_id}`}
                              className="text-caption font-medium text-primary wrap-anywhere"
                            >
                              {assistantLabel}
                            </p>
                            <p className="mt-0.5 text-sm font-semibold text-ink wrap-anywhere">
                              {item.summary}
                            </p>
                            {zeroValueContractCall ? (
                              <p
                                data-testid={`pending-approval-amount-${item.approval_id}`}
                                className="mt-1 text-xs text-muted"
                              >
                                App contract call · No direct transfer
                              </p>
                            ) : (
                              <p
                                data-testid={`pending-approval-amount-${item.approval_id}`}
                                className="mt-1 text-xs tabular-nums text-muted"
                              >
                                Amount: {services.stroops.formatFriendlyAmount(item.amount_stroops)}{" "}
                                {assetMeta.symbol}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            <Link
                              href={navigation.approvalHref(item.approval_id)}
                              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              Review &amp; Approve
                            </Link>
                          </div>
                        </div>

                        {item.risk_flags.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <AlertTriangle
                              className="h-3.5 w-3.5 text-caution"
                              aria-hidden="true"
                            />
                            {item.risk_flags.map((flag) => (
                              <span
                                key={flag}
                                className="rounded-full border border-caution/40 bg-card px-2.5 py-0.5 text-caption font-medium text-caution"
                              >
                                {services.stroops.friendlyRiskMeta(flag).title}
                              </span>
                            ))}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {historyApprovals.length > 0 && (
              <section className="surface-sheet min-w-0 space-y-3 p-4 @sm/wallet:p-6 @md/wallet:p-7">
                <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">
                  Past requests
                </h2>
                <ul role="list" className="list-none m-0 p-0 divide-y divide-hairline text-xs">
                  {historyApprovals.map((item, idx) => (
                    <li
                      key={item.approval_id}
                      data-testid={`history-approval-${item.approval_id}`}
                      className={`flex min-w-0 flex-col gap-2 py-3 first:pt-1 last:pb-1 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between${
                        idx >= EAGER_LIST_ROW_COUNT ? " turq-deferred-row" : ""
                      }`}
                    >
                      <span className="min-w-0 flex-1 font-medium text-ink wrap-anywhere">
                        {item.summary}
                      </span>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <span className="turq-pill-badge rounded-full bg-well px-2.5 py-0.5 text-caption font-medium text-ink">
                          {services.stroops.friendlyApprovalStatus(item.status)}
                        </span>
                        {item.tx_hash && (
                          <a
                            href={services.stroops.stellarLabTxUrl(item.tx_hash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          >
                            Receipt
                            <span className="sr-only"> for {item.summary}</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>

        {/* Tab 2: Connected Assistants */}
        <div
          {...sectionTabs.getTabPanelProps("connected", {
            hasFocusableContent: true,
          })}
        >
          <section className="surface-sheet space-y-4 p-4 @sm/wallet:p-6 @md/wallet:p-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">
                Connected assistants
              </h2>
              <button
                ref={refreshTokensBtnRef}
                type="button"
                onClick={() => void loadTokens()}
                disabled={tokensLoading}
                className="inline-flex items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${tokensLoading ? "motion-safe:animate-spin" : ""}`}
                  aria-hidden="true"
                />
                Refresh
              </button>
            </div>

            <SegmentedControl
              variant="toggle"
              ariaLabel="Filter assistants by status"
              className="inline-flex gap-1 rounded-full p-1"
              itemClassName="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold"
              items={[
                {
                  value: "active",
                  dataTestId: "connected-filter-active",
                  active: tokenFilter === "active",
                  onSelect: () => setTokenFilter("active"),
                  label: (
                    <>
                      <span>Active</span>
                      <span className="turq-pill-badge rounded-full bg-surface px-1.5 py-0.5 text-2xs tabular-nums text-muted">
                        {activeTokensCount}
                      </span>
                    </>
                  ),
                },
                {
                  value: "disconnected",
                  dataTestId: "connected-filter-disconnected",
                  active: tokenFilter === "disconnected",
                  onSelect: () => setTokenFilter("disconnected"),
                  label: (
                    <>
                      <span>Inactive</span>
                      <span className="turq-pill-badge rounded-full bg-surface px-1.5 py-0.5 text-2xs tabular-nums text-muted">
                        {disconnectedTokens.length}
                      </span>
                    </>
                  ),
                },
              ]}
            />

            {visibleTokens.length === 0 ? (
              <div className="space-y-3 rounded-2xl bg-well p-4 text-center @sm/wallet:p-5">
                {tokenFilter === "active" ? (
                  <>
                    <p className="text-xs text-muted">No active AI Assistants connected.</p>
                    {activeTokensCount === 0 && (
                      <button
                        type="button"
                        onClick={handleConnectAssistantFromEmptyState}
                        className={fluidButtonClassName(
                          "md",
                          "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
                        )}
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        Connect an AI Assistant
                      </button>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted">No inactive assistants.</p>
                )}
              </div>
            ) : (
              <ul
                role="list"
                className="list-none m-0 p-0 divide-y divide-hairline"
                data-testid="scoped-tokens-list"
              >
                {visibleTokens.map((tok, idx) => {
                  const dailyMax = BigInt(tok.daily_limit_stroops || "0");
                  const dailyUsed = BigInt(tok.daily_spent_or_pending_stroops || "0");
                  const pct =
                    dailyMax > 0n
                      ? Math.min(100, Number((dailyUsed * 100n + dailyMax / 2n) / dailyMax))
                      : 0;
                  const isDeferred = idx >= EAGER_LIST_ROW_COUNT;
                  const tokenStatus = resolveTokenLifecycleStatus(tok);
                  const statusBadge = tokenStatusBadgeProps(tokenStatus);
                  const formattedExpiry = formatShortDate(tok.expires_at);
                  const formattedRevoked = formatShortDate(tok.revoked_at);
                  return (
                    <li
                      key={tok.token_id}
                      data-testid={`token-row-${tok.token_id}`}
                      className={`space-y-2.5 py-4 text-xs first:pt-1 last:pb-1${
                        isDeferred ? " turq-deferred-row" : ""
                      }`}
                      style={
                        isDeferred
                          ? ({ "--turq-row-intrinsic-height": "104px" } as CSSProperties)
                          : undefined
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {tokenStatus === "active" && (
                              <span
                                className="turq-status-dot-accent h-2 w-2 rounded-full bg-accent"
                                aria-hidden="true"
                              />
                            )}
                            <span className="text-sm font-semibold text-ink">{tok.label}</span>
                            <span
                              className={`turq-pill-badge rounded-full bg-well px-2.5 py-0.5 text-caption font-medium ${statusBadge.className}`}
                            >
                              {statusBadge.label}
                            </span>
                          </div>
                          <p className="text-caption text-muted">
                            {tokenStatus === "revoked" ? (
                              tok.revoked_at && formattedRevoked ? (
                                <>
                                  Disconnected{" "}
                                  <time dateTime={tok.revoked_at}>{formattedRevoked}</time>
                                </>
                              ) : (
                                "Disconnected"
                              )
                            ) : tokenStatus === "expired" ? (
                              formattedExpiry ? (
                                <>
                                  Expired <time dateTime={tok.expires_at}>{formattedExpiry}</time>
                                </>
                              ) : (
                                "Expired"
                              )
                            ) : formattedExpiry ? (
                              <>
                                Expires <time dateTime={tok.expires_at}>{formattedExpiry}</time>
                              </>
                            ) : (
                              "Scoped access"
                            )}
                          </p>
                        </div>

                        <button
                          ref={(el) => {
                            if (el) {
                              manageBtnRefs.current.set(tok.token_id, el);
                            } else {
                              manageBtnRefs.current.delete(tok.token_id);
                            }
                          }}
                          type="button"
                          data-testid={`manage-token-${tok.token_id}`}
                          onClick={() => handleOpenInspector(tok.token_id)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                          Manage<span className="sr-only">{` ${tok.label}`}</span>
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex flex-wrap justify-between gap-2 text-muted">
                          <span>
                            Daily limit used:{" "}
                            <span className="tabular-nums">
                              {services.stroops.formatFriendlyAmount(
                                tok.daily_spent_or_pending_stroops,
                              )}{" "}
                              / {services.stroops.formatFriendlyAmount(tok.daily_limit_stroops)} XLM
                            </span>
                          </span>
                          <span className="tabular-nums">
                            Max per request:{" "}
                            {services.stroops.formatFriendlyAmount(tok.per_tx_limit_stroops)} XLM
                          </span>
                        </div>
                        <meter
                          min={0}
                          max={100}
                          value={pct}
                          aria-label={`${tok.label} daily limit used`}
                          className="turq-meter block h-1.5 w-full"
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Tab 3: Connect New Assistant */}
        <div
          {...sectionTabs.getTabPanelProps("new", {
            hasFocusableContent: true,
            untilFound: !visibleIssuedToken,
          })}
        >
          <section className="surface-sheet min-w-0 space-y-5 p-4 @sm/wallet:space-y-6 @sm/wallet:p-6 @md/wallet:p-7">
            <AgentSetupCard
              headingId="agents-one-line-setup-heading"
              headingRef={oneLineSetupHeadingRef}
              title="Connect an AI Assistant"
              subtitle="Works with Claude Code, Claude Desktop, Cursor, Windsurf, Codex & OpenCode."
              promptText={oneLinePrompt}
              promptTestId="agent-setup-prompt"
              copyButtonTestId="copy-agent-setup-prompt-btn"
              showInstructionsLink={!extension}
              copyStatus={copyState.getStatus("one_line_prompt")}
              onCopy={() => copyState.copy(oneLinePrompt, "one_line_prompt")}
            />

            <TechDetails
              label="Manual setup (API key & JSON config)"
              labelId="agents-manual-setup-heading"
              testId="manual-agent-setup-details"
            >
              <div className="space-y-5">
                <form
                  aria-labelledby="agents-manual-setup-heading"
                  onSubmit={(e) => void handleCreateToken(e)}
                  noValidate
                  className="space-y-4"
                >
                  <AgentPolicyFields
                    density="comfortable"
                    sectionOrder="scopes-first"
                    leadingLimitsSlot={
                      <FormField
                        id="agent-label"
                        label="Assistant name"
                        error={errors.label}
                        className="min-w-0 @lg/wallet:col-span-2"
                      >
                        {(fieldProps) => (
                          <input
                            {...fieldProps}
                            ref={labelRef}
                            name="label"
                            type="text"
                            enterKeyHint="next"
                            value={label}
                            onChange={(e) => {
                              setLabel(e.target.value);
                              clearError("label");
                            }}
                            required
                            className={`mt-1.5 w-full rounded-2xl border bg-card px-4 py-2.5 text-xs text-ink ${
                              errors.label ? "border-danger" : "border-input-border"
                            }`}
                          />
                        )}
                      </FormField>
                    }
                    perTxId="agent-pertx"
                    dailyId="agent-daily"
                    dailyLabel="Daily limit (XLM)"
                    dailyEnterKeyHint="next"
                    expirationLegend="Expires after"
                    scopesLegend="Permissions"
                    scopeIdPrefix="scope"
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

                  <TechDetails
                    label="Optional recipient &amp; app restrictions"
                    detailsRef={restrictionsDetailsRef}
                  >
                    <div className="grid grid-cols-1 gap-3 @sm/wallet:grid-cols-2">
                      <FormField
                        id="agent-recipients"
                        label="Only allow sending to"
                        error={errors.recipients}
                      >
                        {(fieldProps) => (
                          <input
                            {...fieldProps}
                            {...NON_PROSE_INPUT_PROPS}
                            ref={recipientsRef}
                            name="allowedRecipients"
                            type="text"
                            value={allowedRecipientsText}
                            onChange={(e) => {
                              setAllowedRecipientsText(e.target.value);
                              clearError("recipients");
                            }}
                            placeholder="Optional"
                            enterKeyHint="next"
                            className={`mt-1.5 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs text-ink placeholder:text-muted ${
                              errors.recipients ? "border-danger" : "border-input-border"
                            }`}
                          />
                        )}
                      </FormField>

                      <FormField
                        id="agent-contracts"
                        label="Only allow apps"
                        error={errors.contracts}
                      >
                        {(fieldProps) => (
                          <input
                            {...fieldProps}
                            {...NON_PROSE_INPUT_PROPS}
                            ref={contractsRef}
                            name="allowedContracts"
                            type="text"
                            value={allowedContractsText}
                            onChange={(e) => {
                              setAllowedContractsText(e.target.value);
                              clearError("contracts");
                            }}
                            placeholder="Optional"
                            enterKeyHint="done"
                            className={`mt-1.5 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs text-ink placeholder:text-muted ${
                              errors.contracts ? "border-danger" : "border-input-border"
                            }`}
                          />
                        )}
                      </FormField>
                    </div>
                  </TechDetails>

                  <button
                    type="submit"
                    disabled={createBusy}
                    className={fluidButtonClassName(
                      "xl",
                      "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50",
                    )}
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    {createBusy ? "Generating connection key…" : "Create connection key"}
                  </button>
                </form>

                {visibleIssuedToken && (
                  <div
                    data-testid="issued-token-panel"
                    className="min-w-0 space-y-4 overflow-clip rounded-2xl border border-primary/30 bg-card p-4 @sm/wallet:p-5"
                  >
                    <div className="flex min-w-0 flex-col gap-2 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-primary">
                          Connection key created (copy it now)
                        </p>
                        <p className="text-caption text-muted">
                          For your safety, Turq only shows this secret key once. You can disconnect
                          it anytime under Connected.
                        </p>
                      </div>
                      <CopyButton
                        status={copyState.getStatus("raw_token")}
                        onCopy={() => copyState.copy(visibleIssuedToken.raw_token, "raw_token")}
                        label="Copy key"
                        copiedLabel="Copied key"
                        errorLabel="Copy failed"
                        iconClassName="h-3.5 w-3.5"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary"
                      />
                    </div>

                    <code
                      data-testid="issued-raw-token"
                      className="block break-all rounded-xl border border-hairline bg-well p-3.5 font-mono text-xs text-primary"
                      translate="no"
                    >
                      {visibleIssuedToken.raw_token}
                    </code>

                    <div className="min-w-0 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <SegmentedControl
                          variant="toggle"
                          ariaLabel="Configuration snippet format"
                          className="inline-flex max-w-full flex-wrap gap-1 rounded-2xl p-1 text-caption @sm/wallet:rounded-full"
                          itemClassName="px-3 py-1 font-semibold"
                          items={(
                            [
                              ["http", "Claude / Cursor JSON"],
                              ["stdio", "Local Stdio Config"],
                              ["cli", "Claude Code CLI"],
                            ] as const
                          ).map(([id, text]) => ({
                            value: id,
                            label: text,
                            active: snippetTab === id,
                            onSelect: () => setSnippetTab(id),
                          }))}
                        />
                        <CopyButton
                          status={copyState.getStatus("snippet")}
                          onCopy={() =>
                            copyState.copy(
                              snippetTab === "http"
                                ? httpConfigJson
                                : snippetTab === "stdio"
                                  ? stdioConfigJson
                                  : cliCommand,
                              "snippet",
                            )
                          }
                          label="Copy snippet"
                          copiedLabel="Copied snippet"
                          errorLabel="Copy failed"
                          iconClassName="h-3 w-3"
                          copiedIconClassName="text-success"
                          errorIconClassName="text-danger"
                          errorClassName="text-danger"
                          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink"
                        />
                      </div>
                      <ScrollableRegion
                        as="pre"
                        code
                        label={
                          snippetTab === "http"
                            ? "HTTP MCP configuration JSON"
                            : snippetTab === "stdio"
                              ? "Stdio MCP configuration JSON"
                              : "Agent CLI command"
                        }
                        className="w-full max-w-full overflow-x-auto rounded-xl border border-hairline bg-well p-3.5 font-mono text-caption text-ink"
                      >
                        {snippetTab === "http"
                          ? httpConfigJson
                          : snippetTab === "stdio"
                            ? stdioConfigJson
                            : cliCommand}
                      </ScrollableRegion>
                    </div>
                  </div>
                )}
              </div>
            </TechDetails>
          </section>
        </div>
      </div>

      {inspectedToken &&
        (() => {
          const dailyMax = BigInt(inspectedToken.daily_limit_stroops || "0");
          const dailyUsed = BigInt(inspectedToken.daily_spent_or_pending_stroops || "0");
          const inspectedPct =
            dailyMax > 0n
              ? Math.min(100, Number((dailyUsed * 100n + dailyMax / 2n) / dailyMax))
              : 0;
          const waitingForInspectedCount = pendingApprovals.filter(
            (item) => item.token_id === inspectedToken.token_id,
          ).length;
          const inspectedStatus = resolveTokenLifecycleStatus(inspectedToken);
          const inspectedBadge = tokenStatusBadgeProps(inspectedStatus);
          const formattedRevoked = formatShortDate(inspectedToken.revoked_at);
          const formattedExpiry = formatShortDate(inspectedToken.expires_at);

          return (
            <AccessibleDialog
              modal={true}
              onClose={handleCloseInspector}
              labelledBy="assistant-inspector-title"
              testId="assistant-inspector-dialog"
              className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-lg min-w-0 overflow-y-auto sm:w-[calc(100dvw-2rem)]"
            >
              <div className="p-5 @sm/dialog:p-6">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
                      <Bot className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1
                          id="assistant-inspector-title"
                          className="text-base font-semibold text-ink @sm/dialog:text-lg"
                        >
                          {inspectedToken.label}
                        </h1>
                        <span
                          className={`turq-pill-badge rounded-full bg-well px-2.5 py-0.5 text-caption font-medium ${inspectedBadge.className}`}
                        >
                          {inspectedBadge.label}
                        </span>
                      </div>
                      {inspectedStatus === "revoked" &&
                        inspectedToken.revoked_at &&
                        formattedRevoked && (
                          <p className="mt-0.5 text-caption text-muted">
                            Disconnected{" "}
                            <time dateTime={inspectedToken.revoked_at}>{formattedRevoked}</time>
                          </p>
                        )}
                      {inspectedStatus === "expired" && formattedExpiry && (
                        <p className="mt-0.5 text-caption text-muted">
                          Expired{" "}
                          <time dateTime={inspectedToken.expires_at}>{formattedExpiry}</time>
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCloseInspector}
                    aria-label="Close assistant inspector"
                    className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink @sm/dialog:p-2"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="mt-4 space-y-4">
                  <div className="space-y-1.5 rounded-2xl border border-hairline bg-well p-3.5 text-xs">
                    <div className="flex flex-wrap justify-between gap-2 text-muted">
                      <span>
                        Daily limit used:{" "}
                        <span className="font-mono font-semibold tabular-nums text-ink">
                          {services.stroops.formatFriendlyAmount(
                            inspectedToken.daily_spent_or_pending_stroops,
                          )}{" "}
                          /{" "}
                          {services.stroops.formatFriendlyAmount(
                            inspectedToken.daily_limit_stroops,
                          )}{" "}
                          XLM
                        </span>
                      </span>
                      <span className="tabular-nums">
                        Max per request:{" "}
                        <span className="font-mono font-semibold text-ink">
                          {services.stroops.formatFriendlyAmount(
                            inspectedToken.per_tx_limit_stroops,
                          )}{" "}
                          XLM
                        </span>
                      </span>
                    </div>
                    <meter
                      min={0}
                      max={100}
                      value={inspectedPct}
                      aria-label={`${inspectedToken.label} daily limit used`}
                      className="turq-meter block h-1.5 w-full"
                    />
                  </div>

                  <AssistantPolicySummary
                    heading="Permissions & limits"
                    scopes={inspectedToken.scopes}
                    dailyLimit={`${services.stroops.formatFriendlyAmount(inspectedToken.daily_limit_stroops)} XLM`}
                    perTxLimit={`${services.stroops.formatFriendlyAmount(inspectedToken.per_tx_limit_stroops)} XLM`}
                    expiresAt={inspectedToken.expires_at}
                    isExpired={
                      inspectedStatus === "expired"
                        ? true
                        : inspectedStatus === "active"
                          ? false
                          : undefined
                    }
                    allowedRecipients={inspectedToken.allowed_recipients}
                    allowedContracts={inspectedToken.allowed_contracts}
                    showPrivateKeyNote={false}
                    testId="inspector-policy-summary"
                  />

                  {inspectedStatus === "active" && (
                    <div className="space-y-3 border-t border-hairline pt-3.5">
                      <div
                        id="assistant-disconnect-warning"
                        data-testid="inspector-disconnect-warning"
                        aria-hidden={!confirmingDisconnect || undefined}
                        className={`flex items-start gap-2.5 rounded-2xl border border-danger/35 bg-danger-container/40 p-3 text-xs text-ink ${
                          confirmingDisconnect
                            ? "visible"
                            : "invisible pointer-events-none select-none"
                        }`}
                      >
                        <AlertTriangle
                          className="mt-0.5 h-4 w-4 shrink-0 text-danger"
                          aria-hidden="true"
                        />
                        <p className="min-w-0 flex-1 leading-relaxed">
                          Disconnecting &ldquo;{inspectedToken.label}&rdquo; immediately blocks
                          future requests and cancels {waitingForInspectedCount} waiting{" "}
                          {waitingForInspectedCount === 1 ? "request" : "requests"}.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {confirmingDisconnect ? (
                          <>
                            <button
                              type="button"
                              data-testid="inspector-confirm-disconnect-btn"
                              onClick={() => handleConfirmDisconnect(inspectedToken)}
                              className={fluidButtonClassName(
                                "md",
                                "gap-1.5 rounded-full bg-danger-container px-4 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90",
                              )}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Confirm disconnect
                            </button>
                            <button
                              ref={cancelDisconnectRef}
                              type="button"
                              data-testid="inspector-cancel-disconnect-btn"
                              aria-describedby="assistant-disconnect-warning"
                              onClick={() => {
                                armDisconnectConfirmFocus();
                                setConfirmingDisconnect(false);
                              }}
                              className={fluidButtonClassName(
                                "md",
                                "rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
                              )}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            ref={disconnectBtnRef}
                            type="button"
                            data-testid="inspector-disconnect-btn"
                            onClick={() => {
                              armDisconnectConfirmFocus();
                              setConfirmingDisconnect(true);
                            }}
                            className={fluidButtonClassName(
                              "md",
                              "gap-1.5 rounded-full bg-danger-container px-4 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90",
                            )}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Disconnect
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </AccessibleDialog>
          );
        })()}
    </div>
  );
}
