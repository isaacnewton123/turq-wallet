import { afterEach, describe, expect, it, vi } from "vitest";
import { mirrorPublicIdentity, PUBLIC_IDENTITY_STORAGE_KEY } from "@/lib/crypto/identity-mirror";
import { CONNECTED_SITES_KEY, SESSION_TOUCH_MIN_INTERVAL_MS } from "@/lib/extension-bridge";
import {
  isAllowedDappOrigin,
  sealSessionPassphrase,
  type SealedSessionEnvelope,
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

  it("seals and unseals 32-byte signing seed with bound publicKeyHex and rejects AAD tampering", async () => {
    const now = 1_760_000_000_000;
    const seed = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
    const publicKeyHex = "ab".repeat(1952);
    const envelope = await sealSessionPassphrase("vault-pass", 15, now, {
      signingSeed: seed,
      publicKeyHex,
    });

    expect(envelope.version).toBe(2);
    expect(envelope.publicKeyHex).toBe(publicKeyHex);
    expect(envelope.ciphertextB64).not.toContain("vault-pass");

    const restored = await unsealSessionPassphrase(envelope, now + 30_000);
    expect(restored?.passphrase).toBe("vault-pass");
    expect(restored?.publicKeyHex).toBe(publicKeyHex);
    expect(restored?.signingSeed).toEqual(seed);
    restored?.signingSeed?.fill(0);

    // Tampering with AAD-bound publicKeyHex or expiresAt must fail decryption
    expect(
      await unsealSessionPassphrase({ ...envelope, publicKeyHex: "cd".repeat(1952) }, now + 30_000),
    ).toBeNull();
    expect(
      await unsealSessionPassphrase(
        { ...envelope, expiresAt: envelope.expiresAt + 60_000 },
        now + 30_000,
      ),
    ).toBeNull();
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
  localArea: ReturnType<typeof makeStorageArea>;
  sessionArea: ReturnType<typeof makeStorageArea>;
  alarmsCreate: ReturnType<typeof vi.fn>;
  alarmsClear: ReturnType<typeof vi.fn>;
  actionSetBadgeText: ReturnType<typeof vi.fn>;
  createdWindows: Array<{ id: number; url: string; reqId: string }>;
  removedWindowIds: number[];
  sendMessage: (
    msg: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => Promise<RpcResponse>;
  triggerAlarm: (name: string) => void;
  triggerInstalled: () => void;
  triggerStartup: () => void;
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
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];
  const installedListeners: Array<() => void> = [];
  const startupListeners: Array<() => void> = [];
  const createdWindows: Array<{ id: number; url: string; reqId: string }> = [];
  const removedWindowIds: number[] = [];
  let nextWindowId = 100;

  const localArea = makeStorageArea(localStore);
  const sessionArea = makeStorageArea(sessionStore);
  const alarmsCreate = vi.fn();
  const alarmsClear = vi.fn(async () => true);
  const actionSetBadgeText = vi.fn(async () => {});

  const mockBrowser = {
    runtime: {
      id: "turq-test-ext",
      getURL: vi.fn((path: string) => `chrome-extension://turq-test-ext${path}`),
      sendMessage: vi.fn(async () => ({})),
      onInstalled: {
        addListener: vi.fn((fn: () => void) => {
          installedListeners.push(fn);
        }),
      },
      onStartup: {
        addListener: vi.fn((fn: () => void) => {
          startupListeners.push(fn);
        }),
      },
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListeners.push(fn);
        }),
      },
    },
    storage: {
      local: localArea,
      session: sessionArea,
    },
    alarms: {
      create: alarmsCreate,
      clear: alarmsClear,
      onAlarm: {
        addListener: vi.fn((fn: (alarm: { name: string }) => void) => {
          alarmListeners.push(fn);
        }),
      },
    },
    action: {
      setBadgeText: actionSetBadgeText,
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

  const triggerAlarm = (name: string) => {
    for (const fn of alarmListeners) {
      fn({ name });
    }
  };

  const triggerInstalled = () => {
    for (const fn of installedListeners) {
      fn();
    }
  };

  const triggerStartup = () => {
    for (const fn of startupListeners) {
      fn();
    }
  };

  return {
    localStore,
    sessionStore,
    localArea,
    sessionArea,
    alarmsCreate,
    alarmsClear,
    actionSetBadgeText,
    createdWindows,
    removedWindowIds,
    sendMessage,
    triggerAlarm,
    triggerInstalled,
    triggerStartup,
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

  it("clears sealed seed on manual lock, auto-lock alarm, and browser startup, and never stores seed in local storage", async () => {
    const h = await createBackgroundHarness();
    harnesses.push(h);

    const seed = Array.from({ length: 32 }, (_, i) => (i + 11) & 0xff);
    const seedCopy = () => [...seed];

    // Seal session with seed + publicKeyHex
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    // Seed must live only in storage.session, never storage.local
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    expect(JSON.stringify(h.localStore)).not.toContain("turq_session_envelope_v1");

    const restored = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & {
      unlocked?: boolean;
      passphrase?: string | null;
      signingSeed?: number[] | null;
      publicKeyHex?: string | null;
    };
    expect(restored.ok).toBe(true);
    expect(restored.unlocked).toBe(true);
    expect(restored.passphrase).toBe("strong-passphrase");
    expect(restored.signingSeed).toEqual(seed);
    expect(restored.publicKeyHex).toBe(TEST_IDENTITY.public_key_hex);

    // Touch preserves the sealed seed
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);
    const afterTouch = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { signingSeed?: number[] | null };
    expect(afterTouch.signingSeed).toEqual(seed);

    // 1. Manual lock clears sealed seed
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_CLEAR" }, TRUSTED_EXTENSION_SENDER);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const afterManualLock = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string | null; signingSeed?: unknown };
    expect(afterManualLock.unlocked).toBe(false);
    expect(afterManualLock.passphrase).toBeNull();
    expect(afterManualLock.signingSeed).toBeNull();

    // 2. Auto-lock alarm clears sealed seed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 5,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    h.triggerAlarm("turq-auto-lock");
    await flushMicrotasks(12);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const afterAutoLock = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; signingSeed?: unknown };
    expect(afterAutoLock.unlocked).toBe(false);
    expect(afterAutoLock.signingSeed).toBeNull();

    // 3. Browser startup clears sealed seed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const afterStartup = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; signingSeed?: unknown };
    expect(afterStartup.unlocked).toBe(false);
    expect(afterStartup.signingSeed).toBeNull();
  });
});

describe("identity mirror deduplication and parallel worker client hydration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("skips redundant browser.storage.local writes when mirrored identity has not changed", async () => {
    const store: Record<string, unknown> = {};
    const localArea = makeStorageArea(store);
    vi.stubGlobal("browser", { storage: { local: localArea } });

    const idA = {
      c_address: TEST_IDENTITY.c_address,
      public_key_hex: TEST_IDENTITY.public_key_hex,
      public_key_sha256_hex: TEST_IDENTITY.public_key_sha256_hex,
      deploy_salt_hex: TEST_IDENTITY.deploy_salt_hex,
      factory_contract_id: TEST_IDENTITY.factory_contract_id,
    };

    await mirrorPublicIdentity(idA);
    expect(localArea.set).toHaveBeenCalledTimes(1);

    // Same identity again: no additional storage.local.set call
    await mirrorPublicIdentity({ ...idA });
    expect(localArea.set).toHaveBeenCalledTimes(1);

    // Changed factory triggers a write
    await mirrorPublicIdentity({ ...idA, factory_contract_id: "CNEWFACTORY" });
    expect(localArea.set).toHaveBeenCalledTimes(2);

    // Clearing removes once; clearing again is a no-op
    await mirrorPublicIdentity(null);
    expect(localArea.remove).toHaveBeenCalledTimes(1);
    await mirrorPublicIdentity(null);
    expect(localArea.remove).toHaveBeenCalledTimes(1);
  });

  it("overlaps WASM initialization with getBackgroundSession and clears session on mismatched seed", async () => {
    const localStore: Record<string, unknown> = {};
    const localArea = makeStorageArea(localStore);
    const events: string[] = [];
    const sentMessages: Array<Record<string, unknown>> = [];

    let resolveFetch!: (val: { ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }) => void;
    const fetchPromise = new Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>(
      (resolve) => {
        resolveFetch = resolve;
      },
    );

    vi.stubGlobal("window", globalThis);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        events.push("fetch_start");
        return fetchPromise;
      }),
    );

    const seed = Array.from({ length: 32 }, (_, i) => i + 1);
    vi.stubGlobal("browser", {
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://ext${p}`),
        sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
          sentMessages.push(msg);
          if (msg.type === "TURQ_INTERNAL_SESSION_GET") {
            events.push("bg_session_get");
            return {
              ok: true,
              unlocked: true,
              passphrase: "pass",
              signingSeed: [...seed],
              publicKeyHex: TEST_IDENTITY.public_key_hex,
              autoLockMinutes: 15,
            };
          }
          return { ok: true };
        }),
      },
      storage: { local: localArea },
    });

    const workerMessages: Array<{ type: string }> = [];
    class FakeWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(msg: { id: string; type: string }, transfer?: Transferable[]) {
        // Mirror real browser Worker.postMessage semantics by detaching transferred ArrayBuffers
        if (transfer && transfer.length > 0) {
          structuredClone(msg, { transfer });
        }
        workerMessages.push({ type: msg.type });
        if (msg.type === "INIT_WASM") {
          this.onmessage?.({ data: { id: msg.id, ok: true, result: { ready: true } } });
        } else if (msg.type === "HYDRATE_SESSION") {
          // Simulate mismatched seed rejection leaving worker locked
          this.onmessage?.({
            data: {
              id: msg.id,
              ok: true,
              result: {
                status: "locked",
                identity: TEST_IDENTITY,
                autoLockMinutes: 15,
                wasmVersion: "0.1.0",
              },
            },
          });
        }
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const { ExtensionCryptoWorkerClient } = await import("@/lib/crypto/worker-client");
    const client = new ExtensionCryptoWorkerClient();

    const statusPromise = client.getStatus();
    await flushMicrotasks(4);

    // Both WASM fetch AND getBackgroundSession must have started before fetch settles
    expect(events).toContain("fetch_start");
    expect(events).toContain("bg_session_get");

    resolveFetch({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
    const snap = await statusPromise;

    expect(snap.status).toBe("locked");
    // Combined status + hydration: no separate GET_STATUS RPC was sent
    expect(workerMessages.map((m) => m.type)).toEqual(["INIT_WASM", "HYDRATE_SESSION"]);
    // Failed hydration must clear the invalid background session envelope
    expect(sentMessages.some((m) => m.type === "TURQ_INTERNAL_SESSION_CLEAR")).toBe(true);
  });
});

describe("session touch throttling, reseal gating, and mutation serialization", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("coalesces concurrent client touches, throttles within 15s, retries after failure, and syncs lifecycle timestamps", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    vi.resetModules();

    let resolveFirstTouch!: (val: { ok: boolean }) => void;
    let failNextTouch = false;
    const sendMessage = vi.fn((msg: { type: string }) => {
      if (msg.type === "TURQ_INTERNAL_SESSION_TOUCH") {
        if (failNextTouch) {
          failNextTouch = false;
          return Promise.reject(new Error("service worker reloading"));
        }
        if (sendMessage.mock.calls.length === 1) {
          return new Promise<{ ok: boolean }>((resolve) => {
            resolveFirstTouch = resolve;
          });
        }
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal("browser", {
      runtime: { sendMessage },
    });

    const bridge = await import("@/lib/extension-bridge");

    // Concurrent signing burst shares one in-flight touch message
    const burst = Promise.all([
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
    ]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "TURQ_INTERNAL_SESSION_TOUCH" });

    resolveFirstTouch({ ok: true });
    await burst;

    // Calls within the 15s interval are skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS - 1);
    await Promise.all([bridge.touchBackgroundSession(), bridge.touchBackgroundSession()]);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // At 15s boundary, transient failure does not update timestamp so next call retries
    vi.advanceTimersByTime(1);
    failNextTouch = true;
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(2);

    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(3);

    // setBackgroundUnlockedSession updates timestamp so immediate touch is skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await bridge.setBackgroundUnlockedSession("pass", 15);
    expect(sendMessage).toHaveBeenCalledTimes(4);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(4);

    // setBackgroundAutoLockMinutes updates timestamp so immediate touch is skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await bridge.setBackgroundAutoLockMinutes(10);
    expect(sendMessage).toHaveBeenCalledTimes(5);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(5);

    // clearBackgroundSession resets timestamp so next touch sends immediately
    await bridge.clearBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(6);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(7);
  });

  it("throttles background touch resealing to at most once per 15s interval and skips local storage writes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    const seed = Array.from({ length: 32 }, (_, i) => (i + 5) & 0xff);
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: [...seed],
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    const initialEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    expect(initialEnvelope).toBeDefined();

    h.localArea.set.mockClear();
    h.sessionArea.set.mockClear();
    h.alarmsCreate.mockClear();
    h.alarmsClear.mockClear();

    // Parallel touch burst within 15s performs zero reseals, storage writes, or alarm resets
    await Promise.all(
      Array.from({ length: 5 }, () =>
        h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER),
      ),
    );
    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(0);

    // After 15s, a parallel burst of 5 touches reseals exactly once and never writes local storage
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER),
      ),
    );

    expect(h.sessionArea.set).toHaveBeenCalledTimes(1);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(1);
    expect(h.alarmsCreate).toHaveBeenCalledWith("turq-auto-lock", { delayInMinutes: 15 });

    const resealedEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    expect(resealedEnvelope.expiresAt).toBe(
      initialEnvelope.expiresAt + SESSION_TOUCH_MIN_INTERVAL_MS,
    );

    const restored = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string; signingSeed?: number[] };
    expect(restored.unlocked).toBe(true);
    expect(restored.passphrase).toBe("strong-passphrase");
    expect(restored.signingSeed).toEqual(seed);
  });

  it("skips resealing for never-expiring sessions when autoLockMinutes and expiresAt are both 0", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "never-lock-pass",
        autoLockMinutes: 0,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    h.localArea.set.mockClear();
    h.sessionArea.set.mockClear();
    h.alarmsCreate.mockClear();

    vi.advanceTimersByTime(60_000);
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
  });

  it("fails and clears storage on expired or AAD-tampered future expiresAt envelopes during touch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    // 1. Expired envelope is cleared instead of resealed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "expiring-pass",
        autoLockMinutes: 1,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    h.sessionArea.set.mockClear();
    vi.advanceTimersByTime(60_000);
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();

    // 2. Tampered future expiresAt bypasses skip gate, fails AAD verification, and clears storage
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "tamper-test-pass",
        autoLockMinutes: 15,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    const envelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    h.sessionStore["turq_session_envelope_v1"] = {
      ...envelope,
      expiresAt: envelope.expiresAt + 60_000,
    };

    h.sessionArea.set.mockClear();
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
  });

  it("serializes queued clear behind an in-flight touch so a locked session is never resurrected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "race-pass",
        autoLockMinutes: 15,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);

    // Pause the session storage write triggered by the first touch
    let signalTouchWriteStarted!: () => void;
    const touchWriteStarted = new Promise<void>((resolve) => {
      signalTouchWriteStarted = resolve;
    });
    let releaseTouchWrite!: () => void;
    const origSet = h.sessionArea.set.getMockImplementation()!;
    h.sessionArea.set.mockImplementationOnce(async (items: Record<string, unknown>) => {
      signalTouchWriteStarted();
      await new Promise<void>((resolve) => {
        releaseTouchWrite = resolve;
      });
      await origSet(items);
    });

    const touchBeforeClear = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_TOUCH" },
      TRUSTED_EXTENSION_SENDER,
    );
    const clearPromise = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_CLEAR" },
      TRUSTED_EXTENSION_SENDER,
    );
    const touchAfterClear = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_TOUCH" },
      TRUSTED_EXTENSION_SENDER,
    );

    await touchWriteStarted;
    releaseTouchWrite();
    await Promise.all([touchBeforeClear, clearPromise, touchAfterClear]);

    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const state = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string | null };
    expect(state.unlocked).toBe(false);
    expect(state.passphrase).toBeNull();
  });
});

describe("background badge alarm removal and event-driven badge sync", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("never schedules a periodic badge poll alarm and performs zero storage reads or AES-GCM decryptions on startup", async () => {
    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt");
    const h = await createBackgroundHarness();
    harnesses.push(h);
    await flushMicrotasks();

    expect(h.alarmsCreate).not.toHaveBeenCalled();
    expect(h.sessionArea.get).not.toHaveBeenCalled();
    expect(h.localArea.get).not.toHaveBeenCalled();
    expect(decryptSpy).not.toHaveBeenCalled();

    // A stray legacy badge poll alarm firing does nothing
    h.triggerAlarm("turq-badge-poll");
    await flushMicrotasks();
    expect(h.sessionArea.get).not.toHaveBeenCalled();
    expect(h.localArea.get).not.toHaveBeenCalled();
    expect(decryptSpy).not.toHaveBeenCalled();
  });

  it("clears the legacy turq-badge-poll alarm on install/update and browser startup", async () => {
    const h = await createBackgroundHarness();
    harnesses.push(h);

    h.alarmsClear.mockClear();
    h.triggerInstalled();
    await flushMicrotasks();
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-badge-poll");
    expect(h.alarmsCreate).not.toHaveBeenCalled();
    expect(h.sessionArea.get).not.toHaveBeenCalled();

    h.alarmsClear.mockClear();
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-badge-poll");
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-auto-lock");
    expect(h.alarmsCreate).not.toHaveBeenCalled();
  });

  it("syncs badge counts via TURQ_INTERNAL_SYNC_BADGE and dApp popups, and clears on lock, auto-lock, and startup", async () => {
    const origin = "https://badge-sync.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    // Sync server pending count to 3
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 3 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "3" });

    // Queuing a dApp approval popup adds waitingDappRequests.size (3 + 1 = 4)
    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "badge-test" } },
      { id: "turq-test-ext", tab: { id: 21, url: `${origin}/sign` } },
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "4" });

    // Closing the popup drops badge back to server count (3)
    h.closeWindow(h.createdWindows[0]!.id);
    await signPromise;
    await flushMicrotasks();
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "3" });

    // Manual lock clears server pending count and badge
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_CLEAR" }, TRUSTED_EXTENSION_SENDER);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // Auto-lock alarm clears server pending count and badge
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 2 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "2" });
    h.triggerAlarm("turq-auto-lock");
    await flushMicrotasks(12);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // Browser startup clears server pending count and badge
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 5 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "5" });
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });
});
