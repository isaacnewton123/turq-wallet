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

Install dependencies from the repository root with `pnpm`, then run scripts in `apps/pulse` (or use the root `pnpm pulse:*` scripts):

```bash
# From the repository root
pnpm install

# From apps/pulse (or via root `pnpm pulse:lint`, `pnpm pulse:typecheck`, `pnpm pulse:test`, `pnpm pulse:build`)
pnpm dev        # Local server on http://localhost:3200
pnpm lint       # ESLint (--max-warnings=0)
pnpm typecheck  # tsc --noEmit
pnpm test       # Vitest unit tests
pnpm build      # Production Vite build into dist/
```
