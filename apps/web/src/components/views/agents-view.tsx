"use client";

import {
  AlertTriangle,
  Bot,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getTurqApiBaseUrl, getStellarRpcUrl } from "@/lib/runtime-config";
import {
  formatStroopsToUnits7,
  isValidCAddress,
  isValidRecipientAddress,
  parseUnits7ToStroops,
  stellarLabTxUrl,
  truncateStrKey,
} from "@/lib/stroops";
import type {
  ApprovalRecord,
  CreateTokenResponse,
  ScopedTokenSummary,
  TokenScope,
} from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

const ALL_SCOPES: Array<{ scope: TokenScope; label: string }> = [
  { scope: "read:balances", label: "read:balances" },
  { scope: "read:policy", label: "read:policy" },
  { scope: "read:audit", label: "read:audit" },
  { scope: "read:dapps", label: "read:dapps" },
  { scope: "read:activity", label: "read:activity" },
  { scope: "propose:transfer", label: "propose:transfer" },
  { scope: "propose:contract_call", label: "propose:contract_call" },
];

type SnippetTab = "http" | "stdio" | "cli";

export function AgentsView() {
  const {
    identity,
    accountInfo,
    approvals,
    openAgentApprovalModal,
    refreshWalletState,
    announceNotice,
  } = useWallet();

  // Create scoped token form state
  const [label, setLabel] = useState("Claude Desktop Agent");
  const [scopes, setScopes] = useState<TokenScope[]>(ALL_SCOPES.map((s) => s.scope));
  const [perTxXlm, setPerTxXlm] = useState("25");
  const [dailyXlm, setDailyXlm] = useState("100");
  const [allowedRecipientsText, setAllowedRecipientsText] = useState("");
  const [allowedContractsText, setAllowedContractsText] = useState("");
  const [ttlSeconds, setTtlSeconds] = useState<number>(86_400);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<CreateTokenResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("http");

  // Token list state
  const [tokens, setTokens] = useState<ScopedTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokensError, setTokensError] = useState<string | null>(null);

  const loadTokens = useCallback(async () => {
    if (!identity?.c_address) return;
    setTokensLoading(true);
    setTokensError(null);
    try {
      const list = await turqApi.listTokens(identity.c_address, (m, p, b) =>
        cryptoWorker.signAdminProof(m, p, b),
      );
      setTokens(list);
    } catch (err) {
      setTokensError(formatActionableError(err));
    } finally {
      setTokensLoading(false);
    }
  }, [identity]);

  useEffect(() => {
    const cAddr = identity?.c_address;
    if (!cAddr) return;
    let active = true;
    void turqApi
      .listTokens(cAddr, (m, p, b) => cryptoWorker.signAdminProof(m, p, b))
      .then((list) => {
        if (active) {
          setTokens(list);
          setTokensError(null);
        }
      })
      .catch((err) => {
        if (active) setTokensError(formatActionableError(err));
      });
    return () => {
      active = false;
    };
  }, [identity]);

  if (!identity) return null;

  const isFrozen = accountInfo?.is_frozen ?? false;
  const pendingApprovals = approvals.filter((a) => a.status === "PENDING_APPROVAL");
  const historyApprovals = approvals.filter((a) => a.status !== "PENDING_APPROVAL");

  const toggleScope = (scope: TokenScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleCopy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(tag);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createBusy) return;
    setCreateError(null);

    if (scopes.length === 0) {
      setCreateError("Select at least one permission scope.");
      return;
    }

    let perTxStroops: bigint;
    let dailyStroops: bigint;
    try {
      perTxStroops = parseUnits7ToStroops(perTxXlm);
      dailyStroops = parseUnits7ToStroops(dailyXlm);
    } catch (err) {
      setCreateError(formatActionableError(err));
      return;
    }
    if (perTxStroops > dailyStroops) {
      setCreateError("Per-transaction cap cannot exceed the 24-hour daily cap.");
      return;
    }

    const recipients = allowedRecipientsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const r of recipients) {
      if (!isValidRecipientAddress(r)) {
        setCreateError(`Invalid allowlisted recipient "${r}" (must be G… or C…).`);
        return;
      }
    }

    const contracts = allowedContractsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const c of contracts) {
      if (!isValidCAddress(c)) {
        setCreateError(`Invalid allowlisted contract "${c}" (must be C…).`);
        return;
      }
    }

    setCreateBusy(true);
    try {
      const created = await turqApi.createScopedToken(
        {
          c_address: identity.c_address,
          label: label.trim() || "AI Agent",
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
      announceNotice("success", `Issued scoped agent token "${created.token.label}".`);
      await loadTokens();
    } catch (err) {
      setCreateError(formatActionableError(err));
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
        `Revoked token "${tok.label}" and cancelled ${res.cancelled_approvals} pending proposal(s).`,
      );
      await Promise.all([loadTokens(), refreshWalletState()]);
    } catch (err) {
      announceNotice("error", formatActionableError(err));
    }
  };

  const handleRejectQueueItem = async (approval: ApprovalRecord) => {
    try {
      await turqApi.rejectApproval(
        approval.approval_id,
        "Rejected by owner in AI Agents queue",
        (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      );
      announceNotice("info", `Rejected agent proposal ${approval.approval_id}.`);
      await refreshWalletState();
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

  const cliCommand = `TURQ_AGENT_TOKEN="${activeBearer}" TURQ_MCP_URL="${mcpHttpUrl}" cargo run -p turq-agent-demo`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink">AI Agent Pairing & Live Approval Queue</h1>
          <p className="text-sm text-muted">
            Issue revocable, budget-capped <code className="font-mono text-turq">turq_tok_…</code> tokens for MCP clients. Agents can inspect state and queue proposals—never sign ML-DSA-65 keys.
          </p>
        </div>
        {isFrozen && (
          <span className="rounded-full border border-danger/50 bg-danger/15 px-3 py-1 font-mono text-xs font-semibold text-danger">
            FROZEN — AGENT PROPOSALS BLOCKED
          </span>
        )}
      </div>

      {/* Live SSE Pending Approval Queue */}
      <section
        data-testid="agent-pending-queue"
        className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-turq" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink">
              Real-Time Agent Approval Queue (SSE)
            </h2>
          </div>
          <span
            data-testid="pending-approvals-count"
            className="rounded-full border border-hairline bg-elevated px-2.5 py-0.5 font-mono text-xs text-ink"
          >
            {pendingApprovals.length} Pending
          </span>
        </div>

        {pendingApprovals.length === 0 ? (
          <p className="text-xs text-muted">
            No pending AI agent requests. Proposals submitted over Streamable HTTP <code className="font-mono">/mcp</code> or Stdio appear here immediately via Server-Sent Events.
          </p>
        ) : (
          <div className="space-y-3">
            {pendingApprovals.map((item) => (
              <div
                key={item.approval_id}
                data-testid={`pending-approval-${item.approval_id}`}
                className="rounded-xl border border-caution/40 bg-obsidian/70 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-caution">
                        {item.approval_id}
                      </span>
                      <span className="rounded border border-hairline bg-elevated px-2 py-0.5 font-mono text-[10px] text-ink">
                        {item.method}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-medium text-ink">{item.summary}</p>
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-muted">
                      Amount: {formatStroopsToUnits7(item.amount_stroops)} · Contract:{" "}
                      {truncateStrKey(item.asset_or_contract, 6, 6)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/approve/${encodeURIComponent(item.approval_id)}`}
                      className="rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:border-turq/60"
                    >
                      Inspect Full XDR
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleRejectQueueItem(item)}
                      className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/20"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      onClick={() => void openAgentApprovalModal(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-turq px-3.5 py-1.5 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Approve & Sign (ML-DSA)
                    </button>
                  </div>
                </div>

                {item.risk_flags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-caution" aria-hidden="true" />
                    {item.risk_flags.map((flag) => (
                      <span
                        key={flag}
                        className="rounded border border-caution/50 bg-caution/10 px-2 py-0.5 font-mono text-[10px] text-caution"
                      >
                        {flag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Connect AI Agent Form */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-turq" aria-hidden="true" />
          <h2 className="text-base font-semibold text-ink">Issue Scoped Agent Token</h2>
        </div>

        <form onSubmit={(e) => void handleCreateToken(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2">
              <label htmlFor="agent-label" className="block text-xs font-medium text-ink">
                Agent Label
              </label>
              <input
                id="agent-label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 text-xs text-ink"
              />
            </div>

            <div>
              <label htmlFor="agent-pertx" className="block text-xs font-medium text-ink">
                Per-Tx Cap (XLM)
              </label>
              <input
                id="agent-pertx"
                type="text"
                inputMode="decimal"
                value={perTxXlm}
                onChange={(e) => setPerTxXlm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs tabular-nums text-ink"
              />
            </div>

            <div>
              <label htmlFor="agent-daily" className="block text-xs font-medium text-ink">
                24h Rolling Cap (XLM)
              </label>
              <input
                id="agent-daily"
                type="text"
                inputMode="decimal"
                value={dailyXlm}
                onChange={(e) => setDailyXlm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs tabular-nums text-ink"
              />
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-ink">Permission Scopes</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {ALL_SCOPES.map((item) => (
                <label
                  key={item.scope}
                  htmlFor={`scope-${item.scope}`}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-hairline bg-obsidian/80 px-3 py-1.5 font-mono text-[11px] text-ink"
                >
                  <input
                    id={`scope-${item.scope}`}
                    type="checkbox"
                    checked={scopes.includes(item.scope)}
                    onChange={() => toggleScope(item.scope)}
                    className="h-3.5 w-3.5 accent-[#14D8C4]"
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="agent-recipients" className="block text-xs font-medium text-ink">
                Allowlisted Recipients (Optional)
              </label>
              <input
                id="agent-recipients"
                type="text"
                value={allowedRecipientsText}
                onChange={(e) => setAllowedRecipientsText(e.target.value)}
                placeholder="G…, C… (empty = any)"
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs text-ink"
              />
            </div>

            <div>
              <label htmlFor="agent-contracts" className="block text-xs font-medium text-ink">
                Allowlisted Contracts (Optional)
              </label>
              <input
                id="agent-contracts"
                type="text"
                value={allowedContractsText}
                onChange={(e) => setAllowedContractsText(e.target.value)}
                placeholder="C… (empty = any)"
                className="mt-1 w-full rounded-lg border border-hairline bg-obsidian px-3 py-2 font-mono text-xs text-ink"
              />
            </div>

            <div>
              <label htmlFor="agent-ttl" className="block text-xs font-medium text-ink">
                Token Expiration
              </label>
              <select
                id="agent-ttl"
                value={ttlSeconds}
                onChange={(e) => setTtlSeconds(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs text-ink"
              >
                <option value={3600}>1 hour</option>
                <option value={86400}>24 hours</option>
                <option value={604800}>7 days</option>
                <option value={2592000}>30 days</option>
              </select>
            </div>
          </div>

          {createError && (
            <div role="alert" className="rounded-lg border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
              {createError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={createBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-turq px-5 py-2 text-xs font-semibold text-obsidian transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {createBusy ? "Signing Admin Proof…" : "Issue Scoped Token (ML-DSA-65 Proof)"}
            </button>
          </div>
        </form>

        {issuedToken && (
          <div
            data-testid="issued-token-panel"
            className="rounded-xl border border-turq/50 bg-obsidian/90 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-turq">
                  One-Time Bearer Token Reveal — Save Now
                </p>
                <p className="text-[11px] text-muted">
                  Only the SHA-256 hash is stored in SQLite. You cannot retrieve this raw token again.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy(issuedToken.raw_token, "raw_token")}
                className="inline-flex items-center gap-1.5 rounded-md border border-turq/40 bg-turq/10 px-3 py-1.5 text-xs font-semibold text-turq"
              >
                {copiedKey === "raw_token" ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copiedKey === "raw_token" ? "Copied Token" : "Copy Token"}
              </button>
            </div>

            <code
              data-testid="issued-raw-token"
              className="block break-all rounded-lg border border-hairline bg-slate-panel p-3 font-mono text-xs text-turq"
              translate="no"
            >
              {issuedToken.raw_token}
            </code>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-hairline bg-slate-panel p-0.5 text-[11px]">
                  {(
                    [
                      ["http", "Streamable HTTP MCP"],
                      ["stdio", "Local Stdio MCP"],
                      ["cli", "Headless Demo CLI"],
                    ] as const
                  ).map(([id, text]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSnippetTab(id)}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        snippetTab === id ? "bg-elevated text-turq" : "text-muted hover:text-ink"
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
                  className="inline-flex items-center gap-1 rounded border border-hairline bg-elevated px-2.5 py-1 text-[11px] text-ink"
                >
                  {copiedKey === "snippet" ? (
                    <Check className="h-3 w-3 text-turq" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  Copy Config
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-hairline bg-slate-panel p-3 font-mono text-[11px] text-ink">
                {snippetTab === "http"
                  ? httpConfigJson
                  : snippetTab === "stdio"
                    ? stdioConfigJson
                    : cliCommand}
              </pre>
            </div>
          </div>
        )}
      </section>

      {/* Active & Revoked Scoped Tokens */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-ink">Issued Agent Tokens</h2>
          <button
            type="button"
            onClick={() => void loadTokens()}
            disabled={tokensLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:border-turq/60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${tokensLoading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh Tokens
          </button>
        </div>

        {tokensError && (
          <p role="alert" className="text-xs text-danger">
            {tokensError}
          </p>
        )}

        {tokens.length === 0 ? (
          <p className="text-xs text-muted">No scoped AI agent tokens issued yet.</p>
        ) : (
          <div className="space-y-3">
            {tokens.map((tok) => (
              <div
                key={tok.token_id}
                data-testid={`token-row-${tok.token_id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-obsidian/70 p-4 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">{tok.label}</span>
                    <span className="font-mono text-muted">{tok.token_id}</span>
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                        tok.revoked_at
                          ? "border-danger/50 bg-danger/10 text-danger"
                          : "border-turq/40 bg-turq/10 text-turq"
                      }`}
                    >
                      {tok.revoked_at ? "REVOKED" : "ACTIVE"}
                    </span>
                  </div>
                  <p className="font-mono tabular-nums text-muted">
                    24h Used+Pending: {formatStroopsToUnits7(tok.daily_spent_or_pending_stroops)} /{" "}
                    {formatStroopsToUnits7(tok.daily_limit_stroops)} XLM · Per-Tx Cap:{" "}
                    {formatStroopsToUnits7(tok.per_tx_limit_stroops)} XLM
                  </p>
                </div>

                {!tok.revoked_at && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeToken(tok)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-danger/50 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Revoke Token
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Historical Agent Proposals */}
      {historyApprovals.length > 0 && (
        <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-3">
          <h2 className="text-base font-semibold text-ink">Resolved Agent Proposal History</h2>
          <div className="space-y-2 text-xs">
            {historyApprovals.map((item) => (
              <div
                key={item.approval_id}
                data-testid={`history-approval-${item.approval_id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-obsidian/60 px-3.5 py-2.5"
              >
                <div>
                  <span className="font-mono font-semibold text-ink">{item.approval_id}</span>
                  <span className="ml-2 text-muted">{item.summary}</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="rounded border border-hairline bg-elevated px-2 py-0.5 font-mono text-[10px] text-ink">
                    {item.status}
                  </span>
                  {item.tx_hash && (
                    <a
                      href={stellarLabTxUrl(item.tx_hash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-turq hover:underline"
                    >
                      {item.tx_hash.slice(0, 8)}…
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
