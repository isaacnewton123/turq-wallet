import { afterEach, describe, expect, it, vi } from "vitest";
import { createTurqApiClient, type AdminProofSigner } from "../api-client";
import { isAbortError } from "../fetch-with-timeout";
import type {
  AccountInfoResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  ApprovalSummary,
  WalletActivityItem,
} from "../types";
import {
  SSE_REFRESH_DEBOUNCE_MS,
  createLatestRequestController,
  createSseRefreshScheduler,
  createWalletDataRefresher,
  type VisibilityDocument,
} from "../wallet-refresh";

const turqApi = createTurqApiClient(() => "http://127.0.0.1:4000");
const TEST_C_ADDRESS = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function makeAccount(balance: string): AccountInfoResponse {
  return {
    c_address: TEST_C_ADDRESS,
    network: "testnet",
    deployed: true,
    is_frozen: false,
    ml_dsa_public_key_hex: "aa".repeat(32),
    max_per_tx_stroops: null,
    balances: [
      {
        asset: "XLM",
        sac_address: "CXLM",
        amount_stroops: balance,
        display: `${balance} stroops`,
      },
    ],
  };
}

function makeApproval(id: string, status: ApprovalRecord["status"]): ApprovalRecord {
  return {
    approval_id: id,
    c_address: TEST_C_ADDRESS,
    token_id: "tok_1",
    kind: "transfer",
    status,
    asset_or_contract: "CXLM",
    method: "transfer",
    recipient: "CRECIPIENT",
    amount_stroops: "10000000",
    args_json: [],
    unsigned_xdr: "AAAA",
    risk_flags: [],
    summary: `Transfer ${id}`,
    tx_hash: null,
    error_message: null,
    created_at: "2026-01-01T00:00:00Z",
    expires_at: "2026-01-01T01:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function makeActivity(id: string): WalletActivityItem {
  return {
    id,
    kind: "transfer",
    direction: "out",
    source: "ai_assistant",
    status: "APPROVED_SETTLED",
    summary: `Activity ${id}`,
    amount_stroops: "10000000",
    asset_sac: "CXLM",
    symbol: "XLM",
    contract_id: null,
    method: "transfer",
    counterparty: "CRECIPIENT",
    tx_hash: "tx_1",
    ledger: 123,
    approval_id: "apr_1",
    on_chain: true,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function createFakeDocument(initialState: DocumentVisibilityState = "visible") {
  let state: DocumentVisibilityState = initialState;
  const listeners = new Set<EventListener>();
  const doc: VisibilityDocument = {
    get visibilityState() {
      return state;
    },
    addEventListener(type, listener) {
      if (type === "visibilitychange") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "visibilitychange") listeners.delete(listener);
    },
  };
  return {
    doc,
    setVisibility(next: DocumentVisibilityState) {
      state = next;
      const ev = new Event("visibilitychange");
      for (const listener of [...listeners]) {
        listener(ev);
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function makeTestAdminProofSigner(): AdminProofSigner {
  let seq = 0;
  return async () => {
    seq += 1;
    return {
      address: TEST_C_ADDRESS,
      timestamp: 1_700_000_000 + seq,
      nonce: `test_nonce_${seq}`,
      signatureHex: "aa".repeat(16),
    };
  };
}

class FakeSseStream {
  private readonly encoder = new TextEncoder();
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  readonly stream: ReadableStream<Uint8Array>;
  aborted = false;

  constructor(signal?: AbortSignal | null) {
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    signal?.addEventListener("abort", () => {
      this.aborted = true;
      this.close();
    });
  }

  emitApproval(payload: ApprovalSseEvent) {
    this.controller?.enqueue(
      this.encoder.encode(`event: approval\ndata: ${JSON.stringify(payload)}\n\n`),
    );
  }

  error(err: Error = new Error("stream dropped")) {
    try {
      this.controller?.error(err);
    } catch {
      // Already closed or errored
    }
  }

  close() {
    try {
      this.controller?.close();
    } catch {
      // Already closed
    }
  }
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("turqApi AbortSignal forwarding", () => {
  it("forwards optional AbortSignal in getAccount, listApprovals, and listAccountActivity", async () => {
    const seenSignals: Array<AbortSignal | undefined> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      seenSignals.push(init?.signal ?? undefined);
      const url = String(input);
      if (url.includes("/activity")) {
        return new Response(JSON.stringify({ c_address: TEST_C_ADDRESS, items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/approvals/")) {
        return new Response(JSON.stringify({ approvals: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(makeAccount("50000000")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const signProof = makeTestAdminProofSigner();
    const controller = new AbortController();
    await turqApi.getAccount(TEST_C_ADDRESS, controller.signal);
    await turqApi.listApprovals(TEST_C_ADDRESS, signProof, "PENDING_APPROVAL", controller.signal);
    await turqApi.listAccountActivity(TEST_C_ADDRESS, 25, controller.signal);

    const composedSignals = seenSignals.slice(0, 3);
    expect(composedSignals).toHaveLength(3);
    for (const signal of composedSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }

    // Omitting signal attaches a bounded default timeout AbortSignal
    await turqApi.getAccount(TEST_C_ADDRESS);
    await turqApi.listApprovals(TEST_C_ADDRESS, signProof);
    await turqApi.listAccountActivity(TEST_C_ADDRESS);
    const defaultSignals = seenSignals.slice(3);
    expect(defaultSignals).toHaveLength(3);
    for (const signal of defaultSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }

    // Aborting the caller controller aborts the composed signals but not the default-timeout ones
    controller.abort();
    for (const signal of composedSignals) {
      expect(signal?.aborted).toBe(true);
    }
    for (const signal of defaultSignals) {
      expect(signal?.aborted).toBe(false);
    }
  });

  it("skips signProof and fetch when signal is pre-aborted for listApprovals, listTokens, and getApprovalItem", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const signProof = vi.fn(makeTestAdminProofSigner());

    const controller = new AbortController();
    controller.abort();

    for (const run of [
      () => turqApi.listApprovals(TEST_C_ADDRESS, signProof, "PENDING_APPROVAL", controller.signal),
      () => turqApi.listTokens(TEST_C_ADDRESS, signProof, controller.signal),
      () => turqApi.getApprovalItem("apr_1", signProof, controller.signal),
    ]) {
      let caught: unknown;
      try {
        await run();
      } catch (err) {
        caught = err;
      }
      expect(isAbortError(caught)).toBe(true);
    }

    expect(signProof).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips fetch when signal aborts while signProof is pending in listApprovals, listTokens, and getApprovalItem", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const invoke of [
      (signProof: AdminProofSigner, signal: AbortSignal) =>
        turqApi.listApprovals(TEST_C_ADDRESS, signProof, undefined, signal),
      (signProof: AdminProofSigner, signal: AbortSignal) =>
        turqApi.listTokens(TEST_C_ADDRESS, signProof, signal),
      (signProof: AdminProofSigner, signal: AbortSignal) =>
        turqApi.getApprovalItem("apr_2", signProof, signal),
    ]) {
      const controller = new AbortController();
      const deferred = createDeferred<Awaited<ReturnType<AdminProofSigner>>>();
      const signProof = vi.fn(() => deferred.promise);

      const pending = invoke(signProof, controller.signal);
      controller.abort();
      deferred.resolve({
        address: TEST_C_ADDRESS,
        timestamp: 1_700_000_001,
        nonce: "nonce_after_abort",
        signatureHex: "bb".repeat(16),
      });

      let caught: unknown;
      try {
        await pending;
      } catch (err) {
        caught = err;
      }
      expect(isAbortError(caught)).toBe(true);
      expect(signProof).toHaveBeenCalledTimes(1);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("createLatestRequestController", () => {
  it("aborts superseded requests, tracks currency, and protects newer handles from stale finish()", () => {
    const controller = createLatestRequestController();

    const first = controller.start();
    expect(first.signal.aborted).toBe(false);
    expect(first.isCurrent()).toBe(true);

    const second = controller.start();
    expect(first.signal.aborted).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(second.isCurrent()).toBe(true);

    // Stale finish() must not clear the newer active AbortController
    first.finish();
    expect(second.signal.aborted).toBe(false);
    expect(second.isCurrent()).toBe(true);

    controller.cancel();
    expect(second.signal.aborted).toBe(true);
    expect(second.isCurrent()).toBe(false);
  });
});

describe("SSE refresh debouncing, visibility gating, and race guards", () => {
  it("coalesces 10 rapid approval SSE events into 1 refresh batch (3 HTTP calls vs 30 before)", async () => {
    vi.useFakeTimers();

    const signProof = makeTestAdminProofSigner();
    const sseStreams: FakeSseStream[] = [];
    let httpRequests = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/stream")) {
        const sse = new FakeSseStream(init?.signal);
        sseStreams.push(sse);
        return new Response(sse.stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      httpRequests += 1;
      if (url.includes("/activity")) {
        return new Response(JSON.stringify({ c_address: TEST_C_ADDRESS, items: [] }), {
          status: 200,
        });
      }
      if (url.includes("/approvals/")) {
        return new Response(
          JSON.stringify({
            approvals: [
              makeApproval("apr_a", "PENDING_APPROVAL"),
              makeApproval("apr_b", "PENDING_APPROVAL"),
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(makeAccount("100000000")), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeDoc = createFakeDocument("visible");
    const syncBackgroundBadgeCount = vi.fn();
    const refresher = createWalletDataRefresher({
      getAccount: (c, s) => turqApi.getAccount(c, s),
      listApprovals: (c, st, s) => turqApi.listApprovals(c, signProof, st, s),
      listAccountActivity: (c, l, s) => turqApi.listAccountActivity(c, l, s),
      onAccount: vi.fn(),
      onApprovals: (next) => {
        syncBackgroundBadgeCount(next.filter((a) => a.status === "PENDING_APPROVAL").length);
      },
      onActivity: vi.fn(),
    });
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh: () => refresher.refresh(TEST_C_ADDRESS),
    });

    const announceNotice = vi.fn();
    const unsubscribe = turqApi.subscribeApprovalStream(
      TEST_C_ADDRESS,
      signProof,
      (ev) => {
        scheduler.schedule();
        if (ev.status === "PENDING_APPROVAL") {
          announceNotice("info", `New AI assistant request waiting: ${ev.summary}`);
        }
      },
      undefined,
      () => scheduler.schedule(),
    );

    await vi.advanceTimersByTimeAsync(0);
    const sse = sseStreams[0]!;
    const burstCount = 10;
    const baselineUnthrottledRequests = burstCount * 3;

    for (let i = 0; i < burstCount; i++) {
      const ev: ApprovalSseEvent = {
        approval_id: `apr_${i}`,
        c_address: TEST_C_ADDRESS,
        status: "PENDING_APPROVAL",
        summary: `Send ${i + 1} XLM`,
        tx_hash: null,
        risk_flags: [],
        timestamp: "2026-01-01T00:00:00Z",
      };
      sse.emitApproval(ev);
      await vi.advanceTimersByTimeAsync(20);
    }

    // Immediate toast notifications fire for every PENDING_APPROVAL event before debounce settles
    expect(announceNotice).toHaveBeenCalledTimes(burstCount);
    expect(httpRequests).toBe(0);

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);

    expect(baselineUnthrottledRequests).toBe(30);
    expect(httpRequests).toBe(3);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledTimes(1);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledWith(2);

    scheduler.dispose();
    unsubscribe();
    refresher.cancel();
  });

  it("emits 0 fetches for a 5-event burst while hidden and runs 1 catch-up refresh on visible", async () => {
    vi.useFakeTimers();

    const signProof = makeTestAdminProofSigner();
    const sseStreams: FakeSseStream[] = [];
    let httpRequests = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/stream")) {
        const sse = new FakeSseStream(init?.signal);
        sseStreams.push(sse);
        return new Response(sse.stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      httpRequests += 1;
      if (url.includes("/activity")) {
        return new Response(JSON.stringify({ c_address: TEST_C_ADDRESS, items: [] }), {
          status: 200,
        });
      }
      if (url.includes("/approvals/")) {
        return new Response(JSON.stringify({ approvals: [] }), { status: 200 });
      }
      return new Response(JSON.stringify(makeAccount("75000000")), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeDoc = createFakeDocument("hidden");
    const refresher = createWalletDataRefresher({
      getAccount: (c, s) => turqApi.getAccount(c, s),
      listApprovals: (c, st, s) => turqApi.listApprovals(c, signProof, st, s),
      listAccountActivity: (c, l, s) => turqApi.listAccountActivity(c, l, s),
      onAccount: vi.fn(),
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
    });
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh: () => refresher.refresh(TEST_C_ADDRESS),
    });

    const unsubscribe = turqApi.subscribeApprovalStream(TEST_C_ADDRESS, signProof, () => {
      scheduler.schedule();
    });
    await vi.advanceTimersByTimeAsync(0);
    const sse = sseStreams[0]!;

    const hiddenBurst = 5;
    const baselineHiddenRequests = hiddenBurst * 3;
    for (let i = 0; i < hiddenBurst; i++) {
      sse.emitApproval({
        approval_id: `apr_hidden_${i}`,
        c_address: TEST_C_ADDRESS,
        status: "APPROVED_SETTLED",
        summary: `Settled ${i}`,
        tx_hash: `tx_${i}`,
        risk_flags: [],
        timestamp: "2026-01-01T00:00:00Z",
      } satisfies ApprovalSseEvent);
    }

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS * 5);
    expect(baselineHiddenRequests).toBe(15);
    expect(httpRequests).toBe(0);

    // Becoming visible runs exactly 1 catch-up refresh batch (3 HTTP calls)
    fakeDoc.setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(httpRequests).toBe(3);

    // Toggling hidden -> visible with no new events triggers 0 additional requests
    fakeDoc.setVisibility("hidden");
    fakeDoc.setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(httpRequests).toBe(3);

    scheduler.dispose();
    unsubscribe();
    refresher.cancel();
    expect(fakeDoc.listenerCount()).toBe(0);
  });

  it("prevents stale out-of-order responses from overwriting newer state and aborts prior fetches", async () => {
    const firstAccount = createDeferred<AccountInfoResponse>();
    const firstApprovals = createDeferred<ApprovalRecord[]>();
    const firstActivity = createDeferred<WalletActivityItem[]>();

    const secondAccount = createDeferred<AccountInfoResponse>();
    const secondApprovals = createDeferred<ApprovalRecord[]>();
    const secondActivity = createDeferred<WalletActivityItem[]>();

    const signals: Array<AbortSignal | undefined> = [];
    let callIndex = 0;

    let latestAccount: AccountInfoResponse | null = null;
    let latestApprovals: ApprovalSummary[] = [];
    let latestActivity: WalletActivityItem[] = [];
    const syncBackgroundBadgeCount = vi.fn();

    const refresher = createWalletDataRefresher({
      getAccount: (_c, signal) => {
        signals.push(signal);
        return callIndex++ === 0 ? firstAccount.promise : secondAccount.promise;
      },
      listApprovals: () => (callIndex === 1 ? firstApprovals.promise : secondApprovals.promise),
      listAccountActivity: () => (callIndex === 1 ? firstActivity.promise : secondActivity.promise),
      onAccount: (a) => {
        latestAccount = a;
      },
      onApprovals: (a) => {
        latestApprovals = a;
        syncBackgroundBadgeCount(a.filter((item) => item.status === "PENDING_APPROVAL").length);
      },
      onActivity: (a) => {
        latestActivity = a;
      },
    });

    const firstPromise = refresher.refresh(TEST_C_ADDRESS);
    const secondPromise = refresher.refresh(TEST_C_ADDRESS);

    // First request's AbortSignal must be aborted when the second starts
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Newer refresh settles first
    const newerAccount = makeAccount("250000000");
    const newerApprovals = [makeApproval("apr_new", "APPROVED_SETTLED")];
    const newerActivity = [makeActivity("act_new")];
    secondAccount.resolve(newerAccount);
    secondApprovals.resolve(newerApprovals);
    secondActivity.resolve(newerActivity);
    await secondPromise;

    expect(latestAccount).toEqual(newerAccount);
    expect(latestApprovals).toEqual(newerApprovals);
    expect(latestActivity).toEqual(newerActivity);
    expect(syncBackgroundBadgeCount).toHaveBeenLastCalledWith(0);

    // Older refresh settles late (even if it resolved instead of rejecting with AbortError)
    firstAccount.resolve(makeAccount("10000000"));
    firstApprovals.resolve([makeApproval("apr_stale", "PENDING_APPROVAL")]);
    firstActivity.resolve([makeActivity("act_stale")]);
    await firstPromise;

    // Newer state remains intact
    expect(latestAccount).toEqual(newerAccount);
    expect(latestApprovals).toEqual(newerApprovals);
    expect(latestActivity).toEqual(newerActivity);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledTimes(1);
  });

  it("ignores AbortError rejections cleanly without throwing", async () => {
    const abortError = new DOMException("Aborted", "AbortError");
    const onAccount = vi.fn();
    const onSettled = vi.fn();
    const refresher = createWalletDataRefresher({
      getAccount: () => Promise.reject(abortError),
      listApprovals: () => Promise.reject(abortError),
      listAccountActivity: () => Promise.reject(abortError),
      onAccount,
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
      onSettled,
    });

    const result = await refresher.refresh(TEST_C_ADDRESS, { source: "manual" });
    expect(result).toEqual({
      source: "manual",
      stale: false,
      account: { status: "aborted" },
      approvals: { status: "aborted" },
      activity: { status: "aborted" },
    });
    expect(onAccount).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(result);
  });

  it("returns structured per-resource settlements, propagates source, and filters AbortError from real errors", async () => {
    const account = makeAccount("420000000");
    const activityErr = new Error("Activity endpoint unavailable");
    const abortErr = new DOMException("Aborted", "AbortError");
    const onAccount = vi.fn();
    const onApprovals = vi.fn();
    const onActivity = vi.fn();
    const onStart = vi.fn();
    const onSettled = vi.fn();

    const refresher = createWalletDataRefresher({
      getAccount: async () => account,
      listApprovals: async () => {
        throw abortErr;
      },
      listAccountActivity: async () => {
        throw activityErr;
      },
      onAccount,
      onApprovals,
      onActivity,
      onStart,
      onSettled,
    });

    for (const source of ["initial", "manual", "background"] as const) {
      const result = await refresher.refresh(TEST_C_ADDRESS, { source });
      expect(result).toEqual({
        source,
        stale: false,
        account: { status: "fulfilled", value: account },
        approvals: { status: "aborted" },
        activity: { status: "rejected", reason: activityErr },
      });
    }

    expect(onStart).toHaveBeenNthCalledWith(1, "initial");
    expect(onStart).toHaveBeenNthCalledWith(2, "manual");
    expect(onStart).toHaveBeenNthCalledWith(3, "background");
    expect(onAccount).toHaveBeenCalledTimes(3);
    expect(onApprovals).not.toHaveBeenCalled();
    expect(onActivity).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(3);
  });

  it("suppresses onSettled and marks superseded refresh results as stale", async () => {
    const firstAccount = createDeferred<AccountInfoResponse>();
    const secondAccount = createDeferred<AccountInfoResponse>();
    let call = 0;

    const onSettled = vi.fn();
    const onAccount = vi.fn();
    const refresher = createWalletDataRefresher({
      getAccount: () => (call++ === 0 ? firstAccount.promise : secondAccount.promise),
      listApprovals: async () => [],
      listAccountActivity: async () => [],
      onAccount,
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
      onSettled,
    });

    const firstPromise = refresher.refresh(TEST_C_ADDRESS, { source: "initial" });
    const secondPromise = refresher.refresh(TEST_C_ADDRESS, { source: "manual" });

    const newerAccount = makeAccount("900000000");
    secondAccount.resolve(newerAccount);
    const secondResult = await secondPromise;
    expect(secondResult.stale).toBe(false);
    expect(secondResult.source).toBe("manual");

    firstAccount.reject(new Error("Stale failure"));
    const firstResult = await firstPromise;
    expect(firstResult).toEqual({
      source: "initial",
      stale: true,
      account: { status: "aborted" },
      approvals: { status: "aborted" },
      activity: { status: "aborted" },
    });

    expect(onAccount).toHaveBeenCalledTimes(1);
    expect(onAccount).toHaveBeenCalledWith(newerAccount);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(secondResult);
  });

  it("triggers one coalesced catch-up refresh on SSE reconnect and cleans up listeners/timers", async () => {
    vi.useFakeTimers();

    const signProof = makeTestAdminProofSigner();
    const sseStreams: FakeSseStream[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const sse = new FakeSseStream(init?.signal);
        sseStreams.push(sse);
        return new Response(sse.stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );

    const fakeDoc = createFakeDocument("visible");
    const onRefresh = vi.fn();
    const onError = vi.fn();
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh,
    });

    const unsubscribe = turqApi.subscribeApprovalStream(
      TEST_C_ADDRESS,
      signProof,
      () => scheduler.schedule(),
      onError,
      () => scheduler.schedule(),
    );

    // Initial open does not trigger reconnect refresh
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);
    expect(sseStreams).toHaveLength(1);
    expect(onRefresh).toHaveBeenCalledTimes(0);

    // Error followed by reconnect triggers 1 coalesced catch-up refresh
    sseStreams[0]!.error();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000 + SSE_REFRESH_DEBOUNCE_MS);
    expect(sseStreams).toHaveLength(2);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // A pending debounce timer is canceled on dispose/unsubscribe and active stream is aborted
    sseStreams[1]!.error();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sseStreams).toHaveLength(3);
    scheduler.dispose();
    unsubscribe();

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS * 2);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(sseStreams[2]!.aborted).toBe(true);
    expect(fakeDoc.listenerCount()).toBe(0);
  });
});
