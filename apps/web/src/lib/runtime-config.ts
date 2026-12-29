import { DEFAULT_TESTNET_RPC_URL } from "@turq/wallet-core/stroops-format";

export interface TurqRuntimeEndpoints {
  apiUrl?: string;
  rpcUrl?: string;
}

declare global {
  interface Window {
    __TURQ_ENDPOINTS__?: TurqRuntimeEndpoints;
  }
}

export function getTurqApiBaseUrl(): string {
  if (typeof window !== "undefined" && window.__TURQ_ENDPOINTS__?.apiUrl) {
    return window.__TURQ_ENDPOINTS__.apiUrl.replace(/\/$/, "");
  }
  return (process.env.NEXT_PUBLIC_TURQ_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
}

export function getStellarRpcUrl(): string {
  if (typeof window !== "undefined" && window.__TURQ_ENDPOINTS__?.rpcUrl) {
    return window.__TURQ_ENDPOINTS__.rpcUrl;
  }
  return process.env.NEXT_PUBLIC_STELLAR_RPC_URL ?? DEFAULT_TESTNET_RPC_URL;
}
