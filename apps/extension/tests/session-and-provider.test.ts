import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_IDENTITY_STORAGE_KEY } from "@/lib/crypto/identity-mirror";
import { CONNECTED_SITES_KEY } from "@/lib/extension-bridge";
import {
  isAllowedDappOrigin,
  sealSessionPassphrase,
  unsealSessionPassphrase,
} from "@/lib/session-seal";

describe("extension session seal and origin checks", () => {
  it("seals and unseals passphrases via AES-256-GCM", async () => {
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase("my-vault-passphrase", 15, now);

    expect(envelope.ciphertextB64).not.toContain("my-vault-passphrase");
    expect(envelope.expiresAt).toBe(now + 15 * 60_000);

    const restored = await unsealSessionPassphrase(envelope, now + 60_000);
    expect(restored?.passphrase).toBe("my-vault-passphrase");
    expect(restored?.autoLockMinutes).toBe(15);

    const expired = await unsealSessionPassphrase(envelope, now + 15 * 60_000);
    expect(expired).toBeNull();
  });

  it("supports never-expiring session when autoLockMinutes is 0", async () => {
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase("long-session", 0, now);
    expect(envelope.expiresAt).toBe(0);
    const restored = await unsealSessionPassphrase(envelope, now + 86_400_000);
    expect(restored?.passphrase).toBe("long-session");
  });

  it("rejects tampered ciphertext", async () => {
    const envelope = await sealSessionPassphrase("secret", 10);
    const tampered = { ...envelope, ivB64: btoa("123456789012") };
    expect(await unsealSessionPassphrase(tampered)).toBeNull();
  });

  it("restricts dApp origins to http and https", () => {
    expect(isAllowedDappOrigin("https://app.turqwallet.xyz/swap?x=1")).toBe(
      "https://app.turqwallet.xyz",
    );
    expect(isAllowedDappOrigin("http://127.0.0.1:4123/test")).toBe("http://127.0.0.1:4123");
    expect(isAllowedDappOrigin("chrome-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("moz-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("file:///tmp/index.html")).toBeNull();
    expect(isAllowedDappOrigin("javascript:alert(1)")).toBeNull();
    expect(isAllowedDappOrigin(undefined)).toBeNull();
  });
});

interface RpcResponse {
  ok: boolean;
  result?: unknown;
  error?: { code: number; message: string } | string;
}

interface BackgroundHarness {
  localStore: Record<string, unknown>;
  sessionStore: Record<string, unknown>;
  createdWindows: Array<{ id: number; url: string; reqId: string }>;
  removedWindowIds: number[];
  sendMessage: (
    msg: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => Promise<RpcResponse>;
  closeWindow: (windowId: number) => void;
  closeAllOpenWindows: () => void;
}

const TEST_IDENTITY = {
  c_address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  public_key_hex: "00".repeat(32),
  public_key_sha256_hex: "11".repeat(32),
  deploy_salt_hex: "22".repeat(32),
  factory_contract_id: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  created_at: "2026-01-01T00:00:00.000Z",
};

const TRUSTED_EXTENSION_SENDER = {
  id: "turq-test-ext",
  url: "chrome-extension://turq-test-ext/confirm.html",
};

function makeStorageArea(store: Record<string, unknown>) {
  return {
    get: vi.fn(async (key?: string | string[] | null) => {
      if (typeof key === "string") {
        return { [key]: store[key] };
      }
      if (Array.isArray(key)) {
        const out: Record<string, unknown> = {};
        for (const k of key) out[k] = store[k];
        return out;
      }
      return { ...store };
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (key: string | string[]) => {
      for (const k of Array.isArray(key) ? key : [key]) {
        delete store[k];
      }
    }),
    setAccessLevel: vi.fn(async () => {}),
  };
}

async function createBackgroundHarness(options?: {
  identity?: typeof TEST_IDENTITY | null;
  connectedOrigins?: string[];
}): Promise<BackgroundHarness> {
  vi.resetModules();

  const localStore: Record<string, unknown> = {
    [CONNECTED_SITES_KEY]: (options?.connectedOrigins ?? []).map((origin) => ({
      origin,
      cAddress: TEST_IDENTITY.c_address,
      connectedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  if (options?.identity !== null) {
    localStore[PUBLIC_IDENTITY_STORAGE_KEY] = options?.identity ?? TEST_IDENTITY;
  }
  const sessionStore: Record<string, unknown> = {};

  type MessageListener = (
    message: unknown,
    sender: unknown,
    sendResponse: (resp: RpcResponse) => void,
  ) => boolean | undefined;
  const messageListeners: MessageListener[] = [];
  const windowRemovedListeners: Array<(windowId: number) => void> = [];
  const createdWindows: Array<{ id: number; url: string; reqId: string }> = [];
  const removedWindowIds: number[] = [];
  let nextWindowId = 100;

  const mockBrowser = {
    runtime: {
      id: "turq-test-ext",
      getURL: vi.fn((path: string) => `chrome-extension://turq-test-ext${path}`),
      sendMessage: vi.fn(async () => ({})),
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListeners.push(fn);
        }),
      },
    },
    storage: {
      local: makeStorageArea(localStore),
      session: makeStorageArea(sessionStore),
    },
    alarms: {
      create: vi.fn(),
      clear: vi.fn(async () => true),
      onAlarm: { addListener: vi.fn() },
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => {}),
    },
    windows: {
      create: vi.fn(async (opts: { url: string }) => {
        const id = nextWindowId++;
        const parsed = new URL(opts.url);
        const reqId = parsed.searchParams.get("reqId") ?? "";
        createdWindows.push({ id, url: opts.url, reqId });
        return { id };
      }),
      remove: vi.fn(async (windowId: number) => {
        removedWindowIds.push(windowId);
      }),
      onRemoved: {
        addListener: vi.fn((fn: (windowId: number) => void) => {
          windowRemovedListeners.push(fn);
        }),
      },
    },
  };

  vi.stubGlobal("browser", mockBrowser);
  vi.stubGlobal("defineBackground", (fn: () => void) => {
    fn();
    return fn;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  );

  await import("@/entrypoints/background");
  expect(messageListeners.length).toBeGreaterThan(0);

  const listener = messageListeners[0];
  if (!listener) {
    throw new Error("Expected background onMessage listener to be registered");
  }

  const sendMessage = (
    msg: Record<string, unknown>,
    sender: Record<string, unknown>,
  ): Promise<RpcResponse> =>
    new Promise((resolve) => {
      listener(msg, sender, (resp) => resolve(resp));
    });

  const closeWindow = (windowId: number) => {
    for (const listener of windowRemovedListeners) {
      listener(windowId);
    }
  };

  const closeAllOpenWindows = () => {
    for (const win of createdWindows) {
      closeWindow(win.id);
    }
  };

  return {
    localStore,
    sessionStore,
    createdWindows,
    removedWindowIds,
    sendMessage,
    closeWindow,
    closeAllOpenWindows,
  };
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe("background dApp RPC authorization and popup caps", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.unstubAllGlobals();
  });

  it("rejects signing RPCs from unconnected origins with 4100 and opens 0 popups", async () => {
    const h = await createBackgroundHarness({ connectedOrigins: [] });
    harnesses.push(h);

    const unconnectedSender = {
      id: "turq-test-ext",
      tab: { id: 42, url: "https://unconnected.example/probe" },
    };

    const responses = await Promise.all([
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hi" } },
        unconnectedSender,
      ),
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_auth_entry", params: { preimageXdr: "AAAA" } },
        unconnectedSender,
      ),
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_transaction", params: { unsignedXdr: "AAAA" } },
        unconnectedSender,
      ),
    ]);

    expect(h.createdWindows).toHaveLength(0);
    for (const resp of responses) {
      expect(resp).toEqual({
        ok: false,
        error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
      });
    }
  });

  it("caps concurrent turq:connect requests per origin to 1 and rejects excess with -32002", async () => {
    const h = await createBackgroundHarness({ connectedOrigins: [] });
    harnesses.push(h);

    const sender = {
      id: "turq-test-ext",
      tab: { id: 10, url: "https://dapp.example/app" },
    };

    const firstPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    await flushMicrotasks();

    expect(h.createdWindows).toHaveLength(1);

    const secondResp = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    expect(secondResp).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "A Turq Wallet approval request is already pending for this site.",
      },
    });
    expect(h.createdWindows).toHaveLength(1);

    // Closing the popup releases the per-origin slot
    h.closeWindow(h.createdWindows[0]!.id);
    const firstResp = await firstPromise;
    expect(firstResp).toEqual({
      ok: false,
      error: { code: 4001, message: "Request declined in Turq Wallet." },
    });

    const thirdPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(2);

    h.closeWindow(h.createdWindows[1]!.id);
    await thirdPromise;
  });

  it("caps concurrent signing requests from a connected origin and enforces global popup cap", async () => {
    const origins = [
      "https://one.example",
      "https://two.example",
      "https://three.example",
      "https://four.example",
      "https://five.example",
      "https://six.example",
    ];
    const h = await createBackgroundHarness({ connectedOrigins: origins });
    harnesses.push(h);

    const firstSender = { id: "turq-test-ext", tab: { id: 1, url: `${origins[0]}/sign` } };
    const firstSign = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "msg-1" } },
      firstSender,
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);

    // Same origin second concurrent signing request rejected with -32002
    const duplicateSign = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_transaction", params: { unsignedXdr: "AAAA" } },
      firstSender,
    );
    expect(duplicateSign).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "A Turq Wallet approval request is already pending for this site.",
      },
    });
    expect(h.createdWindows).toHaveLength(1);

    // Fill global cap (5 total across distinct origins)
    const otherPending: Promise<RpcResponse>[] = [firstSign];
    for (let i = 1; i < 5; i += 1) {
      otherPending.push(
        h.sendMessage(
          { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: `msg-${i}` } },
          { id: "turq-test-ext", tab: { id: i + 1, url: `${origins[i]}/sign` } },
        ),
      );
      await flushMicrotasks();
    }
    expect(h.createdWindows).toHaveLength(5);

    // 6th distinct origin hits global cap and is rejected with -32002
    const sixthResp = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "msg-6" } },
      { id: "turq-test-ext", tab: { id: 6, url: `${origins[5]}/sign` } },
    );
    expect(sixthResp).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "Too many Turq Wallet approval requests are already pending.",
      },
    });
    expect(h.createdWindows).toHaveLength(5);

    h.closeAllOpenWindows();
    await Promise.all(otherPending);
  });

  it("cancels and closes pending signing popups when the site is disconnected", async () => {
    const origin = "https://connected.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hello" } },
      { id: "turq-test-ext", tab: { id: 7, url: `${origin}/trade` } },
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const popupId = h.createdWindows[0]!.id;

    await h.sendMessage(
      { type: "TURQ_INTERNAL_DISCONNECT_SITE", origin },
      TRUSTED_EXTENSION_SENDER,
    );

    const signResp = await signPromise;
    expect(signResp).toEqual({
      ok: false,
      error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
    });
    expect(h.removedWindowIds).toContain(popupId);
  });

  it("re-verifies site connection when resolving a pending signing approval", async () => {
    const origin = "https://race.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hello" } },
      { id: "turq-test-ext", tab: { id: 9, url: `${origin}/sign` } },
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const { reqId } = h.createdWindows[0]!;

    // Simulate the site being removed from connected storage before approval resolution
    h.localStore[CONNECTED_SITES_KEY] = [];

    const resolveResp = await h.sendMessage(
      {
        type: "TURQ_INTERNAL_RESOLVE_DAPP_REQ",
        reqId,
        approved: true,
        result: { signatureHex: "deadbeef" },
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(resolveResp.ok).toBe(false);

    const signResp = await signPromise;
    expect(signResp).toEqual({
      ok: false,
      error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
    });
  });

  it("allows a connected origin to approve and receive a signature", async () => {
    const origin = "https://legit.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "verify me" } },
      { id: "turq-test-ext", tab: { id: 12, url: `${origin}/app` } },
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const { reqId } = h.createdWindows[0]!;

    const resolveResp = await h.sendMessage(
      {
        type: "TURQ_INTERNAL_RESOLVE_DAPP_REQ",
        reqId,
        approved: true,
        result: { signatureHex: "abcd1234" },
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(resolveResp).toEqual({ ok: true });

    const signResp = await signPromise;
    expect(signResp).toEqual({ ok: true, result: { signatureHex: "abcd1234" } });
  });
});

