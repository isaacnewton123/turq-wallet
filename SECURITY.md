# Security Policy

## Supported Versions

| Version   | Supported |
| :-------- | :-------- |
| `0.1.x`   | Yes       |
| `< 0.1.0` | No        |

## Reporting a Vulnerability

Do not open a public GitHub issue for security vulnerabilities.

Email **[support@turqwallet.xyz](mailto:support@turqwallet.xyz)** with:

- Affected component (contract, relayer, MCP server, web wallet, extension, or TurqPulse)
- Clear reproduction steps or proof of concept
- Potential impact and any suggested remediation

We acknowledge reports within 48 hours and coordinate disclosure after a fix is verified and released.

## Scope

Security issues we prioritize include:

- Bypassing `TurqAccount::__check_auth` or ML-DSA-65 context separation (`turq:soroban-auth:v1`, `turq:message:v1`, and `turq:admin-proof:v1`)
- Key custody leaks, missing secret zeroization, or vault encryption flaws in `crates/turq-crypto`
- Relayer fee-sponsorship abuse or XDR validation bypasses in `crates/turq-server`
- Policy cap, allowlist, revocation, or Emergency Pause bypasses in Turq MCP
- Cross-origin injection or unauthorized signing in `apps/extension` (SEP-60 `xyz.turqwallet` / SEP-43 and legacy `window.turq` providers), `apps/web` popup flows, or `apps/pulse`

## Safe Reminders

- Turq Wallet operates on **Stellar Testnet (Protocol 30)**. Never send real Mainnet funds to Testnet contract addresses.
- Never share a 24-word recovery phrase, private key, or active `turq_tok_` token when reporting an issue.
