export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const HEALTH_CHECK_TIMEOUT_MS = 5_000;
export const RPC_SIMULATION_TIMEOUT_MS = 20_000;
export const TX_BROADCAST_TIMEOUT_MS = 30_000;

export interface FetchWithTimeoutInit extends RequestInit {
  timeoutMs?: number;
}

export class FetchTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, options?: { cause?: unknown; message?: string }) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    super(
      options?.message ?? `Request timed out after ${seconds}s`,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export function isTimeoutError(err: unknown): boolean {
  if (err instanceof FetchTimeoutError) {
    return true;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "TimeoutError"
  );
}

export function isAbortError(err: unknown): boolean {
  if (isTimeoutError(err)) {
    return false;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: FetchWithTimeoutInit,
): Promise<Response> {
  const { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal: callerSignal, ...restInit } = init ?? {};
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;

  try {
    return await fetch(input, {
      ...restInit,
      signal,
    });
  } catch (err) {
    if (timeoutSignal.aborted && !callerSignal?.aborted) {
      throw new FetchTimeoutError(timeoutMs, { cause: err });
    }
    if (isTimeoutError(err) && !callerSignal?.aborted) {
      throw err instanceof FetchTimeoutError
        ? err
        : new FetchTimeoutError(timeoutMs, { cause: err });
    }
    if (callerSignal?.aborted || isAbortError(err)) {
      const abortErr = new Error(
        err instanceof Error && err.message ? err.message : "Request was cancelled",
        { cause: err },
      );
      abortErr.name = "AbortError";
      throw abortErr;
    }
    throw err;
  }
}
