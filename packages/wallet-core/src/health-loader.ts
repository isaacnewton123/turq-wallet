import type { HealthResponse } from "./types";

export const DEFAULT_HEALTH_CACHE_TTL_MS = 15_000;

export type HealthRequestPriority = "high" | "low" | "auto";

export interface HealthLoadOptions {
  priority?: HealthRequestPriority;
}

export interface HealthLoaderDeps {
  getHealth: (
    baseUrl?: string,
    options?: { signal?: AbortSignal; priority?: HealthRequestPriority },
  ) => Promise<HealthResponse>;
  getBaseUrl?: () => string | undefined;
  onHealth?: (health: HealthResponse, normalizedBaseUrl: string) => void;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface HealthLoader {
  ensureHealth: (baseUrl?: string, options?: HealthLoadOptions) => Promise<HealthResponse>;
  refreshHealth: (baseUrl?: string, options?: HealthLoadOptions) => Promise<HealthResponse>;
  cancel: (baseUrl?: string) => void;
}

interface InFlightHealthEntry {
  promise: Promise<HealthResponse>;
  controller: AbortController;
  cancelled: boolean;
}

interface CachedHealthEntry {
  health: HealthResponse;
  fetchedAt: number;
}

export function normalizeHealthBaseUrl(url: string | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

export function createHealthLoader(deps: HealthLoaderDeps): HealthLoader {
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_HEALTH_CACHE_TTL_MS;
  const now = deps.now ?? Date.now;

  const inFlight = new Map<string, InFlightHealthEntry>();
  const cache = new Map<string, CachedHealthEntry>();

  const abortAndRemoveEntry = (url: string, entry: InFlightHealthEntry) => {
    entry.cancelled = true;
    inFlight.delete(url);
    entry.controller.abort();
  };

  const evictOtherEndpoints = (targetUrl: string) => {
    for (const [url, entry] of [...inFlight.entries()]) {
      if (url !== targetUrl) {
        abortAndRemoveEntry(url, entry);
      }
    }
    for (const url of [...cache.keys()]) {
      if (url !== targetUrl) {
        cache.delete(url);
      }
    }
  };

  const cancel = (baseUrl?: string) => {
    if (baseUrl !== undefined) {
      const targetUrl = normalizeHealthBaseUrl(baseUrl);
      const existing = inFlight.get(targetUrl);
      if (existing) {
        abortAndRemoveEntry(targetUrl, existing);
      }
      cache.delete(targetUrl);
      return;
    }

    for (const [url, entry] of [...inFlight.entries()]) {
      abortAndRemoveEntry(url, entry);
    }
    cache.clear();
  };

  const load = (
    baseUrl: string | undefined,
    options: HealthLoadOptions | undefined,
    forceRefresh: boolean,
  ): Promise<HealthResponse> => {
    const targetUrl = normalizeHealthBaseUrl(baseUrl ?? deps.getBaseUrl?.());
    evictOtherEndpoints(targetUrl);

    if (forceRefresh) {
      cache.delete(targetUrl);
    }

    const existing = inFlight.get(targetUrl);
    if (existing && !existing.cancelled && !existing.controller.signal.aborted) {
      return existing.promise;
    }

    if (!forceRefresh) {
      const cached = cache.get(targetUrl);
      if (cached) {
        if (now() - cached.fetchedAt < cacheTtlMs) {
          return Promise.resolve(cached.health);
        }
        cache.delete(targetUrl);
      }
    }

    const controller = new AbortController();
    const requestOptions: { signal: AbortSignal; priority?: HealthRequestPriority } =
      options?.priority
        ? { signal: controller.signal, priority: options.priority }
        : { signal: controller.signal };

    let rawPromise: Promise<HealthResponse>;
    try {
      rawPromise = deps.getHealth(baseUrl, requestOptions);
    } catch (err) {
      rawPromise = Promise.reject(err);
    }

    const entry: InFlightHealthEntry = {
      promise: Promise.resolve() as unknown as Promise<HealthResponse>,
      controller,
      cancelled: false,
    };

    const promise = rawPromise
      .then((health) => {
        if (!entry.cancelled && !controller.signal.aborted) {
          cache.set(targetUrl, { health, fetchedAt: now() });
          deps.onHealth?.(health, targetUrl);
        }
        return health;
      })
      .finally(() => {
        if (inFlight.get(targetUrl) === entry) {
          inFlight.delete(targetUrl);
        }
      });

    entry.promise = promise;
    inFlight.set(targetUrl, entry);

    return promise;
  };

  const ensureHealth = (baseUrl?: string, options?: HealthLoadOptions): Promise<HealthResponse> =>
    load(baseUrl, options, false);

  const refreshHealth = (baseUrl?: string, options?: HealthLoadOptions): Promise<HealthResponse> =>
    load(baseUrl, options, true);

  return {
    ensureHealth,
    refreshHealth,
    cancel,
  };
}
