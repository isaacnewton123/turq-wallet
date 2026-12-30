import {
  DEFAULT_PROD_API_URL,
  DEFAULT_TESTNET_RPC_URL,
  DEFAULT_WEB_APP_URL,
} from "@turq/wallet-core/stroops-format";
import type { RuntimeEndpointConfig } from "@/lib/extension-types";

export const ENDPOINTS_STORAGE_KEY = "turq_endpoints_v1";

declare global {
  interface Window {
    __TURQ_ENDPOINTS__?: Partial<RuntimeEndpointConfig>;
  }
}

export const DEFAULT_ENDPOINTS: RuntimeEndpointConfig = {
  apiUrl: DEFAULT_PROD_API_URL,
  rpcUrl: DEFAULT_TESTNET_RPC_URL,
  webAppUrl: DEFAULT_WEB_APP_URL,
};

let cachedEndpoints: RuntimeEndpointConfig = { ...DEFAULT_ENDPOINTS };

function normalizeUrl(url: string | undefined, fallback: string): string {
  const trimmed = url?.trim();
  if (!trimmed) return fallback;
  return trimmed.replace(/\/+$/, "");
}

function getWindowOverride(): Partial<RuntimeEndpointConfig> | null {
  if (typeof window === "undefined") return null;
  return window.__TURQ_ENDPOINTS__ ?? null;
}

export function isValidEndpointUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function getCachedEndpoints(): RuntimeEndpointConfig {
  const override = getWindowOverride();
  return {
    apiUrl: normalizeUrl(override?.apiUrl ?? cachedEndpoints.apiUrl, DEFAULT_ENDPOINTS.apiUrl),
    rpcUrl: normalizeUrl(override?.rpcUrl ?? cachedEndpoints.rpcUrl, DEFAULT_ENDPOINTS.rpcUrl),
    webAppUrl: normalizeUrl(
      override?.webAppUrl ?? cachedEndpoints.webAppUrl,
      DEFAULT_ENDPOINTS.webAppUrl,
    ),
  };
}

export function getTurqApiBaseUrl(): string {
  return getCachedEndpoints().apiUrl;
}

export function getStellarRpcUrl(): string {
  return getCachedEndpoints().rpcUrl;
}

export function getWebAppUrl(): string {
  return getCachedEndpoints().webAppUrl;
}

export function setCachedEndpoints(next: Partial<RuntimeEndpointConfig>): RuntimeEndpointConfig {
  cachedEndpoints = {
    apiUrl: normalizeUrl(next.apiUrl ?? cachedEndpoints.apiUrl, DEFAULT_ENDPOINTS.apiUrl),
    rpcUrl: normalizeUrl(next.rpcUrl ?? cachedEndpoints.rpcUrl, DEFAULT_ENDPOINTS.rpcUrl),
    webAppUrl: normalizeUrl(
      next.webAppUrl ?? cachedEndpoints.webAppUrl,
      DEFAULT_ENDPOINTS.webAppUrl,
    ),
  };
  return getCachedEndpoints();
}

export async function loadStoredEndpoints(): Promise<RuntimeEndpointConfig> {
  if (typeof browser !== "undefined" && browser.storage?.local) {
    try {
      const res = await browser.storage.local.get(ENDPOINTS_STORAGE_KEY);
      const saved = res[ENDPOINTS_STORAGE_KEY] as Partial<RuntimeEndpointConfig> | undefined;
      if (saved && typeof saved === "object") {
        return setCachedEndpoints(saved);
      }
    } catch {
      // Fallback to defaults if storage unavailable
    }
  }
  return getCachedEndpoints();
}

export async function saveStoredEndpoints(
  next: Partial<RuntimeEndpointConfig>,
): Promise<RuntimeEndpointConfig> {
  const merged = setCachedEndpoints(next);
  if (merged.apiUrl && !isValidEndpointUrl(merged.apiUrl)) {
    throw new Error("API URL must start with http:// or https://");
  }
  if (merged.rpcUrl && !isValidEndpointUrl(merged.rpcUrl)) {
    throw new Error("Soroban RPC URL must start with http:// or https://");
  }
  if (merged.webAppUrl && !isValidEndpointUrl(merged.webAppUrl)) {
    throw new Error("Web wallet URL must start with http:// or https://");
  }
  if (typeof browser !== "undefined" && browser.storage?.local) {
    await browser.storage.local.set({ [ENDPOINTS_STORAGE_KEY]: merged });
  }
  return merged;
}

export function subscribeEndpointsChanged(
  listener: (config: RuntimeEndpointConfig) => void,
): () => void {
  if (typeof browser === "undefined" || !browser.storage?.onChanged) {
    return () => {};
  }
  const onChange = (
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ) => {
    if (areaName !== "local") return;
    const delta = changes[ENDPOINTS_STORAGE_KEY]?.newValue as
      | Partial<RuntimeEndpointConfig>
      | undefined;
    if (delta && typeof delta === "object") {
      listener(setCachedEndpoints(delta));
    }
  };
  browser.storage.onChanged.addListener(onChange);
  return () => {
    browser.storage.onChanged.removeListener(onChange);
  };
}
