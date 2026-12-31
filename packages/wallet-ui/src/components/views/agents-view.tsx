"use client";

import {
  AlertTriangle,
  Bot,
  ExternalLink,
  KeyRound,
  Link2,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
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
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { useRovingTablist } from "../../lib/a11y-controls";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import { useCopyToClipboard } from "../../lib/use-copy-to-clipboard";
import type { CreateTokenResponse, ScopedTokenSummary, TokenScope } from "../../types";
import { CopyButton } from "../copy-button";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
  useFormErrors,
  type FieldErrors,
} from "../form-field";
import { ScrollableRegion } from "../scrollable-region";
import { SegmentedControl } from "../segmented-control";
import { TechDetails } from "../tech-details";

const EAGER_LIST_ROW_COUNT = 8;

const ALL_SCOPES: Array<{ scope: TokenScope; label: string }> = [
  { scope: "read:balances", label: "View balances" },
  { scope: "read:policy", label: "View limits" },
  { scope: "read:audit", label: "Check classic accounts" },
  { scope: "read:dapps", label: "Browse apps" },
  { scope: "read:activity", label: "View activity" },
  { scope: "propose:transfer", label: "Request transfers" },
  { scope: "propose:contract_call", label: "Request app actions" },
];

const EXPIRATION_OPTIONS = [
  { label: "1 hour", seconds: 3600 },
  { label: "24 hours", seconds: 86_400 },
  { label: "7 days", seconds: 604_800 },
  { label: "30 days", seconds: 2_592_000 },
] as const;

type AgentsTab = "requests" | "connected" | "new";
const AGENTS_TABS: readonly AgentsTab[] = ["requests", "connected", "new"];
type SnippetTab = "http" | "stdio" | "cli";

function parsePairingInput(raw: string): { id: string; code: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("pair_")) {
    return { id: trimmed, code: "" };
  }
  try {
    const parsed = new URL(trimmed);
    const match = parsed.pathname.match(/\/pair\/(pair_[a-zA-Z0-9_-]+)/);
    const id = match?.[1] ?? parsed.searchParams.get("id") ?? "";
    const code = parsed.searchParams.get("code") ?? "";
    if (id.startsWith("pair_")) {
      return { id, code };
    }
  } catch {
    // Not a URL
  }
  return null;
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
  const expirationGroupName = useId();

  const switchTab = useCallback(
    (next: AgentsTab) => {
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
  const [pairingInput, setPairingInput] = useState("");
  const [label, setLabel] = useState("Claude Desktop");
  const [scopes, setScopes] = useState<TokenScope[]>(ALL_SCOPES.map((s) => s.scope));
  const [perTxXlm, setPerTxXlm] = useState("25");
  const [dailyXlm, setDailyXlm] = useState("100");
  const [allowedRecipientsText, setAllowedRecipientsText] = useState("");
  const [allowedContractsText, setAllowedContractsText] = useState("");
  const [ttlSeconds, setTtlSeconds] = useState<number>(86_400);
  const [createBusy, setCreateBusy] = useState(false);
  const [issuedToken, setIssuedToken] = useState<CreateTokenResponse | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("http");
  const copyState = useCopyToClipboard<"one_line_prompt" | "raw_token" | "snippet">({
    onSuccess: (tag) => {
      announceNotice(
        "success",
        tag === "raw_token"
          ? "Connection key copied."
          : tag === "one_line_prompt"
            ? "One-line AI setup prompt copied."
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
    "pairingInput" | "label" | "perTx" | "daily" | "scopes" | "recipients" | "contracts"
  >();
  const pairingInputRef = useRef<HTMLInputElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const perTxRef = useRef<HTMLInputElement>(null);
  const dailyRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLInputElement>(null);
  const recipientsRef = useRef<HTMLInputElement>(null);
  const contractsRef = useRef<HTMLInputElement>(null);
  const restrictionsDetailsRef = useRef<HTMLDetailsElement>(null);

  const oneLinePrompt = services.agentPrompt.buildOneLineAgentPrompt(
    services.runtime.getWebAppUrl(),
  );

  // Connected assistants list state
  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);

  const cAddress = identity?.c_address;

  const loadTokens = useCallback(async () => {
    if (!cAddress) return;
    setTokensLoading(true);
    try {
      const list = await services.api.listTokens(cAddress, (m, p, b) =>
        services.cryptoWorker.signAdminProof(m, p, b),
      );
      setTokens(list);
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    } finally {
      setTokensLoading(false);
    }
  }, [announceNotice, cAddress, services]);

  useEffect(() => {
    if (!cAddress) return;
    let active = true;
    void services.api
      .listTokens(cAddress, (m, p, b) => services.cryptoWorker.signAdminProof(m, p, b))
      .then((list) => {
        if (active) {
          setTokens(list);
        }
      })
      .catch((err) => {
        if (active) announceNotice("error", services.formatActionableError(err));
      });
    return () => {
      active = false;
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
  const activeTokensCount = useMemo(() => tokens.filter((t) => !t.revoked_at).length, [tokens]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;

  const toggleScope = (scope: TokenScope) => {
    clearError("scopes");
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleOpenPairing = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = parsePairingInput(pairingInput);
    if (!parsed) {
      const message = "Paste a valid pairing link or session ID starting with pair_.";
      setError("pairingInput", message);
      focusFirstInvalidField(
        ["pairingInput"],
        { pairingInput: message },
        { pairingInput: pairingInputRef },
      );
      return;
    }
    clearError("pairingInput");
    navigation.push(navigation.pairingHref(parsed.id, parsed.code || undefined));
  };

  const handleCreateToken = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (createBusy) return;

    const nextErrors: FieldErrors<
      "label" | "perTx" | "daily" | "scopes" | "recipients" | "contracts"
    > = {};

    const cleanLabel = label.trim();
    if (!cleanLabel) {
      nextErrors.label = "Enter a name for this assistant.";
    }

    let perTxStroops: bigint | null = null;
    try {
      perTxStroops = services.stroops.parseUnits7ToStroops(perTxXlm);
    } catch (err) {
      nextErrors.perTx = services.formatActionableError(err);
    }

    let dailyStroops: bigint | null = null;
    try {
      dailyStroops = services.stroops.parseUnits7ToStroops(dailyXlm);
    } catch (err) {
      nextErrors.daily = services.formatActionableError(err);
    }

    if (perTxStroops !== null && dailyStroops !== null && perTxStroops > dailyStroops) {
      nextErrors.perTx = "Max per request cannot be higher than the daily limit.";
    }

    if (scopes.length === 0) {
      nextErrors.scopes = "Select at least one permission for this assistant.";
    }

    const recipients = allowedRecipientsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const r of recipients) {
      if (!services.stroops.isValidRecipientAddress(r)) {
        nextErrors.recipients = `"${r}" is not a valid G… or C… Stellar address.`;
        break;
      }
    }

    const contracts = allowedContractsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const c of contracts) {
      if (!services.stroops.isValidCAddress(c)) {
        nextErrors.contracts = `"${c}" is not a valid C… app contract address.`;
        break;
      }
    }

    if (Object.keys(nextErrors).length > 0 || perTxStroops === null || dailyStroops === null) {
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

  const handleRevokeToken = async (tok: ScopedTokenSummary) => {
    try {
      const res = await services.api.revokeToken(tok.token_id, (m, p, b) =>
        services.cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice(
        "info",
        `Disconnected "${tok.label}" and cancelled ${res.cancelled_approvals} waiting request(s).`,
      );
      await Promise.all([loadTokens(), refreshWalletState()]);
    } catch (err) {
      announceNotice("error", services.formatActionableError(err));
    }
  };

  const mcpHttpUrl = `${services.runtime.getTurqApiBaseUrl()}/mcp`;
  const rpcUrl = services.runtime.getStellarRpcUrl();
  const activeBearer = issuedToken?.raw_token ?? "turq_tok_REPLACE_WITH_SCOPED_TOKEN";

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
        className="inline-flex max-w-full flex-wrap gap-1 rounded-full p-1"
        itemClassName="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold @sm/wallet:px-4"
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
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 font-mono text-2xs font-semibold tabular-nums text-on-primary">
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
                <span className="rounded-full bg-well px-1.5 py-0.5 text-2xs tabular-nums text-muted">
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
        <div {...sectionTabs.getTabPanelProps("requests")} hidden={activeTab !== "requests"}>
          {activeTab === "requests" && (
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
                    className="rounded-full bg-well px-3 py-1 text-xs font-semibold tabular-nums text-ink"
                  >
                    {pendingApprovals.length} waiting
                  </span>
                </div>

                {pendingApprovals.length === 0 ? (
                  <div className="space-y-3 rounded-2xl bg-well p-4 text-center @sm/wallet:p-5">
                    <p className="text-xs leading-relaxed text-muted">
                      No pending requests right now. When a connected AI assistant proposes a
                      transfer or app call, it appears here for your approval.
                    </p>
                    {tokens.length === 0 && (
                      <button
                        type="button"
                        onClick={() => switchTab("new")}
                        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        Connect an assistant
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3" data-testid="pending-approvals-list">
                    {pendingApprovals.map((item) => {
                      const assetMeta = services.stroops.friendlyAssetMeta(item.asset_or_contract);
                      return (
                        <div
                          key={item.approval_id}
                          data-testid={`pending-approval-${item.approval_id}`}
                          className="min-w-0 space-y-3 overflow-hidden rounded-2xl border border-caution/40 bg-well p-4"
                        >
                          <div className="flex min-w-0 flex-col gap-3 @sm/wallet:flex-row @sm/wallet:items-start @sm/wallet:justify-between">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-ink wrap-anywhere">
                                {item.summary}
                              </p>
                              <p className="mt-1 text-xs tabular-nums text-muted">
                                Amount: {services.stroops.formatFriendlyAmount(item.amount_stroops)}{" "}
                                {assetMeta.symbol}
                              </p>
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
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {historyApprovals.length > 0 && (
                <section className="surface-sheet min-w-0 space-y-3 p-4 @sm/wallet:p-6 @md/wallet:p-7">
                  <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">
                    Past requests
                  </h2>
                  <ul className="list-none m-0 p-0 divide-y divide-hairline text-xs">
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
                          <span className="rounded-full bg-well px-2.5 py-0.5 text-caption font-medium text-ink">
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
          )}
        </div>

        {/* Tab 2: Connected Assistants */}
        <div {...sectionTabs.getTabPanelProps("connected")} hidden={activeTab !== "connected"}>
          {activeTab === "connected" && (
            <section className="surface-sheet space-y-4 p-4 @sm/wallet:p-6 @md/wallet:p-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">
                  Connected assistants
                </h2>
                <button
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

              {tokens.length === 0 ? (
                <div className="space-y-3 rounded-2xl bg-well p-4 text-center @sm/wallet:p-5">
                  <p className="text-xs text-muted">No AI assistants connected yet.</p>
                  <button
                    type="button"
                    onClick={() => switchTab("new")}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    Connect an assistant
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-hairline" data-testid="scoped-tokens-list">
                  {tokens.map((tok, idx) => {
                    const dailyMax = BigInt(tok.daily_limit_stroops || "0");
                    const dailyUsed = BigInt(tok.daily_spent_or_pending_stroops || "0");
                    const pct =
                      dailyMax > 0n
                        ? Math.min(100, Number((dailyUsed * 100n + dailyMax / 2n) / dailyMax))
                        : 0;
                    const isDeferred = idx >= EAGER_LIST_ROW_COUNT;
                    return (
                      <div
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
                          <div className="flex items-center gap-2">
                            {!tok.revoked_at && (
                              <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                            )}
                            <span className="text-sm font-semibold text-ink">{tok.label}</span>
                            <span
                              className={`rounded-full bg-well px-2.5 py-0.5 text-caption font-medium ${
                                tok.revoked_at ? "text-danger" : "text-success"
                              }`}
                            >
                              {tok.revoked_at ? "Disconnected" : "Connected"}
                            </span>
                          </div>

                          {!tok.revoked_at && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeToken(tok)}
                              className="inline-flex items-center gap-1.5 rounded-full bg-danger-container px-3.5 py-1.5 text-xs font-semibold text-on-danger-container transition-opacity duration-150 hover:opacity-90"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Disconnect
                            </button>
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex flex-wrap justify-between gap-2 text-muted">
                            <span>
                              Daily budget used:{" "}
                              <span className="tabular-nums">
                                {services.stroops.formatFriendlyAmount(
                                  tok.daily_spent_or_pending_stroops,
                                )}{" "}
                                / {services.stroops.formatFriendlyAmount(tok.daily_limit_stroops)}{" "}
                                XLM
                              </span>
                            </span>
                            <span className="tabular-nums">
                              Max per request:{" "}
                              {services.stroops.formatFriendlyAmount(tok.per_tx_limit_stroops)} XLM
                            </span>
                          </div>
                          <progress
                            value={pct}
                            max={100}
                            aria-label={`${tok.label} daily budget used`}
                            className="turq-progress block h-1.5 w-full"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Tab 3: Connect New Assistant */}
        <div {...sectionTabs.getTabPanelProps("new")} hidden={activeTab !== "new"}>
          {activeTab === "new" && (
            <section className="surface-sheet min-w-0 space-y-5 p-4 @sm/wallet:space-y-6 @sm/wallet:p-6 @md/wallet:p-7">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
                      <Bot className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <h2
                        id="agents-one-line-setup-heading"
                        className="text-base font-semibold text-ink @sm/wallet:text-lg"
                      >
                        One-line AI setup
                      </h2>
                      <p className="text-xs text-muted">
                        Works with Claude Code, Claude Desktop, Cursor, Windsurf, Codex &amp;
                        OpenCode.
                      </p>
                    </div>
                  </div>

                  {!extension && (
                    <a
                      href="/agent-setup/prompt.md"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-well px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
                    >
                      <span>View instructions</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                <div className="min-w-0 space-y-3 rounded-2xl border border-hairline bg-well p-4 @sm/wallet:p-5">
                  <p className="text-xs text-muted">
                    Paste this prompt into your AI assistant. It configures Turq MCP automatically
                    and gives you a browser approval link, with no JSON or key copy-pasting.
                  </p>

                  <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-hairline bg-card p-3.5 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4">
                    <code
                      data-testid="agent-setup-prompt"
                      className="min-w-0 flex-1 font-mono text-xs leading-relaxed text-primary wrap-anywhere"
                      translate="no"
                    >
                      {oneLinePrompt}
                    </code>
                    <CopyButton
                      data-testid="copy-agent-setup-prompt-btn"
                      status={copyState.getStatus("one_line_prompt")}
                      onCopy={() => copyState.copy(oneLinePrompt, "one_line_prompt")}
                      label="Copy prompt"
                      copiedLabel="Copied prompt"
                      errorLabel="Copy failed"
                      iconClassName="h-3.5 w-3.5"
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                    />
                  </div>

                  {extension && (
                    <form
                      aria-labelledby="agents-one-line-setup-heading"
                      onSubmit={handleOpenPairing}
                      noValidate
                      className="border-t border-hairline pt-3.5"
                    >
                      <FormField
                        id="pairing-link-input"
                        label="Pairing link or session ID"
                        srOnlyLabel
                        error={errors.pairingInput}
                      >
                        {(fieldProps) => (
                          <div className="flex flex-col gap-2 @sm/wallet:flex-row">
                            <input
                              {...fieldProps}
                              {...NON_PROSE_INPUT_PROPS}
                              ref={pairingInputRef}
                              name="pairingInput"
                              type="text"
                              value={pairingInput}
                              onChange={(e) => {
                                setPairingInput(e.target.value);
                                clearError("pairingInput");
                              }}
                              placeholder="Paste pairing link or pair_… ID"
                              enterKeyHint="go"
                              className={`min-w-0 flex-1 rounded-2xl border bg-card px-3.5 py-2 font-mono text-xs text-ink placeholder:text-muted ${
                                errors.pairingInput ? "border-danger" : "border-input-border"
                              }`}
                            />
                            <button
                              type="submit"
                              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-card px-4 text-xs font-semibold text-ink hover:bg-container-high"
                            >
                              <Link2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                              Review pairing
                            </button>
                          </div>
                        )}
                      </FormField>
                    </form>
                  )}
                </div>
              </div>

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
                    <div className="grid grid-cols-1 gap-4 @sm/wallet:grid-cols-2 @lg/wallet:grid-cols-4">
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

                      <FormField
                        id="agent-pertx"
                        label="Max per request (XLM)"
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
                            onChange={(e) => {
                              setPerTxXlm(e.target.value);
                              clearError("perTx");
                            }}
                            className={`mt-1.5 w-full rounded-2xl border bg-card px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink ${
                              errors.perTx ? "border-danger" : "border-input-border"
                            }`}
                          />
                        )}
                      </FormField>

                      <FormField id="agent-daily" label="Daily budget (XLM)" error={errors.daily}>
                        {(fieldProps) => (
                          <input
                            {...fieldProps}
                            {...NON_PROSE_INPUT_PROPS}
                            ref={dailyRef}
                            name="dailyXlm"
                            type="text"
                            inputMode="decimal"
                            enterKeyHint="next"
                            value={dailyXlm}
                            onChange={(e) => {
                              setDailyXlm(e.target.value);
                              clearError("daily");
                            }}
                            className={`mt-1.5 w-full rounded-2xl border bg-card px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink ${
                              errors.daily ? "border-danger" : "border-input-border"
                            }`}
                          />
                        )}
                      </FormField>
                    </div>

                    <FieldsetGroup legend="What this assistant can do" error={errors.scopes}>
                      {ALL_SCOPES.map((item, idx) => (
                        <label
                          key={item.scope}
                          htmlFor={`scope-${item.scope}`}
                          className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-hairline bg-card px-3 py-1.5 text-xs text-ink @sm/wallet:px-3.5"
                        >
                          <input
                            ref={idx === 0 ? firstScopeRef : undefined}
                            id={`scope-${item.scope}`}
                            type="checkbox"
                            checked={scopes.includes(item.scope)}
                            onChange={() => toggleScope(item.scope)}
                            className="h-3.5 w-3.5"
                          />
                          {item.label}
                        </label>
                      ))}
                    </FieldsetGroup>

                    {/* Dropdown-free Pill Selector for Access Expiration */}
                    <SegmentedControl
                      variant="radio"
                      name={expirationGroupName}
                      legend="Access expires after"
                      legendClassName="mb-2 block text-xs font-medium text-ink"
                      className="inline-flex flex-wrap gap-1.5 rounded-2xl p-1.5"
                      itemClassName="px-3 py-1.5 text-xs font-semibold @sm/wallet:px-3.5"
                      items={EXPIRATION_OPTIONS.map((opt) => ({
                        value: opt.seconds,
                        label: opt.label,
                        checked: ttlSeconds === opt.seconds,
                        onChange: () => setTtlSeconds(opt.seconds),
                      }))}
                    />

                    <TechDetails
                      label="Optional recipient &amp; app restrictions"
                      detailsRef={restrictionsDetailsRef}
                    >
                      <div className="grid grid-cols-1 gap-3 @sm/wallet:grid-cols-2">
                        <FormField
                          id="agent-recipients"
                          label="Only allow sending to (G… / C…)"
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
                          label="Only allow apps (C…)"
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
                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
                    >
                      <KeyRound className="h-4 w-4" aria-hidden="true" />
                      {createBusy ? "Generating connection key…" : "Create connection key"}
                    </button>
                  </form>

                  {issuedToken && (
                    <div
                      data-testid="issued-token-panel"
                      className="min-w-0 space-y-4 overflow-hidden rounded-2xl border border-primary/30 bg-card p-4 @sm/wallet:p-5"
                    >
                      <div className="flex min-w-0 flex-col gap-2 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-primary">
                            Connection key created (copy it now)
                          </p>
                          <p className="text-caption text-muted">
                            For your safety, Turq only shows this secret key once. You can
                            disconnect it anytime under Connected.
                          </p>
                        </div>
                        <CopyButton
                          status={copyState.getStatus("raw_token")}
                          onCopy={() => copyState.copy(issuedToken.raw_token, "raw_token")}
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
                        {issuedToken.raw_token}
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
          )}
        </div>
      </div>
    </div>
  );
}
