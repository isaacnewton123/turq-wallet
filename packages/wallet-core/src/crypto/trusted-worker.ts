/**
 * Zero-dependency Trusted Types helper for constructing same-origin module Web Workers.
 *
 * Enforces an explicit scheme allowlist (`https:`, `http:`, `chrome-extension:`,
 * `moz-extension:`) and exact runtime origin parity before wrapping the worker
 * URL in a lazily cached `turq-worker` Trusted Types policy when
 * `globalThis.trustedTypes` is available. Falls back to passing the validated
 * `URL` object directly when Trusted Types is unavailable (e.g., Firefox 128–147
 * or Node unit tests).
 */

export const TURQ_WORKER_TRUSTED_TYPES_POLICY_NAME = "turq-worker";

export const ALLOWED_TRUSTED_WORKER_SCHEMES = new Set<string>([
  "https:",
  "http:",
  "chrome-extension:",
  "moz-extension:",
]);

export interface TrustedScriptURLLike {
  toString(): string;
}

interface TrustedWorkerPolicyLike {
  readonly name: string;
  createScriptURL(input: string): TrustedScriptURLLike;
}

interface TrustedTypePolicyFactoryLike {
  createPolicy(
    policyName: string,
    policyOptions: {
      createScriptURL: (input: string) => string;
    },
  ): TrustedWorkerPolicyLike;
}

let cachedFactory: TrustedTypePolicyFactoryLike | null = null;
let cachedPolicy: TrustedWorkerPolicyLike | null = null;

function extractAllowedOrigin(url: URL): string {
  if (!ALLOWED_TRUSTED_WORKER_SCHEMES.has(url.protocol)) {
    throw new Error(`Disallowed worker URL scheme: "${url.protocol}"`);
  }
  if (url.username || url.password) {
    throw new Error("Worker URL must not contain embedded credentials");
  }
  if (!url.host) {
    throw new Error(`Worker URL is missing a valid host: "${url.href}"`);
  }
  if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === "null") {
    throw new Error(`Worker URL resolved to an opaque origin: "${url.href}"`);
  }
  // Normalize via protocol + host so extension schemes (`chrome-extension:`,
  // `moz-extension:`) behave identically across browsers and Node.js (where
  // WHATWG URL.origin returns "null" for non-special schemes).
  return `${url.protocol}//${url.host}`;
}

function resolveRuntimeOrigin(expectedOrigin?: string): string {
  if (typeof expectedOrigin === "string") {
    let parsedExpected: URL;
    try {
      parsedExpected = new URL(expectedOrigin);
    } catch {
      throw new Error(`Invalid expected runtime origin: "${expectedOrigin}"`);
    }
    return extractAllowedOrigin(parsedExpected);
  }

  const runtimeLocation = (globalThis as { location?: { href?: string; origin?: string } })
    .location;
  const candidate =
    typeof runtimeLocation?.href === "string" && runtimeLocation.href.length > 0
      ? runtimeLocation.href
      : typeof runtimeLocation?.origin === "string" &&
          runtimeLocation.origin.length > 0 &&
          runtimeLocation.origin !== "null"
        ? runtimeLocation.origin
        : null;

  if (!candidate) {
    throw new Error("Unable to determine current runtime origin for worker URL validation");
  }

  let parsedRuntime: URL;
  try {
    parsedRuntime = new URL(candidate);
  } catch {
    throw new Error(`Invalid runtime origin: "${candidate}"`);
  }
  return extractAllowedOrigin(parsedRuntime);
}

/**
 * Validates that `workerUrl` uses an allowed scheme (`https:`, `http:`,
 * `chrome-extension:`, or `moz-extension:`) and matches the current runtime
 * origin.
 */
export function validateTrustedWorkerUrl(workerUrl: URL | string, expectedOrigin?: string): URL {
  const runtimeOrigin = resolveRuntimeOrigin(expectedOrigin);
  let parsedWorkerUrl: URL;
  try {
    parsedWorkerUrl = workerUrl instanceof URL ? new URL(workerUrl.href) : new URL(workerUrl);
  } catch {
    throw new Error(`Invalid worker URL: "${String(workerUrl)}"`);
  }

  const workerOrigin = extractAllowedOrigin(parsedWorkerUrl);
  if (workerOrigin !== runtimeOrigin) {
    throw new Error(
      `Cross-origin worker URL rejected: expected origin "${runtimeOrigin}", got "${workerOrigin}"`,
    );
  }

  return parsedWorkerUrl;
}

function getTrustedTypePolicyFactory(): TrustedTypePolicyFactoryLike | null {
  const factory = (globalThis as { trustedTypes?: unknown }).trustedTypes;
  if (
    factory &&
    typeof factory === "object" &&
    "createPolicy" in factory &&
    typeof (factory as TrustedTypePolicyFactoryLike).createPolicy === "function"
  ) {
    return factory as TrustedTypePolicyFactoryLike;
  }
  return null;
}

function getOrCreateTrustedWorkerPolicy(
  factory: TrustedTypePolicyFactoryLike,
): TrustedWorkerPolicyLike {
  if (cachedPolicy && cachedFactory === factory) {
    return cachedPolicy;
  }
  const policy = factory.createPolicy(TURQ_WORKER_TRUSTED_TYPES_POLICY_NAME, {
    createScriptURL: (input: string) => validateTrustedWorkerUrl(input).href,
  });
  cachedFactory = factory;
  cachedPolicy = policy;
  return policy;
}

/**
 * Returns a `TrustedScriptURL` from the lazily cached `turq-worker` Trusted
 * Types policy when `globalThis.trustedTypes` is supported, or the validated
 * `URL` object directly when Trusted Types is unavailable.
 */
export function createTrustedWorkerScriptUrl(workerUrl: URL | string): TrustedScriptURLLike | URL {
  const factory = getTrustedTypePolicyFactory();
  const runtimeLocation = (globalThis as { location?: unknown }).location;
  if (!factory && typeof runtimeLocation === "undefined") {
    let parsedUrl: URL;
    try {
      parsedUrl = workerUrl instanceof URL ? new URL(workerUrl.href) : new URL(workerUrl);
    } catch {
      throw new Error(`Invalid worker URL: "${String(workerUrl)}"`);
    }
    if (parsedUrl.protocol === "file:") {
      return parsedUrl;
    }
  }

  const validatedUrl = validateTrustedWorkerUrl(workerUrl);
  if (!factory) {
    return validatedUrl;
  }
  const policy = getOrCreateTrustedWorkerPolicy(factory);
  return policy.createScriptURL(validatedUrl.href);
}

/**
 * Constructs a module `Worker` after validating the worker URL against the
 * current runtime origin and wrapping it through the `turq-worker` Trusted
 * Types policy when supported.
 */
export function createTrustedModuleWorker(
  workerUrl: URL | string,
  options?: Omit<WorkerOptions, "type">,
): Worker {
  const scriptUrl = createTrustedWorkerScriptUrl(workerUrl);
  return new Worker(scriptUrl as unknown as URL, {
    ...options,
    type: "module",
  });
}

/**
 * Executes a bundler-recognized `new Worker(new URL(...), ...)` factory while
 * routing its `Worker` constructor call through `createTrustedWorkerScriptUrl`.
 *
 * Preserves literal `new Worker(new URL("./crypto.worker.ts", import.meta.url), { type: "module" })`
 * syntax at each app call site so both Vite and Next.js/Turbopack statically
 * bundle the worker entry point while still enforcing same-origin validation
 * and the `turq-worker` Trusted Types policy at runtime.
 */
export function createTrustedWorkerFromFactory(factory: () => Worker): Worker {
  const OriginalWorker = globalThis.Worker;
  if (typeof OriginalWorker !== "function") {
    return factory();
  }

  const TrustedWorkerProxy = function TrustedWorkerProxy(
    workerUrl: URL | string,
    options?: WorkerOptions,
  ): Worker {
    const scriptUrl = createTrustedWorkerScriptUrl(workerUrl);
    return new OriginalWorker(scriptUrl as unknown as URL, options);
  } as unknown as typeof Worker;

  globalThis.Worker = TrustedWorkerProxy;
  try {
    return factory();
  } finally {
    globalThis.Worker = OriginalWorker;
  }
}
