import { afterEach, describe, expect, it, vi } from "vitest";
import { formatActionableError, turqApi } from "@/lib/api-client";
import {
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
});
