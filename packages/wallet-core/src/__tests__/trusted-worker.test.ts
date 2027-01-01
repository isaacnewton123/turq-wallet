import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TURQ_WORKER_TRUSTED_TYPES_POLICY_NAME,
  createTrustedModuleWorker,
  createTrustedWorkerFromFactory,
  createTrustedWorkerScriptUrl,
  validateTrustedWorkerUrl,
} from "../crypto/trusted-worker";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("trusted-worker Trusted Types helper", () => {
  it("lazily creates and caches one turq-worker policy and returns TrustedScriptURL for new Worker()", () => {
    vi.stubGlobal("location", {
      href: "chrome-extension://abcdefghijklmnop/popup.html",
      origin: "chrome-extension://abcdefghijklmnop",
    });

    const createScriptURL = vi.fn((input: string) => ({
      __brand: "TrustedScriptURL",
      toString: () => input,
    }));
    const createPolicy = vi.fn(
      (name: string, rules: { createScriptURL: (input: string) => string }) => ({
        name,
        createScriptURL: (input: string) => createScriptURL(rules.createScriptURL(input)),
      }),
    );
    vi.stubGlobal("trustedTypes", { createPolicy });

    const workerInstances: Array<{ scriptUrl: unknown; options: WorkerOptions | undefined }> = [];
    class FakeWorker {
      constructor(scriptUrl: unknown, options?: WorkerOptions) {
        workerInstances.push({ scriptUrl, options });
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const url1 = new URL("chrome-extension://abcdefghijklmnop/chunks/crypto.worker.js");
    const url2 = new URL("chrome-extension://abcdefghijklmnop/chunks/crypto.worker.v2.js");

    createTrustedModuleWorker(url1);
    createTrustedModuleWorker(url2, { name: "turq-crypto" });

    expect(createPolicy).toHaveBeenCalledTimes(1);
    expect(createPolicy).toHaveBeenCalledWith(
      TURQ_WORKER_TRUSTED_TYPES_POLICY_NAME,
      expect.objectContaining({ createScriptURL: expect.any(Function) }),
    );
    expect(createScriptURL).toHaveBeenCalledTimes(2);
    expect(workerInstances).toHaveLength(2);
    expect(workerInstances[0]?.scriptUrl).toEqual(
      expect.objectContaining({ __brand: "TrustedScriptURL" }),
    );
    expect(String(workerInstances[0]?.scriptUrl)).toBe(url1.href);
    expect(workerInstances[0]?.options).toEqual({ type: "module" });
    expect(String(workerInstances[1]?.scriptUrl)).toBe(url2.href);
    expect(workerInstances[1]?.options).toEqual({ name: "turq-crypto", type: "module" });
  });

  it("falls back to passing the validated URL directly to new Worker() when trustedTypes is unavailable", () => {
    vi.stubGlobal("location", {
      href: "moz-extension://12345678-1234-1234-1234-1234567890ab/popup.html",
      origin: "moz-extension://12345678-1234-1234-1234-1234567890ab",
    });
    vi.stubGlobal("trustedTypes", undefined);

    const workerCalls: Array<{ scriptUrl: unknown; options: WorkerOptions | undefined }> = [];
    class FakeWorker {
      constructor(scriptUrl: unknown, options?: WorkerOptions) {
        workerCalls.push({ scriptUrl, options });
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const workerUrl = new URL(
      "moz-extension://12345678-1234-1234-1234-1234567890ab/assets/crypto.worker.js",
    );
    createTrustedModuleWorker(workerUrl);

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0]?.scriptUrl).toBeInstanceOf(URL);
    expect((workerCalls[0]?.scriptUrl as URL).href).toBe(workerUrl.href);
    expect(workerCalls[0]?.options).toEqual({ type: "module" });
  });

  it("allows same-origin URLs across https, http, chrome-extension, and moz-extension schemes", () => {
    const cases = [
      {
        runtime: "https://app.turqwallet.xyz/send",
        worker: "https://app.turqwallet.xyz/_next/static/chunks/crypto.worker.js",
      },
      {
        runtime: "http://127.0.0.1:3000/",
        worker: "http://127.0.0.1:3000/_next/static/chunks/crypto.worker.js",
      },
      {
        runtime: "chrome-extension://abcdefghijklmnop/wallet.html",
        worker: "chrome-extension://abcdefghijklmnop/chunks/crypto.worker.js",
      },
      {
        runtime: "moz-extension://12345678-1234-1234-1234-1234567890ab/sidepanel.html",
        worker: "moz-extension://12345678-1234-1234-1234-1234567890ab/chunks/crypto.worker.js",
      },
    ];

    for (const testCase of cases) {
      vi.stubGlobal("location", { href: testCase.runtime });
      const validated = validateTrustedWorkerUrl(new URL(testCase.worker));
      expect(validated.href).toBe(testCase.worker);
    }
  });

  it("rejects cross-origin URLs, disallowed schemes, embedded credentials, and opaque origins", () => {
    vi.stubGlobal("location", {
      href: "https://app.turqwallet.xyz/",
      origin: "https://app.turqwallet.xyz",
    });

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("https://evil.example/crypto.worker.js")),
    ).toThrow(/Cross-origin worker URL rejected/);

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("http://app.turqwallet.xyz/crypto.worker.js")),
    ).toThrow(/Cross-origin worker URL rejected/);

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("https://app.turqwallet.xyz:8443/crypto.worker.js")),
    ).toThrow(/Cross-origin worker URL rejected/);

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("data:text/javascript,console.log(1)")),
    ).toThrow(/Disallowed worker URL scheme/);

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("blob:https://app.turqwallet.xyz/1234")),
    ).toThrow(/Disallowed worker URL scheme/);

    expect(() => createTrustedWorkerScriptUrl(new URL("javascript:alert(1)"))).toThrow(
      /Disallowed worker URL scheme/,
    );

    expect(() => createTrustedWorkerScriptUrl(new URL("file:///tmp/crypto.worker.js"))).toThrow(
      /Disallowed worker URL scheme/,
    );

    expect(() =>
      createTrustedWorkerScriptUrl(new URL("https://user:pass@app.turqwallet.xyz/worker.js")),
    ).toThrow(/embedded credentials/);

    vi.stubGlobal("location", {
      href: "chrome-extension://ext-a/popup.html",
      origin: "chrome-extension://ext-a",
    });
    expect(() =>
      createTrustedWorkerScriptUrl(new URL("chrome-extension://ext-b/crypto.worker.js")),
    ).toThrow(/Cross-origin worker URL rejected/);

    vi.stubGlobal("location", { origin: "null" });
    expect(() =>
      createTrustedWorkerScriptUrl(new URL("https://app.turqwallet.xyz/crypto.worker.js")),
    ).toThrow(/Unable to determine current runtime origin/);
  });

  it("routes bundler new Worker() factories through the turq-worker policy and restores globalThis.Worker", () => {
    vi.stubGlobal("location", {
      href: "https://app.turqwallet.xyz/send",
      origin: "https://app.turqwallet.xyz",
    });

    const createPolicy = vi.fn(
      (name: string, rules: { createScriptURL: (input: string) => string }) => ({
        name,
        createScriptURL: (input: string) => ({
          __brand: "TrustedScriptURL",
          toString: () => rules.createScriptURL(input),
        }),
      }),
    );
    vi.stubGlobal("trustedTypes", { createPolicy });

    const calls: Array<{ scriptUrl: unknown; options: WorkerOptions | undefined }> = [];
    class FakeWorker {
      constructor(scriptUrl: unknown, options?: WorkerOptions) {
        calls.push({ scriptUrl, options });
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const workerUrl = new URL("https://app.turqwallet.xyz/_next/static/chunks/worker.js");
    createTrustedWorkerFromFactory(() => new Worker(workerUrl, { type: "module" }));

    expect(globalThis.Worker).toBe(FakeWorker);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.scriptUrl).toEqual(expect.objectContaining({ __brand: "TrustedScriptURL" }));
    expect(String(calls[0]?.scriptUrl)).toBe(workerUrl.href);
    expect(calls[0]?.options).toEqual({ type: "module" });

    // Restores globalThis.Worker even when validation throws
    expect(() =>
      createTrustedWorkerFromFactory(
        () => new Worker(new URL("https://evil.example/worker.js"), { type: "module" }),
      ),
    ).toThrow(/Cross-origin worker URL rejected/);
    expect(globalThis.Worker).toBe(FakeWorker);
  });

  it("allows file: import.meta.url fallback in Node tests when both location and trustedTypes are undefined", () => {
    vi.stubGlobal("location", undefined);
    vi.stubGlobal("trustedTypes", undefined);

    const fileUrl = new URL("file:///app/turq-wallet/apps/extension/lib/crypto/crypto.worker.ts");
    const resolved = createTrustedWorkerScriptUrl(fileUrl);
    expect(resolved).toBeInstanceOf(URL);
    expect((resolved as URL).href).toBe(fileUrl.href);

    // Non-file schemes still require a valid runtime origin
    expect(() => createTrustedWorkerScriptUrl(new URL("https://evil.example/worker.js"))).toThrow(
      /Unable to determine current runtime origin/,
    );
    expect(() => createTrustedWorkerScriptUrl(new URL("javascript:alert(1)"))).toThrow(
      /Unable to determine current runtime origin/,
    );
  });
});
