import type { HealthResponse } from "./types";

export const DEFAULT_HEALTH_CACHE_TTL_MS = 15_000;

export type HealthRequestPriority = "high" | "low" | "auto";

export interface HealthLoadOptions {
  priority?: HealthRequestPriority;
  signal?: AbortSignal;
}

export interface HealthLoaderDeps<T = HealthResponse> {
  getHealth: (
    baseUrl?: string,
    options?: { signal?: AbortSignal; priority?: HealthRequestPriority },
  ) => Promise<T>;
  getBaseUrl?: () => string | undefined;
  onHealth?: (health: T, normalizedBaseUrl: string) => void;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface HealthLoader<T = HealthResponse> {
  ensureHealth: (baseUrl?: string, options?: HealthLoadOptions) => Promise<T>;
  refreshHealth: (baseUrl?: string, options?: HealthLoadOptions) => Promise<T>;
  cancel: (baseUrl?: string) => void;
}

interface InFlightHealthEntry<T = HealthResponse> {
  promise: Promise<T>;
  controller: AbortController;
  cancelled: boolean;
  unboundedWaiters: number;
  signalWaiters: Set<AbortSignal>;
}

interface CachedHealthEntry<T = HealthResponse> {
  health: T;
  fetchedAt: number;
}

function createAbortError(reason?: unknown): Error {
  const err = new Error(
    "Health check cancelled",
    reason !== undefined ? { cause: reason } : undefined,
  );
  err.name = "AbortError";
  return err;
}

export function normalizeHealthBaseUrl(url: string | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

export function createHealthLoader<T = HealthResponse>(deps: HealthLoaderDeps<T>): HealthLoader<T> {
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_HEALTH_CACHE_TTL_MS;
  const now = deps.now ?? Date.now;

  const inFlight = new Map<string, InFlightHealthEntry<T>>();
  const cache = new Map<string, CachedHealthEntry<T>>();

  const abortAndRemoveEntry = (url: string, entry: InFlightHealthEntry<T>) => {
    entry.cancelled = true;
    inFlight.delete(url);
    entry.controller.abort();
  };

  const attachWaiter = (
    targetUrl: string,
    entry: InFlightHealthEntry<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> => {
    if (!callerSignal) {
      entry.unboundedWaiters += 1;
      return entry.promise;
    }

    entry.signalWaiters.add(callerSignal);
    return new Promise<T>((resolve, reject) => {
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.signalWaiters.delete(callerSignal);
        if (
          entry.unboundedWaiters === 0 &&
          entry.signalWaiters.size === 0 &&
          inFlight.get(targetUrl) === entry
        ) {
          abortAndRemoveEntry(targetUrl, entry);
        }
        reject(createAbortError(callerSignal.reason));
      };

      callerSignal.addEventListener("abort", onAbort, { once: true });

      entry.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          callerSignal.removeEventListener("abort", onAbort);
          entry.signalWaiters.delete(callerSignal);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          callerSignal.removeEventListener("abort", onAbort);
          entry.signalWaiters.delete(callerSignal);
          reject(err);
        },
      );
    });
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
  ): Promise<T> => {
    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError(options.signal.reason));
    }

    const targetUrl = normalizeHealthBaseUrl(baseUrl ?? deps.getBaseUrl?.());
    evictOtherEndpoints(targetUrl);

    if (forceRefresh) {
      cache.delete(targetUrl);
    }

    const existing = inFlight.get(targetUrl);
    if (existing && !existing.cancelled && !existing.controller.signal.aborted) {
      return attachWaiter(targetUrl, existing, options?.signal);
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

    let rawPromise: Promise<T>;
    try {
      rawPromise = deps.getHealth(baseUrl, requestOptions);
    } catch (err) {
      rawPromise = Promise.reject(err);
    }

    const entry: InFlightHealthEntry<T> = {
      promise: Promise.resolve() as unknown as Promise<T>,
      controller,
      cancelled: false,
      unboundedWaiters: 0,
      signalWaiters: new Set(),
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

    return attachWaiter(targetUrl, entry, options?.signal);
  };

  const ensureHealth = (baseUrl?: string, options?: HealthLoadOptions): Promise<T> =>
    load(baseUrl, options, false);

  const refreshHealth = (baseUrl?: string, options?: HealthLoadOptions): Promise<T> =>
    load(baseUrl, options, true);

  return {
    ensureHealth,
    refreshHealth,
    cancel,
  };
}
