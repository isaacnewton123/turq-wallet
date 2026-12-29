import {
  AlertTriangle,
  Bot,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
  useFormErrors,
  type FieldErrors,
} from "@/components/form-field";
import { TechDetails } from "@/components/tech-details";
import { ExtLink, useExtensionRouter } from "@/context/router-context";
import { useWallet } from "@/context/wallet-context";
import {
  getToggleButtonProps,
  getToggleGroupProps,
  useRovingTablist,
} from "@/lib/a11y-controls";
import { buildOneLineAgentPrompt } from "@/lib/agent-setup-prompt";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl, getTurqApiBaseUrl, getWebAppUrl } from "@/lib/runtime-config";
import {
  formatFriendlyAmount,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  isValidCAddress,
  isValidRecipientAddress,
  parseUnits7ToStroops,
  stellarLabTxUrl,
} from "@turq/wallet-core";
import type { CreateTokenResponse, ScopedTokenSummary, TokenScope } from "@turq/wallet-core";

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
  const { searchParams, replace, push } = useExtensionRouter();
  const {
    isCompact,
    identity,
    accountInfo,
    approvals,
    openFreezeModal,
    refreshWalletState,
    announceNotice,
  } = useWallet();

  const rawTab = searchParams.get("tab");
  const activeTab: AgentsTab =
    rawTab === "connected" || rawTab === "new" || rawTab === "requests" ? rawTab : "requests";
  const expirationGroupName = useId();

  const switchTab = useCallback(
    (next: AgentsTab) => {
      replace(next === "requests" ? "/agents" : `/agents?tab=${next}`);
    },
    [replace],
  );

  const sectionTabs = useRovingTablist({
    items: AGENTS_TABS,
    value: activeTab,
    onChange: switchTab,
    idPrefix: "agents-sections",
  });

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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("http");

  const { errors, setError, setErrors, clearError, clearAllErrors } = useFormErrors<
    "pairingInput" | "perTx" | "daily" | "scopes" | "recipients" | "contracts"
  >();
  const pairingInputRef = useRef<HTMLInputElement>(null);
  const perTxRef = useRef<HTMLInputElement>(null);
  const dailyRef = useRef<HTMLInputElement>(null);
  const firstScopeRef = useRef<HTMLInputElement>(null);
  const recipientsRef = useRef<HTMLInputElement>(null);
  const contractsRef = useRef<HTMLInputElement>(null);
  const allowlistsDetailsRef = useRef<HTMLDetailsElement>(null);

  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);

  const cAddress = identity?.c_address;
  const oneLinePrompt = buildOneLineAgentPrompt(getWebAppUrl());

  const loadTokens = useCallback(async () => {
    if (!cAddress) return;
    setTokensLoading(true);
    try {
      const list = await turqApi.listTokens(cAddress, (m, p, b) =>
        cryptoWorker.signAdminProof(m, p, b),
      );
      setTokens(list);
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setTokensLoading(false);
    }
  }, [announceNotice, cAddress]);

  useEffect(() => {
    if (!cAddress) return;
    let active = true;
    void turqApi
      .listTokens(cAddress, (m, p, b) => cryptoWorker.signAdminProof(m, p, b))
      .then((list) => {
        if (active) setTokens(list);
      })
      .catch((err) => {
        if (active) announceNotice("error", formatActionableError(err));
      });
    return () => {
      active = false;
    };
  }, [announceNotice, cAddress]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const pendingApprovals = approvals.filter((a) => a.status === "PENDING_APPROVAL");
  const historyApprovals = approvals.filter((a) => a.status !== "PENDING_APPROVAL");
  const activeTokensCount = tokens.filter((t) => !t.revoked_at).length;

  const toggleScope = (scope: TokenScope) => {
    clearError("scopes");
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleCopy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(tag);
      setTimeout(() => setCopiedKey(null), 1800);
      announceNotice(
        "success",
        tag === "raw_token"
          ? "Connection key copied."
          : tag === "one_line_prompt"
            ? "One-line AI setup prompt copied."
            : "Configuration snippet copied.",
        { durationMs: 2400 },
      );
    } catch {
      // Ignore clipboard failures
    }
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
    const query = new URLSearchParams({ id: parsed.id });
    if (parsed.code) query.set("code", parsed.code);
    push(`/pair?${query.toString()}`);
  };

  const handleCreateToken = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (createBusy) return;

    const nextErrors: FieldErrors<
      "perTx" | "daily" | "scopes" | "recipients" | "contracts"
    > = {};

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
      nextErrors.scopes = "Select at least one permission for this assistant.";
    }

    const recipients = allowedRecipientsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const r of recipients) {
      if (!isValidRecipientAddress(r)) {
        nextErrors.recipients = `"${r}" is not a valid G… or C… Stellar address.`;
        break;
      }
    }

    const contracts = allowedContractsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const c of contracts) {
      if (!isValidCAddress(c)) {
        nextErrors.contracts = `"${c}" is not a valid C… app contract address.`;
        break;
      }
    }

    if (Object.keys(nextErrors).length > 0 || perTxStroops === null || dailyStroops === null) {
      setErrors(nextErrors);
      if ((nextErrors.recipients || nextErrors.contracts) && allowlistsDetailsRef.current) {
        allowlistsDetailsRef.current.open = true;
      }
      focusFirstInvalidField(["perTx", "daily", "scopes", "recipients", "contracts"], nextErrors, {
        perTx: perTxRef,
        daily: dailyRef,
        scopes: firstScopeRef,
        recipients: recipientsRef,
        contracts: contractsRef,
      });
      return;
    }

    clearAllErrors();

    setCreateBusy(true);
    try {
      const created = await turqApi.createScopedToken(
        {
          c_address: identity.c_address,
          label: label.trim() || "AI Assistant",
          scopes,
          per_tx_limit_stroops: perTxStroops.toString(),
          daily_limit_stroops: dailyStroops.toString(),
          allowed_recipients: recipients,
          allowed_contracts: contracts,
          ttl_seconds: ttlSeconds,
        },
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      setIssuedToken(created);
      announceNotice("success", `Connected "${created.token.label}".`);
      await loadTokens();
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    } finally {
      setCreateBusy(false);
    }
  };

  const handleRevokeToken = async (tok: ScopedTokenSummary) => {
    try {
      const res = await turqApi.revokeToken(tok.token_id, (m, p, b) =>
        cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice(
        "info",
        `Disconnected "${tok.label}" and cancelled ${res.cancelled_approvals} waiting request(s).`,
      );
      await Promise.all([loadTokens(), refreshWalletState()]);
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    }
  };

  const mcpHttpUrl = `${getTurqApiBaseUrl()}/mcp`;
  const rpcUrl = getStellarRpcUrl();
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
    <div className={`mx-auto w-full min-w-0 max-w-[680px] ${isCompact ? "space-y-4" : "space-y-5"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink sm:text-[26px]">
            AI Assistants
          </h1>
          <p className="mt-1 max-w-xl text-xs text-muted sm:text-sm">
            Scoped access with daily limits. Nothing moves without your approval.
          </p>
        </div>

        <button
          type="button"
          onClick={openFreezeModal}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-opacity duration-150 hover:opacity-90 ${
            isFrozen
              ? "bg-primary text-on-primary"
              : "bg-danger-container text-on-danger-container"
          }`}
        >
          <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{isFrozen ? "Unpause wallet" : "Pause wallet"}</span>
        </button>
      </div>

      <div
        role="tablist"
        aria-label="AI Assistant sections"
        className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-hairline bg-well p-1"
      >
        <button
          type="button"
          {...sectionTabs.getTabProps("requests")}
          onClick={() => switchTab("requests")}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors duration-150 ${
            activeTab === "requests" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
          }`}
        >
          Requests
          {pendingApprovals.length > 0 && (
            <span className="rounded-full bg-primary px-1.5 py-0.5 font-mono text-[10px] font-bold text-on-primary">
              {pendingApprovals.length}
            </span>
          )}
        </button>
        <button
          type="button"
          {...sectionTabs.getTabProps("connected")}
          onClick={() => switchTab("connected")}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors duration-150 ${
            activeTab === "connected" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
          }`}
        >
          Connected ({activeTokensCount})
        </button>
        <button
          type="button"
          {...sectionTabs.getTabProps("new")}
          onClick={() => switchTab("new")}
          className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors duration-150 ${
            activeTab === "new" ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
          }`}
        >
          Connect new
        </button>
      </div>

      <div className="min-w-0">
      <div {...sectionTabs.getTabPanelProps("requests")} hidden={activeTab !== "requests"}>
      {activeTab === "requests" && (
        <div className="space-y-4">
          <section className={`surface-sheet space-y-4 ${isCompact ? "p-4" : "p-6"}`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink">Waiting for your approval</h2>
              <button
                type="button"
                onClick={() => void refreshWalletState()}
                className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1 text-xs font-medium text-ink hover:bg-container-high"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Refresh
              </button>
            </div>

            {pendingApprovals.length === 0 ? (
              <div className="rounded-2xl bg-well p-4 text-center text-xs text-muted">
                No waiting requests. When a connected AI assistant proposes a transfer, it appears here right away.
              </div>
            ) : (
              <div className="space-y-3" data-testid="pending-approvals-list">
                {pendingApprovals.map((item) => {
                  const meta = friendlyAssetMeta(item.asset_or_contract);
                  return (
                    <article
                      key={item.approval_id}
                      data-testid={`approval-item-${item.approval_id}`}
                      className="min-w-0 space-y-3 rounded-2xl border border-caution/35 bg-well p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-caution">
                            <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                            Waiting for approval
                          </span>
                          <p className="break-words text-sm font-semibold text-ink">
                            {item.summary}
                          </p>
                          <p className="text-xs text-muted">
                            {formatFriendlyAmount(item.amount_stroops)} {meta.symbol}
                          </p>
                        </div>

                        <ExtLink
                          href={`/approve?id=${encodeURIComponent(item.approval_id)}`}
                          className="shrink-0 rounded-full bg-card px-3 py-1 text-xs font-semibold text-primary hover:underline"
                        >
                          Details
                        </ExtLink>
                      </div>

                      {item.risk_flags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {item.risk_flags.map((flag) => (
                            <span
                              key={flag}
                              className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-0.5 text-[11px] font-medium text-caution"
                            >
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {friendlyRiskMeta(flag).title}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <ExtLink
                          href={`/approve?id=${encodeURIComponent(item.approval_id)}`}
                          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Review &amp; Approve
                        </ExtLink>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {historyApprovals.length > 0 && (
            <section className={`surface-sheet space-y-3 ${isCompact ? "p-4" : "p-6"}`}>
              <h2 className="text-sm font-semibold text-ink">Past requests</h2>
              <div className="divide-y divide-hairline">
                {historyApprovals.slice(0, 10).map((item) => (
                  <div
                    key={item.approval_id}
                    className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink">{item.summary}</p>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
                        <span>{friendlyApprovalStatus(item.status)}</span>
                        {item.tx_hash && (
                          <a
                            href={stellarLabTxUrl(item.tx_hash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                          >
                            Receipt <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      </div>

      <div {...sectionTabs.getTabPanelProps("connected")} hidden={activeTab !== "connected"}>
      {activeTab === "connected" && (
        <section className={`surface-sheet space-y-4 ${isCompact ? "p-4" : "p-6"}`}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">Connected assistants</h2>
            <button
              type="button"
              onClick={() => void loadTokens()}
              disabled={tokensLoading}
              className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1 text-xs font-medium text-ink hover:bg-container-high disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${tokensLoading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>

          {tokens.length === 0 ? (
            <div className="space-y-3 rounded-2xl bg-well p-4 text-center text-xs text-muted">
              <p>No AI assistants are connected yet.</p>
              <button
                type="button"
                onClick={() => switchTab("new")}
                className="inline-flex h-9 items-center rounded-full bg-primary px-4 text-xs font-semibold text-on-primary"
              >
                Connect your first assistant
              </button>
            </div>
          ) : (
            <div className="space-y-3" data-testid="scoped-tokens-list">
              {tokens.map((tok) => {
                const revoked = Boolean(tok.revoked_at);
                return (
                  <article
                    key={tok.token_id}
                    className="min-w-0 space-y-2.5 rounded-2xl border border-hairline bg-well p-4 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">{tok.label}</p>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {tok.scopes.length} permissions · Max{" "}
                          {formatFriendlyAmount(tok.per_tx_limit_stroops)} XLM / request
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          revoked
                            ? "bg-danger-container text-on-danger-container"
                            : "bg-secondary-container text-on-secondary-container"
                        }`}
                      >
                        {revoked ? "Disconnected" : "Active"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                      <span>
                        24h used: {formatFriendlyAmount(tok.daily_spent_or_pending_stroops)} /{" "}
                        {formatFriendlyAmount(tok.daily_limit_stroops)} XLM
                      </span>
                      {!revoked && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeToken(tok)}
                          className="inline-flex items-center gap-1 rounded-full bg-danger-container px-3 py-1 text-[11px] font-semibold text-on-danger-container hover:opacity-90"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Disconnect
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
      </div>

      <div {...sectionTabs.getTabPanelProps("new")} hidden={activeTab !== "new"}>
      {activeTab === "new" && (
        <div className="space-y-4">
          {/* Quick one-line prompt */}
          <section className={`surface-sheet space-y-3 ${isCompact ? "p-4" : "p-6"}`}>
            <div>
              <h2 className="text-base font-semibold text-ink">One-line assistant setup</h2>
              <p className="mt-0.5 text-xs text-muted">
                Paste this into Claude Code, Claude Desktop, Cursor, or any MCP-compatible assistant.
              </p>
            </div>
            <pre className="w-full overflow-x-auto whitespace-pre-wrap break-words rounded-2xl border border-hairline bg-well p-3.5 font-mono text-[11px] text-ink">
              {oneLinePrompt}
            </pre>
            <button
              type="button"
              onClick={() => void handleCopy(oneLinePrompt, "one_line_prompt")}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
            >
              {copiedKey === "one_line_prompt" ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedKey === "one_line_prompt" ? "Prompt copied" : "Copy setup prompt"}
            </button>

            <form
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
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      {...fieldProps}
                      ref={pairingInputRef}
                      type="text"
                      value={pairingInput}
                      onChange={(e) => {
                        setPairingInput(e.target.value);
                        clearError("pairingInput");
                      }}
                      placeholder="Paste pairing link or pair_… ID"
                      className={`min-w-0 flex-1 rounded-2xl border bg-well px-3.5 py-2 font-mono text-xs text-ink placeholder:text-muted ${
                        errors.pairingInput ? "border-danger" : "border-input-border"
                      }`}
                    />
                    <button
                      type="submit"
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink hover:bg-container-high"
                    >
                      <Link2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                      Review pairing
                    </button>
                  </div>
                )}
              </FormField>
            </form>
          </section>

          <TechDetails label="Manual setup" className="surface-sheet p-4 sm:p-5">
            <div className="space-y-4">
              <form onSubmit={(e) => void handleCreateToken(e)} noValidate className="space-y-4">
                <div>
                  <label htmlFor="agent-label" className="block text-xs font-medium text-ink">
                    Assistant name
                  </label>
                  <input
                    id="agent-label"
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Claude Desktop"
                    className="mt-1.5 w-full rounded-xl border border-input-border bg-card px-3.5 py-2 text-xs text-ink placeholder:text-muted"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <FormField
                    id="agent-pertx"
                    label="Max per request (XLM)"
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
                        className={`mt-1.5 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs tabular-nums text-ink ${
                          errors.perTx ? "border-danger" : "border-input-border"
                        }`}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="agent-daily"
                    label="Daily limit (XLM)"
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
                        className={`mt-1.5 w-full rounded-xl border bg-card px-3 py-2 font-mono text-xs tabular-nums text-ink ${
                          errors.daily ? "border-danger" : "border-input-border"
                        }`}
                      />
                    )}
                  </FormField>
                </div>

                <FieldsetGroup
                  legend="What this assistant can do"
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

                <fieldset className="min-w-0 border-0 p-0">
                  <legend className="mb-1.5 block text-xs font-medium text-ink">
                    Expires after
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {EXPIRATION_OPTIONS.map((opt) => {
                      const active = ttlSeconds === opt.seconds;
                      return (
                        <label
                          key={opt.seconds}
                          className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary ${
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

                <TechDetails label="Allowlists (optional)" detailsRef={allowlistsDetailsRef}>
                  <div className="space-y-3">
                    <FormField
                      id="agent-recipients"
                      label="Only allow recipients (G… or C…)"
                      error={errors.recipients}
                    >
                      {(fieldProps) => (
                        <input
                          {...fieldProps}
                          ref={recipientsRef}
                          type="text"
                          value={allowedRecipientsText}
                          onChange={(e) => {
                            setAllowedRecipientsText(e.target.value);
                            clearError("recipients");
                          }}
                          placeholder="Optional"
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
                          ref={contractsRef}
                          type="text"
                          value={allowedContractsText}
                          onChange={(e) => {
                            setAllowedContractsText(e.target.value);
                            clearError("contracts");
                          }}
                          placeholder="Optional"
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
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-primary px-6 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  {createBusy ? "Generating connection key…" : "Create connection key"}
                </button>
              </form>

              {issuedToken && (
                <div
                  data-testid="issued-token-panel"
                  className="min-w-0 space-y-3.5 overflow-hidden rounded-2xl border border-primary/30 bg-card p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-primary">
                        Connection key created (copy it now)
                      </p>
                      <p className="text-[11px] text-muted">
                        Turq shows this key once. Disconnect it anytime under Connected.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy(issuedToken.raw_token, "raw_token")}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary"
                    >
                      {copiedKey === "raw_token" ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {copiedKey === "raw_token" ? "Copied key" : "Copy key"}
                    </button>
                  </div>

                  <code
                    data-testid="issued-raw-token"
                    className="block break-all rounded-xl border border-hairline bg-well p-3 font-mono text-[11px] text-primary"
                    translate="no"
                  >
                    {issuedToken.raw_token}
                  </code>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        {...getToggleGroupProps("Configuration snippet format")}
                        className="inline-flex flex-wrap rounded-2xl border border-hairline bg-well p-1 text-[11px] sm:rounded-full"
                      >
                        {(
                          [
                            ["http", "Claude / Cursor JSON"],
                            ["stdio", "Local Stdio Config"],
                            ["cli", "Claude Code CLI"],
                          ] as const
                        ).map(([id, text]) => (
                          <button
                            key={id}
                            type="button"
                            {...getToggleButtonProps(snippetTab === id)}
                            onClick={() => setSnippetTab(id)}
                            className={`rounded-full px-2.5 py-1 font-semibold ${
                              snippetTab === id
                                ? "bg-tab-active text-ink"
                                : "text-muted hover:text-ink"
                            }`}
                          >
                            {text}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(
                            snippetTab === "http"
                              ? httpConfigJson
                              : snippetTab === "stdio"
                                ? stdioConfigJson
                                : cliCommand,
                            "snippet",
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-well px-3 py-1 text-[11px] font-semibold text-ink"
                      >
                        {copiedKey === "snippet" ? (
                          <Check className="h-3 w-3 text-success" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        )}
                        Copy snippet
                      </button>
                    </div>
                    <pre className="w-full overflow-x-auto rounded-xl border border-hairline bg-well p-3 font-mono text-[10px] text-ink">
                      {snippetTab === "http"
                        ? httpConfigJson
                        : snippetTab === "stdio"
                          ? stdioConfigJson
                          : cliCommand}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </TechDetails>
        </div>
      )}
      </div>
      </div>
    </div>
  );
}
