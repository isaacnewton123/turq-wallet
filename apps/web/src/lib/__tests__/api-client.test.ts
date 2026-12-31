import { afterEach, describe, expect, it, vi } from "vitest";
import { formatActionableError, turqApi } from "@/lib/api-client";
import {
  ApiError,
  FetchTimeoutError,
  fetchWithTimeout,
  isAbortError,
  isTimeoutError,
  type AdminProofSigner,
  type ApprovalSseEvent,
} from "@turq/wallet-core";

describe("turqApi approval read auth and SSE client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("attaches X-Turq-* headers on listApprovals and getApprovalItem", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, headers: new Headers(init?.headers) });
      if (url.includes("/api/v1/approvals/item/")) {
        return new Response(
          JSON.stringify({
            approval_id: "apr_123",
            c_address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            status: "PENDING_APPROVAL",
            unsigned_xdr: "AAAA",
            ml_dsa_pk_hex: "00",
            network_passphrase: "Test SDF Network ; September 2015",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ approvals: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const signedPaths: string[] = [];
    let seq = 0;
    const signProof: AdminProofSigner = async (method, pathAndQuery, rawBody) => {
      expect(method).toBe("GET");
      expect(rawBody).toBe("");
      signedPaths.push(pathAndQuery);
      seq += 1;
      return {
        address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
        timestamp: 1_700_000_000 + seq,
        nonce: `nonce_0000000${seq}`,
        signatureHex: "aa".repeat(16),
      };
    };

    const cAddr = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    await turqApi.listApprovals(cAddr, signProof, "PENDING_APPROVAL");
    await turqApi.getApprovalItem("apr_123", signProof);

    expect(signedPaths).toEqual([
      `/api/v1/approvals/${cAddr}?status=PENDING_APPROVAL`,
      "/api/v1/approvals/item/apr_123",
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get("x-turq-address")).toBe(cAddr);
    expect(calls[0]?.headers.get("x-turq-nonce")).toBe("nonce_00000001");
    expect(calls[1]?.headers.get("x-turq-nonce")).toBe("nonce_00000002");
  });

  it("streams SSE approval events with signed headers and uses a fresh nonce on reconnect", async () => {
    vi.useFakeTimers();

    const encoder = new TextEncoder();
    const seenNonces: string[] = [];
    const seenUrls: string[] = [];
    let attempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      seenUrls.push(url);
      seenNonces.push(headers.get("x-turq-nonce") ?? "");
      attempt += 1;

      if (attempt === 1) {
        // First connection delivers an approval event split across chunks, then closes.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(': ping\n\nevent: connected\ndata: {"c_address":"C1"}\n\n'),
            );
            controller.enqueue(
              encoder.encode(
                `event: approval\ndata: {"approval_id":"apr_1","c_address":"C1","token_id":"tok_1","action_type":"transfer",`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `"status":"PENDING_APPROVAL","summary":"Send 5 XLM","updated_at":1700000000}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      // Second connection delivers a second event and stays open until aborted.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `event: approval\ndata: {"approval_id":"apr_2","c_address":"C1","token_id":"tok_1","action_type":"transfer","status":"APPROVED_SETTLED","summary":"Send 5 XLM","updated_at":1700000005}\n\n`,
            ),
          );
          init?.signal?.addEventListener("abort", () => {
            try {
              controller.close();
            } catch {
              // Already closed
            }
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    let nonceCounter = 0;
    const signProof: AdminProofSigner = async (method, pathAndQuery, rawBody) => {
      expect(method).toBe("GET");
      expect(pathAndQuery).toBe("/api/v1/approvals/C1/stream");
      expect(rawBody).toBe("");
      nonceCounter += 1;
      return {
        address: "C1",
        timestamp: 1_700_000_000 + nonceCounter,
        nonce: `stream_nonce_${nonceCounter}`,
        signatureHex: "bb".repeat(16),
      };
    };

    const events: ApprovalSseEvent[] = [];
    const unsubscribe = turqApi.subscribeApprovalStream("C1", signProof, (ev) => {
      events.push(ev);
    });

    await vi.advanceTimersByTimeAsync(50);
    expect(events.map((e) => e.approval_id)).toEqual(["apr_1"]);

    // Advance past reconnect backoff (1000ms) and verify fresh nonce is sent.
    await vi.advanceTimersByTimeAsync(1100);
    expect(events.map((e) => e.approval_id)).toEqual(["apr_1", "apr_2"]);
    expect(seenNonces).toEqual(["stream_nonce_1", "stream_nonce_2"]);
    expect(seenUrls.every((u) => !u.includes("nonce") && !u.includes("signature"))).toBe(true);

    // Advance well past standard request timeouts (35s) and verify the SSE stream stays open.
    await vi.advanceTimersByTimeAsync(35_000);
    expect(attempt).toBe(2);

    unsubscribe();
  });

  it("attaches a bounded AbortSignal.timeout() on apiRequest and composes caller signal via AbortSignal.any()", async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      signals.push(init?.signal);
      return new Response(
        JSON.stringify({
          c_address: "C1",
          deployed: true,
          xlm_stroops: "0",
          usdc_stroops: "0",
          is_frozen: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await turqApi.getAccount("C1");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    const callerController = new AbortController();
    await turqApi.getAccount("C1", callerController.signal);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).not.toBe(callerController.signal);
    expect(signals[1]?.aborted).toBe(false);
    callerController.abort();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("normalizes TimeoutError and AbortError with preserved cause and formats actionable timeout messages", async () => {
    const rawTimeoutCause = new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(rawTimeoutCause);

    let caughtTimeout: unknown;
    try {
      await fetchWithTimeout("https://example.test/slow", { timeoutMs: 250 });
    } catch (err) {
      caughtTimeout = err;
    }

    expect(caughtTimeout).toBeInstanceOf(FetchTimeoutError);
    expect(isTimeoutError(caughtTimeout)).toBe(true);
    expect(isAbortError(caughtTimeout)).toBe(false);
    expect((caughtTimeout as Error).cause).toBe(rawTimeoutCause);
    expect(formatActionableError(caughtTimeout)).toMatch(/timed out/i);
    expect(formatActionableError(rawTimeoutCause)).toMatch(/timed out/i);

    const callerController = new AbortController();
    const rawAbortCause = new DOMException("Caller aborted", "AbortError");
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(rawAbortCause));
        callerController.abort();
      });
    });

    let caughtAbort: unknown;
    try {
      await fetchWithTimeout("https://example.test/cancel", {
        signal: callerController.signal,
        timeoutMs: 5_000,
      });
    } catch (err) {
      caughtAbort = err;
    }

    expect(isAbortError(caughtAbort)).toBe(true);
    expect(isTimeoutError(caughtAbort)).toBe(false);
    expect((caughtAbort as Error).cause).toBe(rawAbortCause);
    expect(formatActionableError(caughtAbort)).toMatch(/cancelled/i);
  });

  it("forwards caller AbortSignal composed with timeout signal across all five read-only methods", async () => {
    const capturedSignals: Array<AbortSignal | null | undefined> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      capturedSignals.push(init?.signal);
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/v1/dapps")) {
        return new Response(JSON.stringify({ dapps: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/v1/tokens/")) {
        return new Response(JSON.stringify({ tokens: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const signProof: AdminProofSigner = async () => ({
      address: "C1",
      timestamp: 1_700_000_000,
      nonce: "nonce_sig",
      signatureHex: "aa".repeat(16),
    });

    const controllers = [
      new AbortController(),
      new AbortController(),
      new AbortController(),
      new AbortController(),
      new AbortController(),
    ];

    await turqApi.auditClassicAccount("G1", controllers[0]!.signal);
    await turqApi.listDapps("defi", controllers[1]!.signal);
    await turqApi.listTokens("C1", signProof, controllers[2]!.signal);
    await turqApi.getApprovalItem("apr_1", signProof, controllers[3]!.signal);
    await turqApi.getPairingSession("pair_1", controllers[4]!.signal);

    expect(capturedSignals).toHaveLength(5);
    for (let i = 0; i < controllers.length; i += 1) {
      const fetchSignal = capturedSignals[i];
      const caller = controllers[i]!;
      expect(fetchSignal).toBeInstanceOf(AbortSignal);
      expect(fetchSignal).not.toBe(caller.signal);
      expect(fetchSignal?.aborted).toBe(false);
      caller.abort();
      expect(fetchSignal?.aborted).toBe(true);
    }
  });

  it("aborts listTokens and getApprovalItem before or during signProof without calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Pre-aborted signal rejects immediately before signProof
    const preAborted = new AbortController();
    preAborted.abort("already-gone");
    const preSignProof = vi.fn<AdminProofSigner>();

    await expect(turqApi.listTokens("C1", preSignProof, preAborted.signal)).rejects.toSatisfy(
      (err: unknown) => isAbortError(err) && !isTimeoutError(err),
    );
    await expect(
      turqApi.getApprovalItem("apr_1", preSignProof, preAborted.signal),
    ).rejects.toSatisfy((err: unknown) => isAbortError(err) && !isTimeoutError(err));
    expect(preSignProof).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Signal aborted while signProof is pending rejects with AbortError and makes zero fetch calls
    const listController = new AbortController();
    const listSignProof: AdminProofSigner = async () => {
      listController.abort("unmounted-during-sign");
      return {
        address: "C1",
        timestamp: 1_700_000_001,
        nonce: "nonce_1",
        signatureHex: "bb".repeat(16),
      };
    };

    await expect(turqApi.listTokens("C1", listSignProof, listController.signal)).rejects.toSatisfy(
      (err: unknown) => isAbortError(err) && !isTimeoutError(err),
    );

    const itemController = new AbortController();
    const itemSignProof: AdminProofSigner = async () => {
      itemController.abort("unmounted-during-sign");
      return {
        address: "C1",
        timestamp: 1_700_000_002,
        nonce: "nonce_2",
        signatureHex: "cc".repeat(16),
      };
    };

    await expect(
      turqApi.getApprovalItem("apr_2", itemSignProof, itemController.signal),
    ).rejects.toSatisfy((err: unknown) => isAbortError(err) && !isTimeoutError(err));

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends priority: 'low' on subscribeApprovalStream initial connect and reconnect", async () => {
    vi.useFakeTimers();

    const encoder = new TextEncoder();
    const seenPriorities: Array<RequestInit["priority"]> = [];
    let attempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      seenPriorities.push(init?.priority);
      attempt += 1;

      if (attempt === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": ping\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            try {
              controller.close();
            } catch {
              // Already closed
            }
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    const signProof: AdminProofSigner = async () => ({
      address: "C1",
      timestamp: 1_700_000_000,
      nonce: `nonce_${attempt + 1}`,
      signatureHex: "dd".repeat(16),
    });

    const unsubscribe = turqApi.subscribeApprovalStream("C1", signProof, () => {});

    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(1100);

    expect(seenPriorities).toEqual(["low", "low"]);
    unsubscribe();
  });

  it("forwards signal and priority from getHealth through fetchWithTimeout", async () => {
    const capturedInits: Array<RequestInit | undefined> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      capturedInits.push(init);
      return new Response(
        JSON.stringify({
          status: "ok",
          rpc_healthy: true,
          protocol_version: 30,
          latest_ledger: 1000,
          relayer_address: "G1",
          relayer_balance_stroops: "10000000000",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await turqApi.getHealth();
    expect(capturedInits[0]?.priority).toBeUndefined();
    expect(capturedInits[0]?.signal).toBeInstanceOf(AbortSignal);

    const callerController = new AbortController();
    await turqApi.getHealth("https://custom.turq.test", {
      signal: callerController.signal,
      priority: "low",
    });

    expect(capturedInits[1]?.priority).toBe("low");
    expect(capturedInits[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(capturedInits[1]?.signal).not.toBe(callerController.signal);
    expect(capturedInits[1]?.signal?.aborted).toBe(false);
    callerController.abort();
    expect(capturedInits[1]?.signal?.aborted).toBe(true);
  });

  it("maps raw CryptoError strings and API action labels to plain consumer guidance", () => {
    const wrongPassword = formatActionableError(new Error("vault cryptography failed"));
    expect(wrongPassword).toContain("Incorrect password");
    expect(wrongPassword).not.toMatch(/vault cryptography failed/i);

    const badMnemonic = formatActionableError(new Error("invalid 24-word BIP-39 mnemonic"));
    expect(badMnemonic).toContain("24-word recovery phrase");
    expect(badMnemonic).not.toMatch(/BIP-39|mnemonic/i);

    const integrityMismatch = formatActionableError("vault integrity mismatch");
    expect(integrityMismatch).toContain("24-word recovery phrase");
    expect(integrityMismatch).not.toMatch(/vault integrity mismatch/i);

    const emptyPassphrase = formatActionableError(new Error("passphrase must not be empty"));
    expect(emptyPassphrase).toContain("Enter your password");
    expect(emptyPassphrase).not.toMatch(/passphrase must not be empty/i);

    const notDeployed = formatActionableError(
      new ApiError(400, "ACCOUNT_NOT_DEPLOYED", "Account not deployed"),
    );
    expect(notDeployed).toContain("Activate wallet");
    expect(notDeployed).not.toContain("Deploy Smart Account");

    const simFailed = formatActionableError(
      new ApiError(400, "SIMULATION_FAILED", "Insufficient balance"),
    );
    expect(simFailed).toContain("Get free test XLM");
    expect(simFailed).not.toContain("Get Testnet XLM");

    const txFailed = formatActionableError(
      new ApiError(400, "TX_FAILED_ONCHAIN", "Transaction rejected"),
    );
    expect(txFailed).toContain("Get free test XLM");
    expect(txFailed).not.toContain("Get Testnet XLM");
  });
});
