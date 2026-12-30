import { afterEach, describe, expect, it, vi } from "vitest";
import { turqApi } from "@/lib/api-client";
import type {
  AccountInfoResponse,
  AdminProofSigner,
  ApprovalRecord,
  ApprovalSseEvent,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  SSE_REFRESH_DEBOUNCE_MS,
  createSseRefreshScheduler,
  createWalletDataRefresher,
  type VisibilityDocument,
} from "@turq/wallet-core/wallet-refresh";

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

describe("extension turqApi AbortSignal forwarding", () => {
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

    await turqApi.getAccount(TEST_C_ADDRESS);
    await turqApi.listApprovals(TEST_C_ADDRESS, signProof);
    await turqApi.listAccountActivity(TEST_C_ADDRESS);
    const defaultSignals = seenSignals.slice(3);
    expect(defaultSignals).toHaveLength(3);
    for (const signal of defaultSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }

    controller.abort();
    for (const signal of composedSignals) {
      expect(signal?.aborted).toBe(true);
    }
    for (const signal of defaultSignals) {
      expect(signal?.aborted).toBe(false);
    }
  });
});

describe("extension SSE refresh debouncing, visibility gating, badge sync, and race guards", () => {
  it("coalesces 10 rapid approval SSE events into 1 refresh batch and syncs background badge count", async () => {
    vi.useFakeTimers();

    const signProof = makeTestAdminProofSigner();
    const sseStreams: FakeSseStream[] = [];
    let httpRequests = 0;
    const pendingApprovals = [
      makeApproval("apr_1", "PENDING_APPROVAL"),
      makeApproval("apr_2", "PENDING_APPROVAL"),
      makeApproval("apr_3", "APPROVED_SETTLED"),
    ];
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
        return new Response(JSON.stringify({ approvals: pendingApprovals }), { status: 200 });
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
        const count = next.filter((a) => a.status === "PENDING_APPROVAL").length;
        syncBackgroundBadgeCount(count);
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
    for (let i = 0; i < 10; i++) {
      sse.emitApproval({
        approval_id: `apr_${i}`,
        c_address: TEST_C_ADDRESS,
        status: "PENDING_APPROVAL",
        summary: `Send ${i + 1} XLM`,
        tx_hash: null,
        risk_flags: [],
        timestamp: "2026-01-01T00:00:00Z",
      } satisfies ApprovalSseEvent);
      await vi.advanceTimersByTimeAsync(20);
    }

    expect(announceNotice).toHaveBeenCalledTimes(10);
    expect(httpRequests).toBe(0);

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);

    expect(httpRequests).toBe(3);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledTimes(1);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledWith(2);

    scheduler.dispose();
    unsubscribe();
    refresher.cancel();
  });

  it("emits 0 fetches while hidden and runs 1 catch-up refresh when tab becomes visible", async () => {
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
      return new Response(JSON.stringify(makeAccount("90000000")), { status: 200 });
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

    for (let i = 0; i < 5; i++) {
      sse.emitApproval({
        approval_id: `apr_hidden_${i}`,
        c_address: TEST_C_ADDRESS,
        status: "PENDING_APPROVAL",
        summary: `Hidden ${i}`,
        tx_hash: null,
        risk_flags: [],
        timestamp: "2026-01-01T00:00:00Z",
      } satisfies ApprovalSseEvent);
    }

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS * 5);
    expect(httpRequests).toBe(0);

    fakeDoc.setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(httpRequests).toBe(3);

    scheduler.dispose();
    unsubscribe();
    refresher.cancel();
  });

  it("discards stale out-of-order responses and aborts superseded requests", async () => {
    const firstAccount = createDeferred<AccountInfoResponse>();
    const firstApprovals = createDeferred<ApprovalRecord[]>();
    const firstActivity = createDeferred<WalletActivityItem[]>();

    const secondAccount = createDeferred<AccountInfoResponse>();
    const secondApprovals = createDeferred<ApprovalRecord[]>();
    const secondActivity = createDeferred<WalletActivityItem[]>();

    const signals: Array<AbortSignal | undefined> = [];
    let callIndex = 0;

    let latestAccount: AccountInfoResponse | null = null;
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
      onApprovals: (next) => {
        syncBackgroundBadgeCount(next.filter((a) => a.status === "PENDING_APPROVAL").length);
      },
      onActivity: vi.fn(),
    });

    const firstPromise = refresher.refresh(TEST_C_ADDRESS);
    const secondPromise = refresher.refresh(TEST_C_ADDRESS);

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    const newerAccount = makeAccount("300000000");
    secondAccount.resolve(newerAccount);
    secondApprovals.resolve([makeApproval("apr_new", "APPROVED_SETTLED")]);
    secondActivity.resolve([makeActivity("act_new")]);
    await secondPromise;

    expect(latestAccount).toEqual(newerAccount);
    expect(syncBackgroundBadgeCount).toHaveBeenLastCalledWith(0);

    firstAccount.resolve(makeAccount("10000000"));
    firstApprovals.resolve([makeApproval("apr_old", "PENDING_APPROVAL")]);
    firstActivity.resolve([makeActivity("act_old")]);
    await firstPromise;

    expect(latestAccount).toEqual(newerAccount);
    expect(syncBackgroundBadgeCount).toHaveBeenCalledTimes(1);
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
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh,
    });

    const unsubscribe = turqApi.subscribeApprovalStream(
      TEST_C_ADDRESS,
      signProof,
      () => scheduler.schedule(),
      undefined,
      () => scheduler.schedule(),
    );

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);
    expect(sseStreams).toHaveLength(1);
    expect(onRefresh).toHaveBeenCalledTimes(0);

    sseStreams[0]!.error();
    await vi.advanceTimersByTimeAsync(1000 + SSE_REFRESH_DEBOUNCE_MS);
    expect(sseStreams).toHaveLength(2);
    expect(onRefresh).toHaveBeenCalledTimes(1);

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
