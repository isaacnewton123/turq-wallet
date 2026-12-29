import { afterEach, describe, expect, it, vi } from "vitest";
import { turqApi } from "@/lib/api-client";
import type {
  AccountInfoResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  SSE_REFRESH_DEBOUNCE_MS,
  createSseRefreshScheduler,
  createWalletDataRefresher,
  type VisibilityDocument,
} from "@/lib/wallet-refresh";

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

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  closed = false;
  readonly listeners = new Map<string, Set<EventListener>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, payload?: unknown) {
    const ev =
      type === "approval"
        ? ({ data: JSON.stringify(payload) } as unknown as Event)
        : new Event(type);
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(ev);
    }
  }

  totalListenerCount() {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  close() {
    this.closed = true;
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
  FakeEventSource.instances = [];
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

    const controller = new AbortController();
    await turqApi.getAccount(TEST_C_ADDRESS, controller.signal);
    await turqApi.listApprovals(TEST_C_ADDRESS, "PENDING_APPROVAL", controller.signal);
    await turqApi.listAccountActivity(TEST_C_ADDRESS, 25, controller.signal);

    expect(seenSignals).toEqual([controller.signal, controller.signal, controller.signal]);

    // Omitting signal keeps existing callers working unchanged
    await turqApi.getAccount(TEST_C_ADDRESS);
    await turqApi.listApprovals(TEST_C_ADDRESS);
    await turqApi.listAccountActivity(TEST_C_ADDRESS);
    expect(seenSignals.slice(3)).toEqual([undefined, undefined, undefined]);
  });
});

describe("SSE refresh debouncing, visibility gating, and race guards", () => {
  it("coalesces 10 rapid approval SSE events into 1 refresh batch (3 HTTP calls vs 30 before)", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);

    let httpRequests = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      httpRequests += 1;
      const url = String(input);
      if (url.includes("/activity")) {
        return new Response(JSON.stringify({ c_address: TEST_C_ADDRESS, items: [] }), {
          status: 200,
        });
      }
      if (url.includes("/approvals/")) {
        return new Response(JSON.stringify({ approvals: [] }), { status: 200 });
      }
      return new Response(JSON.stringify(makeAccount("100000000")), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeDoc = createFakeDocument("visible");
    const refresher = createWalletDataRefresher({
      getAccount: (c, s) => turqApi.getAccount(c, s),
      listApprovals: (c, st, s) => turqApi.listApprovals(c, st, s),
      listAccountActivity: (c, l, s) => turqApi.listAccountActivity(c, l, s),
      onAccount: vi.fn(),
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
    });
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh: () => refresher.refresh(TEST_C_ADDRESS),
    });

    const announceNotice = vi.fn();
    const unsubscribe = turqApi.subscribeApprovalStream(
      TEST_C_ADDRESS,
      (ev) => {
        scheduler.schedule();
        if (ev.status === "PENDING_APPROVAL") {
          announceNotice("info", `New AI assistant request waiting: ${ev.summary}`);
        }
      },
      undefined,
      () => scheduler.schedule(),
    );

    const es = FakeEventSource.instances[0]!;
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
      es.emit("approval", ev);
      vi.advanceTimersByTime(20);
    }

    // Immediate toast notifications fire for every PENDING_APPROVAL event before debounce settles
    expect(announceNotice).toHaveBeenCalledTimes(burstCount);
    expect(httpRequests).toBe(0);

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);

    expect(baselineUnthrottledRequests).toBe(30);
    expect(httpRequests).toBe(3);

    scheduler.dispose();
    unsubscribe();
    refresher.cancel();
  });

  it("emits 0 fetches for a 5-event burst while hidden and runs 1 catch-up refresh on visible", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);

    let httpRequests = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      httpRequests += 1;
      const url = String(input);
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
      listApprovals: (c, st, s) => turqApi.listApprovals(c, st, s),
      listAccountActivity: (c, l, s) => turqApi.listAccountActivity(c, l, s),
      onAccount: vi.fn(),
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
    });
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh: () => refresher.refresh(TEST_C_ADDRESS),
    });

    const unsubscribe = turqApi.subscribeApprovalStream(TEST_C_ADDRESS, () => {
      scheduler.schedule();
    });
    const es = FakeEventSource.instances[0]!;

    const hiddenBurst = 5;
    const baselineHiddenRequests = hiddenBurst * 3;
    for (let i = 0; i < hiddenBurst; i++) {
      es.emit("approval", {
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
    await Promise.resolve();
    expect(httpRequests).toBe(3);

    // Toggling hidden -> visible with no new events triggers 0 additional requests
    fakeDoc.setVisibility("hidden");
    fakeDoc.setVisibility("visible");
    await Promise.resolve();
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
    let latestApprovals: ApprovalRecord[] = [];
    let latestActivity: WalletActivityItem[] = [];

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

    // Older refresh settles late (even if it resolved instead of rejecting with AbortError)
    firstAccount.resolve(makeAccount("10000000"));
    firstApprovals.resolve([makeApproval("apr_stale", "PENDING_APPROVAL")]);
    firstActivity.resolve([makeActivity("act_stale")]);
    await firstPromise;

    // Newer state remains intact
    expect(latestAccount).toEqual(newerAccount);
    expect(latestApprovals).toEqual(newerApprovals);
    expect(latestActivity).toEqual(newerActivity);
  });

  it("ignores AbortError rejections cleanly without throwing", async () => {
    const abortError = new DOMException("Aborted", "AbortError");
    const onAccount = vi.fn();
    const refresher = createWalletDataRefresher({
      getAccount: () => Promise.reject(abortError),
      listApprovals: () => Promise.reject(abortError),
      listAccountActivity: () => Promise.reject(abortError),
      onAccount,
      onApprovals: vi.fn(),
      onActivity: vi.fn(),
    });

    await expect(refresher.refresh(TEST_C_ADDRESS)).resolves.toBeUndefined();
    expect(onAccount).not.toHaveBeenCalled();
  });

  it("triggers one coalesced catch-up refresh on EventSource reconnect and cleans up listeners/timers", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);

    const fakeDoc = createFakeDocument("visible");
    const onRefresh = vi.fn();
    const onError = vi.fn();
    const scheduler = createSseRefreshScheduler({
      doc: fakeDoc.doc,
      onRefresh,
    });

    const unsubscribe = turqApi.subscribeApprovalStream(
      TEST_C_ADDRESS,
      () => scheduler.schedule(),
      onError,
      () => scheduler.schedule(),
    );
    const es = FakeEventSource.instances[0]!;

    // Initial open does not trigger reconnect refresh
    es.emit("open");
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);
    expect(onRefresh).toHaveBeenCalledTimes(0);

    // Error followed by reconnect open triggers 1 coalesced catch-up refresh
    es.emit("error");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(es.closed).toBe(false);

    es.emit("open");
    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // A pending debounce timer is canceled on dispose/unsubscribe and listeners are removed
    es.emit("error");
    es.emit("open");
    scheduler.dispose();
    unsubscribe();

    await vi.advanceTimersByTimeAsync(SSE_REFRESH_DEBOUNCE_MS * 2);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(es.closed).toBe(true);
    expect(es.totalListenerCount()).toBe(0);
    expect(fakeDoc.listenerCount()).toBe(0);
  });
});
