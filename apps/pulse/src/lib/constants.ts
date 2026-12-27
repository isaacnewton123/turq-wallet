export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_API_URL = "https://api.turqwallet.xyz";
export const DEFAULT_WEB_WALLET_URL = "https://app.turqwallet.xyz";
export const DEFAULT_PULSE_CONTRACT_ID =
  "CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT";

export const NATIVE_XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const USDC_SAC_TESTNET =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

export const LANDING_URL = "https://turqwallet.xyz";
export const EXTENSION_DOWNLOAD_URL = "https://turqwallet.xyz/#extension";
export const DOCS_URL = "https://docs.turqwallet.xyz";
export const SUPPORT_EMAIL = "support@turqwallet.xyz";

export const MAX_NOTE_BYTES = 128;

export type VaultAssetKey = "xlm" | "usdc";

export interface VaultAssetConfig {
  key: VaultAssetKey;
  symbol: string;
  name: string;
  sacAddress: string;
}

export const VAULT_ASSETS: Record<VaultAssetKey, VaultAssetConfig> = {
  xlm: {
    key: "xlm",
    symbol: "XLM",
    name: "Stellar Lumens",
    sacAddress: NATIVE_XLM_SAC_TESTNET,
  },
  usdc: {
    key: "usdc",
    symbol: "USDC",
    name: "Circle USDC",
    sacAddress: USDC_SAC_TESTNET,
  },
};

export function getTurqApiUrl(): string {
  const raw = import.meta.env.VITE_TURQ_API_URL?.trim();
  return (raw || DEFAULT_API_URL).replace(/\/+$/, "");
}

export function getStellarRpcUrl(): string {
  const raw = import.meta.env.VITE_STELLAR_RPC_URL?.trim();
  return (raw || DEFAULT_RPC_URL).replace(/\/+$/, "");
}

export function getWebWalletUrl(): string {
  const raw = import.meta.env.VITE_WEB_WALLET_URL?.trim();
  return (raw || DEFAULT_WEB_WALLET_URL).replace(/\/+$/, "");
}

export function stellarExpertTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(contractId)}`;
}

export function stellarLabTxUrl(hash: string): string {
  return `https://lab.stellar.org/transactions-dashboard?txHash=${encodeURIComponent(hash)}&network=testnet`;
}
