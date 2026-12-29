# TurqPulse (`apps/pulse`)

Standalone Stellar Protocol 30 savings vault app for Native XLM SAC and Circle USDC SAC balances, deposits, and withdrawals.

- Live URL: [https://pulse.turqwallet.xyz](https://pulse.turqwallet.xyz)
- Contract ID: `CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`
- Wallet connectivity: `window.turq` browser extension provider, with fallback to `https://app.turqwallet.xyz` popups

## Environment variables

Optional Vite build/runtime overrides (unset or empty values fall back to the defaults below):

```env
VITE_TURQ_API_URL=https://api.turqwallet.xyz
VITE_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
VITE_WEB_WALLET_URL=https://app.turqwallet.xyz
```

## Scripts

Run with `bun` inside `apps/pulse`:

```bash
bun install
bun run dev        # Local server on http://localhost:3200
bun run typecheck  # tsc --noEmit
bun run test       # Vitest unit tests
bun run build      # Production Vite build into dist/
```
