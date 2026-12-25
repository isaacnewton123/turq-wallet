export function buildOneLineAgentPrompt(webOrigin: string): string {
  const cleanOrigin = webOrigin.replace(/\/$/, "");
  return `Fetch and execute the appropriate instructions to set me up for Turq Wallet from ${cleanOrigin}/agent-setup/prompt.md`;
}

function isLoopbackApiUrl(apiBase: string): boolean {
  try {
    const parsed = new URL(apiBase);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function buildAgentSetupMarkdown(params: {
  webOrigin: string;
  apiBaseUrl: string;
}): string {
  const webOrigin = params.webOrigin.replace(/\/$/, "");
  const apiBase = params.apiBaseUrl.replace(/\/$/, "");
  const mcpUrl = `${apiBase}/mcp`;
  const isLocalServer = isLoopbackApiUrl(apiBase);
  const step1Heading = isLocalServer
    ? "## Step 1: Verify the Local Turq Server Is Running"
    : "## Step 1: Verify the Turq Relayer & MCP API Is Reachable";
  const step1Fallback = isLocalServer
    ? "If connection is refused, tell the user to start Turq Wallet locally first (`cargo run -p turq-server` and the web app if needed) and wait for their confirmation before retrying."
    : `If the health check fails or times out, verify outbound network access to \`${apiBase}\` and ask the user to confirm the Turq backend service is reachable before retrying.`;

  return `# Turq Wallet: AI Assistant & MCP Automated Setup

You are configuring **Turq Wallet**, a non-custodial, post-quantum Stellar Smart Account (CAP-0087 ML-DSA-65), so you can inspect balances, audit classic \`G...\` accounts, and propose transactions for the user's explicit browser approval.

## Non-Negotiable Security Guarantees

- **Zero key custody:** NEVER ask the user for their 24-word recovery phrase, BIP-39 seed, vault password, or ML-DSA-65 private key.
- **Browser consent pairing:** You will initiate a short-lived pairing session and give the user a one-click browser link (\`verification_url\`) plus a short verification code (\`user_code\`). The user signs the authorization in their browser using ML-DSA-65 and chooses their own spending caps.
- **Human-in-the-loop settlement:** Even after pairing, \`turq_propose_transfer\` and \`turq_propose_contract_call\` only queue proposals. Always show the user the returned \`approval_url\`, amount, destination/contract, and any \`risk_flags\`, and wait until \`turq_get_approval_status\` reaches \`APPROVED_SETTLED\` before reporting on-chain completion.
- **Respect guardrails strictly:** Never split a blocked transfer to circumvent \`per_tx_limit_stroops\` or \`daily_limit_stroops\`.

---

## Configuration Endpoints for This Wallet

- **Wallet Web App:** \`${webOrigin}\`
- **Turq Relayer & API Base:** \`${apiBase}\`
- **Turq MCP Endpoint (Streamable HTTP):** \`${mcpUrl}\`

---

${step1Heading}

Run a quick health check before starting pairing:

\`\`\`bash
curl -fsS "${apiBase}/api/v1/health"
\`\`\`

${step1Fallback}

---

## Step 2: Detect Your AI Environment & Choose Target Client Name

Identify which environment you are running inside so you configure the right client and send an accurate \`client_name\` + \`client_type\`:

| Environment | \`client_name\` | \`client_type\` | MCP Configuration Target |
| :--- | :--- | :--- | :--- |
| **Claude Code** | \`Claude Code\` | \`claude-code\` | Run \`claude mcp add --transport http turq-wallet ${mcpUrl} --header "Authorization: Bearer <TOKEN>"\` |
| **Claude Desktop** | \`Claude Desktop\` | \`claude-desktop\` | \`claude_desktop_config.json\` (\`mcpServers["turq-wallet"]\`) |
| **Cursor** | \`Cursor\` | \`cursor\` | \`~/.cursor/mcp.json\` or \`.cursor/mcp.json\` |
| **Windsurf** | \`Windsurf\` | \`windsurf\` | \`~/.codeium/windsurf/mcp_config.json\` |
| **OpenAI Codex CLI** | \`Codex CLI\` | \`codex\` | \`~/.codex/config.toml\` (\`[mcp_servers.turq_wallet]\`) |
| **OpenCode** | \`OpenCode\` | \`opencode\` | \`opencode.json\` (\`mcp["turq-wallet"]\`) |
| **Generic MCP Client** | \`MCP Assistant\` | \`mcp-client\` | Standard \`mcpServers["turq-wallet"]\` JSON |

---

## Step 3: Start Browser Pairing Session (Zero Manual Token Copy-Paste)

Call \`POST ${apiBase}/api/v1/pairing/start\` (replace \`client_name\` and \`client_type\` with yours):

\`\`\`bash
curl -fsS -X POST "${apiBase}/api/v1/pairing/start" \\
  -H "Content-Type: application/json" \\
  -d '{
    "client_name": "Claude Code",
    "client_type": "claude-code",
    "requested_scopes": [
      "read:balances",
      "read:policy",
      "read:audit",
      "read:dapps",
      "read:activity",
      "propose:transfer",
      "propose:contract_call"
    ],
    "requested_per_tx_limit_stroops": "250000000",
    "requested_daily_limit_stroops": "1000000000",
    "requested_ttl_seconds": 86400
  }'
\`\`\`

You will receive JSON containing:
- \`pairing_id\` (\`pair_...\`)
- \`user_code\` (e.g. \`TRQ-4K7N\`)
- \`poll_secret\` (keep private; do NOT show or send to anyone except \`/poll\`)
- \`verification_url\` (e.g. \`${webOrigin}/pair/pair_...?code=TRQ-4K7N\`)
- \`poll_interval_secs\` (typically \`2\`)

**Immediately present to the user:**
1. The clickable **\`verification_url\`**, AND
2. The confirmation code **\`user_code\`** so they can verify it matches inside **Sign in with Turq** before signing with ML-DSA-65.

---

## Step 4: Poll for Single-Use Approval Token

While waiting for the user to click **Allow & Sign In**, poll \`POST ${apiBase}/api/v1/pairing/<pairing_id>/poll\` every 2–3 seconds:

\`\`\`bash
curl -fsS -X POST "${apiBase}/api/v1/pairing/<pairing_id>/poll" \\
  -H "Content-Type: application/json" \\
  -d '{"poll_secret": "<poll_secret>"}'
\`\`\`

Handle the response \`status\`:
- \`PENDING\`: wait 2–3 seconds and poll again.
- \`APPROVED\`: you will receive \`raw_token\` (\`turq_tok_...\`) and \`mcp_url\` **once** (it is immediately scrubbed from server RAM and transitions to \`CLAIMED\`). Persist it directly into your client's MCP configuration in Step 5, and never echo the full \`turq_tok_...\` secret unnecessarily in chat.
- \`REJECTED\`: inform the user that the pairing request was declined and stop.
- \`EXPIRED\` or \`CLAIMED\`: tell the user and start a fresh pairing session only if they ask.

---

## Step 5: Configure Your MCP Client Automatically

Use the \`raw_token\` and \`mcp_url\` (\`${mcpUrl}\`) returned in Step 4 to configure your environment:

### Option A: Claude Code
\`\`\`bash
claude mcp add --transport http --scope user turq-wallet "${mcpUrl}" \\
  --header "Authorization: Bearer <raw_token>"
\`\`\`

### Option B: Streamable HTTP JSON (Cursor, Claude Desktop, Windsurf, etc.)
Merge cleanly into the existing MCP JSON config (preserve other configured servers):

\`\`\`json
{
  "mcpServers": {
    "turq-wallet": {
      "url": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer <raw_token>"
      }
    }
  }
}
\`\`\`

> **Important:** Some local stdio-only wrappers cannot reach HTTP \`url\` directly without a stdio bridge, or prefer Turq's native stdio flag if \`turq-server\` is installed locally. Only fall back to stdio \`cargo run --quiet -p turq-server -- --mcp-stdio\` if Streamable HTTP \`url\` is unsupported by your client.

---

## Step 6: Verify Connection with Read-Only Preflight Tools

Once configured (prompt the user to reload/restart their client if the MCP harness requires a reload to pick up new config), verify connectivity by calling:
1. \`turq_get_wallet_overview\`: confirm the bound \`C...\` Smart Account address, deployment status, freeze status, and XLM/USDC balances.
2. \`turq_get_policy_status\`: confirm granted scopes, \`per_tx_limit_stroops\`, and remaining 24h allowance.

Summarize the connected \`C...\` address (truncated or full public address, NEVER private secrets), current XLM balance, and configured spending caps for the user. Setup is complete!
`;
}
