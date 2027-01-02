import {
  DEFAULT_PROD_API_URL,
  DEFAULT_PULSE_CONTRACT_ID,
  DEFAULT_TESTNET_RPC_URL,
  DEFAULT_WEB_APP_URL,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  TURQ_DOCS_URL,
  TURQ_EXTENSION_DOWNLOAD_URL,
  TURQ_LANDING_URL,
  TURQ_SUPPORT_EMAIL,
  USDC_SAC_TESTNET,
  friendlyAssetMeta,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "@turq/wallet-core/stroops-format";

export {
  DEFAULT_PULSE_CONTRACT_ID,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
};

export const DEFAULT_RPC_URL = DEFAULT_TESTNET_RPC_URL;
export const DEFAULT_API_URL = DEFAULT_PROD_API_URL;
export const DEFAULT_WEB_WALLET_URL = DEFAULT_WEB_APP_URL;

export const LANDING_URL = TURQ_LANDING_URL;
export const EXTENSION_DOWNLOAD_URL = TURQ_EXTENSION_DOWNLOAD_URL;
export const DOCS_URL = TURQ_DOCS_URL;
export const SUPPORT_EMAIL = TURQ_SUPPORT_EMAIL;

export type VaultAssetKey = "xlm" | "usdc";

export interface VaultAssetConfig {
  key: VaultAssetKey;
  symbol: string;
  name: string;
  sacAddress: string;
}

const xlmMeta = friendlyAssetMeta(NATIVE_XLM_SAC_TESTNET);
const usdcMeta = friendlyAssetMeta(USDC_SAC_TESTNET);

export const VAULT_ASSETS: Record<VaultAssetKey, VaultAssetConfig> = {
  xlm: {
    key: "xlm",
    symbol: xlmMeta.symbol,
    name: xlmMeta.name,
    sacAddress: NATIVE_XLM_SAC_TESTNET,
  },
  usdc: {
    key: "usdc",
    symbol: usdcMeta.symbol,
    name: usdcMeta.name,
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
