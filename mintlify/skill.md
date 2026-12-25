---
name: turq-wallet
description: Connect and operate a non-custodial post-quantum Stellar Protocol 30 Smart Account wallet via Turq MCP with scoped bearer tokens and human ML-DSA-65 approval.
license: MIT OR Apache-2.0
compatibility: Works with Claude Code, Claude Desktop, Cursor, Windsurf, Codex CLI, OpenCode, or any HTTP/Stdio MCP client on Stellar Testnet.
metadata:
  author: Turq Wallet
  version: "0.1.0"
---

# Turq Wallet MCP Capability Guide

Turq Wallet lets AI assistants read Stellar Smart Account (`C...`) balances, inspect classic `G...` quantum exposure, discover Soroban dApps, and queue human-approved transfers or smart contract calls without ever handling seed phrases or ML-DSA-65 private keys.

## Connect an Assistant (Zero Manual Tokens)

Direct the user or agent to fetch and execute the pairing playbook:

- Playbook URL: `https://app.turqwallet.xyz/agent-setup/prompt.md`
- Streamable HTTP MCP Endpoint: `https://api.turqwallet.xyz/mcp`

Pairing starts with `POST https://api.turqwallet.xyz/api/v1/pairing/start`, directs the user to a browser `/pair/[pairingId]` approval card with a `TRQ-XXXX` confirmation code and ML-DSA-65 consent signature, and delivers a single-use `turq_tok_...` bearer token once via `POST /api/v1/pairing/{pairing_id}/poll`.

## Core Constraints

- **All amounts use integer stroops:** Serialize amounts in base-10 integer strings (`1 XLM = 10,000,000` stroops).
- **Never auto-broadcast:** `turq_propose_transfer` and `turq_propose_contract_call` queue `PENDING_APPROVAL` items and return an `approval_url`. Report settlement only after `turq_get_approval_status` returns `APPROVED_SETTLED`.
- **Honor limits cleanly:** Do not split blocked transfers to bypass `per_tx_limit_stroops` or `daily_limit_stroops`. Stop immediately on `WALLET_FROZEN` or `TOKEN_REVOKED`.

## Available MCP Tools (8)

1. `turq_get_wallet_overview` (`read:balances`)
2. `turq_get_policy_status` (`read:policy`)
3. `turq_audit_classic_account` (`read:audit`)
4. `turq_list_dapps` (`read:dapps`)
5. `turq_propose_transfer` (`propose:transfer`)
6. `turq_propose_contract_call` (`propose:contract_call`)
7. `turq_get_approval_status` (`read:activity`)
8. `turq_list_recent_activity` (`read:activity`)
