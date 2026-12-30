import {
  DEFAULT_PROD_API_URL,
  DEFAULT_TESTNET_RPC_URL,
  DEFAULT_WEB_APP_URL,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "@turq/wallet-core/stroops-format";

export {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
};

export const DEFAULT_RPC_URL = DEFAULT_TESTNET_RPC_URL;
export const DEFAULT_API_URL = DEFAULT_PROD_API_URL;
export const DEFAULT_WEB_WALLET_URL = DEFAULT_WEB_APP_URL;
export const DEFAULT_PULSE_CONTRACT_ID =
  "CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT";

export const LANDING_URL = "https://turqwallet.xyz";
export const EXTENSION_DOWNLOAD_URL = "https://turqwallet.xyz/#extension";
export const DOCS_URL = "https://docs.turqwallet.xyz";
export const SUPPORT_EMAIL = "support@turqwallet.xyz";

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
    name: "USD Coin",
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
