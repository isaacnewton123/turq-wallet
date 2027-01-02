import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HEALTH_CACHE_TTL_MS,
  createHealthLoader,
  normalizeHealthBaseUrl,
} from "../health-loader";
import type { HealthResponse } from "../types";

function makeHealth(protocolVersion = 30, factoryId = "CFACTORY_1"): HealthResponse {
  return {
    status: "ok",
    network: "testnet",
    protocol_version: protocolVersion,
    rpc_healthy: true,
    latest_ledger: 123_456,
    relayer_address: "GRELAYER1111111111111111111111111111111111111111111111111",
    relayer_balance_stroops: "1000000000",
    factory_contract_id: factoryId,
    pulse_contract_id: "CPULSE_1",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createHealthLoader", () => {
  it("normalizes trailing slashes and deduplicates concurrent requests per base URL", async () => {
    expect(normalizeHealthBaseUrl(" https://api.turqwallet.xyz/// ")).toBe(
      "https://api.turqwallet.xyz",
    );

    const deferred = createDeferred<HealthResponse>();
    const getHealth = vi.fn(() => deferred.promise);
    const onHealth = vi.fn();
    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
      onHealth,
    });

    const p1 = loader.ensureHealth(undefined, { priority: "low" });
    const p2 = loader.ensureHealth("https://api.turqwallet.xyz/");
    const p3 = loader.refreshHealth("https://api.turqwallet.xyz");

    expect(getHealth).toHaveBeenCalledTimes(1);
    expect(getHealth).toHaveBeenCalledWith(undefined, {
      signal: expect.any(AbortSignal),
      priority: "low",
    });

    const health = makeHealth(30);
    deferred.resolve(health);

    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([health, health, health]);
    expect(onHealth).toHaveBeenCalledTimes(1);
    expect(onHealth).toHaveBeenCalledWith(health, "https://api.turqwallet.xyz");
  });

  it("caches successful health responses within the freshness window and expires after TTL", async () => {
    let clock = 1_000;
    const h1 = makeHealth(30, "CFACTORY_1");
    const h2 = makeHealth(31, "CFACTORY_2");
    const getHealth =
      vi.fn<
        (
          baseUrl?: string,
          options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
        ) => Promise<HealthResponse>
      >();
    getHealth.mockResolvedValueOnce(h1).mockResolvedValueOnce(h2);

    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
      now: () => clock,
    });

    await expect(loader.ensureHealth()).resolves.toEqual(h1);
    expect(getHealth).toHaveBeenCalledTimes(1);

    // Within TTL: returns cached response without a network call
    clock += DEFAULT_HEALTH_CACHE_TTL_MS - 1;
    await expect(loader.ensureHealth()).resolves.toEqual(h1);
    expect(getHealth).toHaveBeenCalledTimes(1);

    // Past TTL: issues a fresh request
    clock += 1;
    await expect(loader.ensureHealth()).resolves.toEqual(h2);
    expect(getHealth).toHaveBeenCalledTimes(2);
  });

  it("bypasses the freshness cache on forced refreshHealth", async () => {
    const h1 = makeHealth(30, "CFACTORY_1");
    const h2 = makeHealth(31, "CFACTORY_2");
    const getHealth = vi
      .fn<
        (
          baseUrl?: string,
          options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
        ) => Promise<HealthResponse>
      >()
      .mockResolvedValueOnce(h1)
      .mockResolvedValueOnce(h2);

    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
      cacheTtlMs: 60_000,
    });

    await expect(loader.ensureHealth()).resolves.toEqual(h1);
    expect(getHealth).toHaveBeenCalledTimes(1);

    await expect(loader.refreshHealth()).resolves.toEqual(h2);
    expect(getHealth).toHaveBeenCalledTimes(2);
    expect(getHealth).toHaveBeenLastCalledWith(undefined, {
      signal: expect.any(AbortSignal),
    });
  });

  it("aborts in-flight requests, clears stale cache on endpoint switch, and ignores late resolutions", async () => {
    const firstDeferred = createDeferred<HealthResponse>();
    const secondDeferred = createDeferred<HealthResponse>();
    const thirdDeferred = createDeferred<HealthResponse>();
    const seenSignals: Array<AbortSignal | undefined> = [];

    const getHealth = vi.fn(
      (
        _baseUrl?: string,
        options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
      ) => {
        seenSignals.push(options?.signal);
        if (seenSignals.length === 1) return firstDeferred.promise;
        if (seenSignals.length === 2) return secondDeferred.promise;
        return thirdDeferred.promise;
      },
    );
    const onHealth = vi.fn();

    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
      onHealth,
    });

    const firstReq = loader.ensureHealth("https://api.turqwallet.xyz", { priority: "low" });
    expect(seenSignals[0]?.aborted).toBe(false);

    // Switch to staging endpoint while first request is still pending
    const secondReq = loader.ensureHealth("https://staging.turqwallet.xyz", { priority: "low" });
    expect(seenSignals[0]?.aborted).toBe(true);
    expect(seenSignals[1]?.aborted).toBe(false);

    const stagingHealth = makeHealth(31, "CFACTORY_STAGING");
    secondDeferred.resolve(stagingHealth);
    await expect(secondReq).resolves.toEqual(stagingHealth);
    expect(onHealth).toHaveBeenCalledTimes(1);
    expect(onHealth).toHaveBeenLastCalledWith(stagingHealth, "https://staging.turqwallet.xyz");

    // Late resolution from the aborted first endpoint must be ignored
    firstDeferred.resolve(makeHealth(29, "CFACTORY_STALE"));
    await firstReq;
    expect(onHealth).toHaveBeenCalledTimes(1);

    // Switching back to the original endpoint must not serve stale cache
    const thirdReq = loader.ensureHealth("https://api.turqwallet.xyz");
    expect(getHealth).toHaveBeenCalledTimes(3);
    const freshProdHealth = makeHealth(32, "CFACTORY_FRESH_PROD");
    thirdDeferred.resolve(freshProdHealth);
    await expect(thirdReq).resolves.toEqual(freshProdHealth);
    expect(onHealth).toHaveBeenCalledTimes(2);
    expect(onHealth).toHaveBeenLastCalledWith(freshProdHealth, "https://api.turqwallet.xyz");
  });

  it("aborts in-flight requests on cancel() and ignores late resolutions", async () => {
    const deferred = createDeferred<HealthResponse>();
    let capturedSignal: AbortSignal | undefined;
    const onHealth = vi.fn();
    const loader = createHealthLoader({
      getHealth: (_baseUrl, options) => {
        capturedSignal = options?.signal;
        return deferred.promise;
      },
      getBaseUrl: () => "https://api.turqwallet.xyz",
      onHealth,
    });

    const req = loader.ensureHealth(undefined, { priority: "low" });
    expect(capturedSignal?.aborted).toBe(false);

    loader.cancel();
    expect(capturedSignal?.aborted).toBe(true);

    deferred.resolve(makeHealth(30));
    await req;
    expect(onHealth).not.toHaveBeenCalled();
  });

  it("does not cache failed health requests", async () => {
    const health = makeHealth(30);
    const getHealth = vi
      .fn<
        (
          baseUrl?: string,
          options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
        ) => Promise<HealthResponse>
      >()
      .mockRejectedValueOnce(new Error("Connection refused"))
      .mockResolvedValueOnce(health);

    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
    });

    await expect(loader.ensureHealth()).rejects.toThrow("Connection refused");
    await expect(loader.ensureHealth()).resolves.toEqual(health);
    expect(getHealth).toHaveBeenCalledTimes(2);
  });

  it("aborts the underlying getHealth signal when the sole caller signal aborts", async () => {
    const deferred = createDeferred<HealthResponse>();
    let capturedSignal: AbortSignal | undefined;
    const onHealth = vi.fn();
    const loader = createHealthLoader({
      getHealth: (_baseUrl, options) => {
        capturedSignal = options?.signal;
        return deferred.promise;
      },
      getBaseUrl: () => "https://api.turqwallet.xyz",
      onHealth,
    });

    const callerController = new AbortController();
    const req = loader.ensureHealth(undefined, { signal: callerController.signal });
    expect(capturedSignal?.aborted).toBe(false);

    callerController.abort();
    expect(capturedSignal?.aborted).toBe(true);
    await expect(req).rejects.toMatchObject({ name: "AbortError" });

    deferred.resolve(makeHealth(30));
    await Promise.resolve();
    expect(onHealth).not.toHaveBeenCalled();

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      loader.ensureHealth(undefined, { signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps the underlying getHealth request alive when one caller aborts while an unbounded waiter shares it", async () => {
    const deferred = createDeferred<HealthResponse>();
    let capturedSignal: AbortSignal | undefined;
    const getHealth = vi.fn(
      (
        _baseUrl?: string,
        options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
      ) => {
        capturedSignal = options?.signal;
        return deferred.promise;
      },
    );
    const onHealth = vi.fn();
    const loader = createHealthLoader({
      getHealth,
      getBaseUrl: () => "https://api.turqwallet.xyz",
      onHealth,
    });

    const callerController = new AbortController();
    const unboundedReq = loader.ensureHealth();
    const signalReq = loader.ensureHealth(undefined, { signal: callerController.signal });
    expect(getHealth).toHaveBeenCalledTimes(1);

    callerController.abort();
    await expect(signalReq).rejects.toMatchObject({ name: "AbortError" });
    expect(capturedSignal?.aborted).toBe(false);

    const health = makeHealth(30);
    deferred.resolve(health);
    await expect(unboundedReq).resolves.toEqual(health);
    expect(onHealth).toHaveBeenCalledTimes(1);
  });
});
