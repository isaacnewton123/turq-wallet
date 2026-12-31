import { readMirroredPublicIdentity } from "@/lib/crypto/identity-mirror";
import {
  AUTO_LOCK_STORAGE_KEY,
  CONNECTED_SITES_KEY,
  SESSION_TOUCH_MIN_INTERVAL_MS,
} from "@/lib/extension-bridge";
import { isAllowedDappOrigin, resolveValidatedDappSenderOrigin } from "@/lib/dapp-origin";
import {
  createIndexedDbSessionKeyStore,
  ML_DSA_65_SEED_LEN,
  SEALED_SESSION_ENVELOPE_VERSION,
  sealSessionPassphrase,
  type SealedSessionEnvelope,
  type SessionKeyStore,
  type SessionSeedMetadata,
  unsealSessionPassphrase,
} from "@/lib/session-seal";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core/stroops-format";
import type {
  ConnectedSiteRecord,
  DappApprovalParams,
  DappRpcMethod,
  PendingDappApproval,
} from "@/lib/extension-types";

const SESSION_ENVELOPE_KEY = "turq_session_envelope_v1";
const PENDING_DAPP_STORAGE_KEY = "turq_pending_dapp_v1";
const AUTO_LOCK_ALARM = "turq-auto-lock";
const LEGACY_BADGE_POLL_ALARM = "turq-badge-poll";
const DAPP_REQ_TTL_MS = 5 * 60_000;
const MAX_PENDING_DAPP_REQUESTS_PER_ORIGIN = 1;
const MAX_PENDING_DAPP_REQUESTS = 5;
const SITE_NOT_CONNECTED_ERROR = {
  code: 4100,
  message: "Site is not connected to Turq Wallet yet.",
} as const;

interface WaitingDappResolver {
  record: PendingDappApproval;
  resolve: (resp: {
    ok: boolean;
    result?: unknown;
    error?: { code: number; message: string };
  }) => void;
  timer: ReturnType<typeof setTimeout>;
}

const waitingDappRequests = new Map<string, WaitingDappResolver>();
let lastServerPendingCount = 0;
let sessionMutationQueue: Promise<void> = Promise.resolve();
let sessionKeyStore: SessionKeyStore = createIndexedDbSessionKeyStore();

export function setSessionKeyStore(store: SessionKeyStore): void {
  sessionKeyStore = store;
}

async function clearSessionKey(): Promise<void> {
  try {
    await sessionKeyStore.clear();
  } catch {
    // Best-effort cleanup when IndexedDB is unavailable
  }
}

function enqueueSessionMutation<T>(task: () => Promise<T>): Promise<T> {
  const next = sessionMutationQueue.then(task, task);
  sessionMutationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function getActionApi() {
  const b = browser as unknown as {
    action?: {
      setBadgeText?: (details: { text: string }) => Promise<void> | void;
      setBadgeBackgroundColor?: (details: { color: string }) => Promise<void> | void;
    };
    browserAction?: {
      setBadgeText?: (details: { text: string }) => Promise<void> | void;
      setBadgeBackgroundColor?: (details: { color: string }) => Promise<void> | void;
    };
  };
  return b.action ?? b.browserAction ?? null;
}

function getSessionStorageArea() {
  return browser.storage?.session ?? null;
}

async function restrictSessionStorage() {
  const area = getSessionStorageArea() as {
    setAccessLevel?: (opts: { accessLevel: string }) => Promise<void>;
  } | null;
  if (area?.setAccessLevel) {
    try {
      await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch {
      // Unsupported on MV2 where storage.session is absent or already restricted
    }
  }
}

async function getAutoLockMinutesSetting(): Promise<number> {
  try {
    const res = await browser.storage.local.get(AUTO_LOCK_STORAGE_KEY);
    const val = Number(res[AUTO_LOCK_STORAGE_KEY]);
    if (Number.isFinite(val) && val >= 0 && val <= 240) {
      return Math.trunc(val);
    }
  } catch {
    // Use default
  }
  return 15;
}

function parseSeedInput(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    try {
      if (raw.byteLength !== ML_DSA_65_SEED_LEN) return null;
      const copy = new Uint8Array(ML_DSA_65_SEED_LEN);
      copy.set(raw);
      return copy;
    } finally {
      raw.fill(0);
    }
  }
  if (Array.isArray(raw)) {
    try {
      if (raw.length !== ML_DSA_65_SEED_LEN) return null;
      const copy = new Uint8Array(ML_DSA_65_SEED_LEN);
      for (let i = 0; i < ML_DSA_65_SEED_LEN; i++) {
        const v = raw[i];
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) {
          copy.fill(0);
          return null;
        }
        copy[i] = v;
      }
      return copy;
    } finally {
      raw.fill(0);
    }
  }
  return null;
}

function shouldSkipSessionTouchReseal(envelope: SealedSessionEnvelope, now: number): boolean {
  if (
    typeof envelope !== "object" ||
    envelope === null ||
    envelope.version !== SEALED_SESSION_ENVELOPE_VERSION ||
    "keyB64" in envelope ||
    typeof envelope.ciphertextB64 !== "string"
  ) {
    return false;
  }
  const { autoLockMinutes, expiresAt } = envelope;
  if (autoLockMinutes === 0 && expiresAt === 0) {
    return true;
  }
  if (
    !Number.isFinite(autoLockMinutes) ||
    !Number.isInteger(autoLockMinutes) ||
    autoLockMinutes <= 0 ||
    autoLockMinutes > 240 ||
    !Number.isFinite(expiresAt)
  ) {
    return false;
  }
  if (expiresAt <= now) {
    return false;
  }
  const targetExpiresAt = now + autoLockMinutes * 60_000;
  return (
    expiresAt <= targetExpiresAt && targetExpiresAt - expiresAt < SESSION_TOUCH_MIN_INTERVAL_MS
  );
}

async function saveSessionEnvelope(
  passphrase: string,
  autoLockMinutes: number,
  seedMeta?: SessionSeedMetadata,
  options?: { persistAutoLockSetting?: boolean },
): Promise<void> {
  const area = getSessionStorageArea();
  const safeMinutes = Math.max(0, Math.min(240, Math.trunc(autoLockMinutes)));
  if (options?.persistAutoLockSetting !== false) {
    await browser.storage.local.set({ [AUTO_LOCK_STORAGE_KEY]: safeMinutes });
  }
  if (area) {
    const envelope = await sealSessionPassphrase(
      passphrase,
      safeMinutes,
      Date.now(),
      seedMeta,
      sessionKeyStore,
    );
    try {
      await area.set({ [SESSION_ENVELOPE_KEY]: envelope });
    } catch (err) {
      await clearSessionKey();
      throw err;
    }
  }
  await browser.alarms.clear(AUTO_LOCK_ALARM);
  if (safeMinutes > 0) {
    browser.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: safeMinutes });
  }
}

async function readSessionEnvelope(): Promise<{
  unlocked: boolean;
  passphrase: string | null;
  signingSeed: Uint8Array | null;
  publicKeyHex: string | null;
  autoLockMinutes: number;
}> {
  const area = getSessionStorageArea();
  if (!area) {
    const autoLockMinutes = await getAutoLockMinutesSetting();
    return {
      unlocked: false,
      passphrase: null,
      signingSeed: null,
      publicKeyHex: null,
      autoLockMinutes,
    };
  }
  const [autoLockMinutes, res] = await Promise.all([
    getAutoLockMinutesSetting(),
    area.get(SESSION_ENVELOPE_KEY),
  ]);
  const envelope = res[SESSION_ENVELOPE_KEY] as SealedSessionEnvelope | undefined;
  if (envelope == null) {
    return {
      unlocked: false,
      passphrase: null,
      signingSeed: null,
      publicKeyHex: null,
      autoLockMinutes,
    };
  }
  const unsealed = await unsealSessionPassphrase(envelope, Date.now(), sessionKeyStore);
  if (!unsealed) {
    await area.remove(SESSION_ENVELOPE_KEY);
    await clearSessionKey();
    return {
      unlocked: false,
      passphrase: null,
      signingSeed: null,
      publicKeyHex: null,
      autoLockMinutes,
    };
  }
  return {
    unlocked: true,
    passphrase: unsealed.passphrase,
    signingSeed: unsealed.signingSeed,
    publicKeyHex: unsealed.publicKeyHex,
    autoLockMinutes: unsealed.autoLockMinutes,
  };
}

async function clearSessionEnvelope(broadcast = true): Promise<void> {
  const area = getSessionStorageArea();
  if (area) {
    await area.remove(SESSION_ENVELOPE_KEY);
  }
  await clearSessionKey();
  await browser.alarms.clear(AUTO_LOCK_ALARM);
  lastServerPendingCount = 0;
  await updateBadge();
  if (broadcast) {
    notifyExtensionViews("TURQ_EVENT_SESSION_LOCKED");
  }
}

function notifyExtensionViews(type: "TURQ_EVENT_SESSION_LOCKED" | "TURQ_EVENT_SESSION_CHANGED") {
  void browser.runtime.sendMessage({ type }).catch(() => {
    // No open views listening
  });
}

async function readConnectedSites(): Promise<ConnectedSiteRecord[]> {
  const res = await browser.storage.local.get(CONNECTED_SITES_KEY);
  const raw = res[CONNECTED_SITES_KEY];
  return Array.isArray(raw) ? (raw as ConnectedSiteRecord[]) : [];
}

async function saveConnectedSite(
  origin: string,
  cAddress: string,
  appName?: string,
): Promise<void> {
  const sites = await readConnectedSites();
  const next: ConnectedSiteRecord[] = [
    {
      origin,
      appName: appName?.trim() || undefined,
      cAddress,
      connectedAt: new Date().toISOString(),
    },
    ...sites.filter((s) => s.origin !== origin),
  ];
  await browser.storage.local.set({ [CONNECTED_SITES_KEY]: next });
}

async function removeConnectedSite(origin: string): Promise<ConnectedSiteRecord[]> {
  const sites = await readConnectedSites();
  const next = sites.filter((s) => s.origin !== origin);
  await browser.storage.local.set({ [CONNECTED_SITES_KEY]: next });
  cancelPendingSigningRequests(origin);
  await broadcastDappEventToOrigin(origin, "disconnect", { origin });
  return next;
}

async function removeAllConnectedSites(): Promise<void> {
  const sites = await readConnectedSites();
  await browser.storage.local.set({ [CONNECTED_SITES_KEY]: [] });
  cancelPendingSigningRequests();
  for (const s of sites) {
    await broadcastDappEventToOrigin(s.origin, "disconnect", { origin: s.origin });
  }
}

async function broadcastDappEventToOrigin(origin: string, event: string, data: unknown) {
  const validatedOrigin = isAllowedDappOrigin(origin);
  if (!validatedOrigin) return;
  try {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (isAllowedDappOrigin(tab.url) === validatedOrigin) {
        void browser.tabs
          .sendMessage(tab.id, { type: "TURQ_DAPP_EVENT", event, data }, { frameId: 0 })
          .catch(() => {});
      }
    }
  } catch {
    // Ignore tabs without listeners
  }
}

async function updateBadge(serverCountOverride?: number) {
  if (typeof serverCountOverride === "number") {
    lastServerPendingCount = Math.max(0, serverCountOverride);
  }
  const total = lastServerPendingCount + waitingDappRequests.size;
  const action = getActionApi();
  if (!action?.setBadgeText) return;
  try {
    await action.setBadgeText({ text: total > 0 ? String(Math.min(total, 99)) : "" });
    if (total > 0 && action.setBadgeBackgroundColor) {
      await action.setBadgeBackgroundColor({ color: "#0284C7" });
    }
  } catch {
    // Ignore unsupported badge API errors
  }
}

async function persistPendingDappSnapshot() {
  const area = getSessionStorageArea();
  if (!area) return;
  const map: Record<string, PendingDappApproval> = {};
  for (const [id, entry] of waitingDappRequests) {
    map[id] = entry.record;
  }
  await area.set({ [PENDING_DAPP_STORAGE_KEY]: map });
}

function finalizeDappRequest(
  reqId: string,
  payload: { ok: boolean; result?: unknown; error?: { code: number; message: string } },
  closeWindow = true,
) {
  const entry = waitingDappRequests.get(reqId);
  if (!entry) return;
  waitingDappRequests.delete(reqId);
  clearTimeout(entry.timer);
  void persistPendingDappSnapshot();
  void updateBadge();
  if (closeWindow && entry.record.windowId) {
    void browser.windows.remove(entry.record.windowId).catch(() => {});
  }
  entry.resolve(payload);
}

function cancelPendingSigningRequests(origin?: string) {
  for (const [reqId, entry] of [...waitingDappRequests.entries()]) {
    if (entry.record.method === "turq:connect") continue;
    if (origin !== undefined && entry.record.origin !== origin) continue;
    finalizeDappRequest(reqId, {
      ok: false,
      error: { ...SITE_NOT_CONNECTED_ERROR },
    });
  }
}

async function queueDappApprovalPopup(params: {
  origin: string;
  method: PendingDappApproval["method"];
  dappParams: DappApprovalParams;
  tabId?: number;
}): Promise<{ ok: boolean; result?: unknown; error?: { code: number; message: string } }> {
  let pendingForOrigin = 0;
  for (const entry of waitingDappRequests.values()) {
    if (entry.record.origin === params.origin) {
      pendingForOrigin += 1;
    }
  }
  if (pendingForOrigin >= MAX_PENDING_DAPP_REQUESTS_PER_ORIGIN) {
    return {
      ok: false,
      error: {
        code: -32002,
        message: "A Turq Wallet approval request is already pending for this site.",
      },
    };
  }
  if (waitingDappRequests.size >= MAX_PENDING_DAPP_REQUESTS) {
    return {
      ok: false,
      error: {
        code: -32002,
        message: "Too many Turq Wallet approval requests are already pending.",
      },
    };
  }

  const reqId = `req_${crypto.randomUUID()}`;
  const record: PendingDappApproval = {
    reqId,
    origin: params.origin,
    method: params.method,
    params: params.dappParams,
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + DAPP_REQ_TTL_MS,
    tabId: params.tabId,
  };

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      finalizeDappRequest(reqId, {
        ok: false,
        error: { code: 4001, message: "Approval request expired in Turq Wallet." },
      });
    }, DAPP_REQ_TTL_MS);

    waitingDappRequests.set(reqId, { record, resolve, timer });
    void persistPendingDappSnapshot();
    void updateBadge();

    const url = browser.runtime.getURL(`/confirm.html?reqId=${encodeURIComponent(reqId)}`);
    void browser.windows
      .create({
        url,
        type: "popup",
        width: 420,
        height: 660,
        focused: true,
      })
      .then((win) => {
        const current = waitingDappRequests.get(reqId);
        if (current && win?.id) {
          current.record.windowId = win.id;
          void persistPendingDappSnapshot();
        } else if (!current && win?.id) {
          void browser.windows.remove(win.id).catch(() => {});
        }
      })
      .catch(() => {
        finalizeDappRequest(
          reqId,
          {
            ok: false,
            error: { code: -32603, message: "Could not open Turq Wallet approval window." },
          },
          false,
        );
      });
  });
}

async function handleDappRpc(
  message: { method?: string; params?: DappApprovalParams },
  sender: Browser.runtime.MessageSender,
) {
  const origin = resolveValidatedDappSenderOrigin(sender);
  if (!origin) {
    return {
      ok: false,
      error: { code: 4100, message: "Turq Wallet only connects to http:// or https:// sites." },
    };
  }

  const method = message.method as DappRpcMethod | undefined;
  const params = message.params ?? {};
  const identity = await readMirroredPublicIdentity();
  const sites = await readConnectedSites();
  const isConnected = Boolean(identity && sites.some((s) => s.origin === origin));

  switch (method) {
    case "turq:is_connected":
      return { ok: true, result: { connected: isConnected } };

    case "turq:get_network":
      return {
        ok: true,
        result: {
          network: "stellar:testnet",
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        },
      };

    case "turq:get_account":
      if (!isConnected || !identity) {
        return { ok: true, result: null };
      }
      return {
        ok: true,
        result: {
          cAddress: identity.c_address,
          publicKeyHex: identity.public_key_hex,
          network: "stellar:testnet",
        },
      };

    case "turq:disconnect":
      await removeConnectedSite(origin);
      return { ok: true, result: { disconnected: true } };

    case "turq:connect":
      if (isConnected && identity) {
        return {
          ok: true,
          result: {
            cAddress: identity.c_address,
            publicKeyHex: identity.public_key_hex,
            network: "stellar:testnet",
          },
        };
      }
      if (params.onlyIfTrusted) {
        return {
          ok: false,
          error: { ...SITE_NOT_CONNECTED_ERROR },
        };
      }
      return queueDappApprovalPopup({
        origin,
        method: "turq:connect",
        dappParams: params,
        tabId: sender.tab?.id,
      });

    case "turq:sign_message":
    case "turq:sign_auth_entry":
    case "turq:sign_transaction":
      if (!isConnected || !identity) {
        return {
          ok: false,
          error: { ...SITE_NOT_CONNECTED_ERROR },
        };
      }
      return queueDappApprovalPopup({
        origin,
        method,
        dappParams: params,
        tabId: sender.tab?.id,
      });

    default:
      return {
        ok: false,
        error: { code: -32601, message: `Unsupported Turq method: ${String(method)}` },
      };
  }
}

function isTrustedExtensionSender(sender: Browser.runtime.MessageSender): boolean {
  if (sender.id !== browser.runtime.id) return false;
  const extOriginPrefix = browser.runtime.getURL("/");
  if (typeof sender.url === "string") {
    return sender.url.startsWith(extOriginPrefix);
  }
  return !sender.tab;
}

export default defineBackground(() => {
  void restrictSessionStorage();

  browser.runtime.onInstalled.addListener(() => {
    void restrictSessionStorage();
    void browser.alarms.clear(LEGACY_BADGE_POLL_ALARM);
    void enqueueSessionMutation(() => clearSessionEnvelope(false));
  });

  browser.runtime.onStartup.addListener(() => {
    void browser.alarms.clear(LEGACY_BADGE_POLL_ALARM);
    void enqueueSessionMutation(() => clearSessionEnvelope(false));
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === AUTO_LOCK_ALARM) {
      void enqueueSessionMutation(() => clearSessionEnvelope(true));
    }
  });

  browser.windows.onRemoved.addListener((windowId) => {
    for (const [reqId, entry] of waitingDappRequests) {
      if (entry.record.windowId === windowId) {
        finalizeDappRequest(
          reqId,
          {
            ok: false,
            error: { code: 4001, message: "Request declined in Turq Wallet." },
          },
          false,
        );
      }
    }
  });

  browser.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage !== "object") {
      return false;
    }
    const msg = rawMessage as {
      type?: string;
      method?: string;
      params?: DappApprovalParams;
      passphrase?: string;
      signingSeed?: unknown;
      publicKeyHex?: string;
      autoLockMinutes?: number;
      minutes?: number;
      pendingApprovalsCount?: number;
      origin?: string;
      reqId?: string;
      approved?: boolean;
      result?: unknown;
      error?: { code: number; message: string };
    };

    if (msg.type === "TURQ_DAPP_RPC") {
      void handleDappRpc(msg, sender).then(sendResponse);
      return true;
    }

    if (!msg.type?.startsWith("TURQ_INTERNAL_")) {
      return false;
    }

    if (!isTrustedExtensionSender(sender)) {
      sendResponse({ ok: false, error: "Unauthorized sender." });
      return false;
    }

    void (async () => {
      switch (msg.type) {
        case "TURQ_INTERNAL_SESSION_GET": {
          const state = await enqueueSessionMutation(() => readSessionEnvelope());
          const signingSeed = state.signingSeed ? Array.from(state.signingSeed) : null;
          state.signingSeed?.fill(0);
          return {
            ok: true,
            unlocked: state.unlocked,
            passphrase: state.passphrase,
            signingSeed,
            publicKeyHex: state.publicKeyHex,
            autoLockMinutes: state.autoLockMinutes,
          };
        }
        case "TURQ_INTERNAL_SESSION_SET": {
          const signingSeed = parseSeedInput(msg.signingSeed);
          try {
            await enqueueSessionMutation(async () => {
              if (typeof msg.passphrase === "string" && msg.passphrase.length > 0) {
                const mins =
                  typeof msg.autoLockMinutes === "number"
                    ? msg.autoLockMinutes
                    : await getAutoLockMinutesSetting();
                const seedMeta =
                  signingSeed && typeof msg.publicKeyHex === "string" && msg.publicKeyHex.length > 0
                    ? { signingSeed, publicKeyHex: msg.publicKeyHex }
                    : undefined;
                await saveSessionEnvelope(msg.passphrase, mins, seedMeta);
                notifyExtensionViews("TURQ_EVENT_SESSION_CHANGED");
              }
            });
          } finally {
            signingSeed?.fill(0);
          }
          return { ok: true };
        }
        case "TURQ_INTERNAL_SESSION_TOUCH": {
          await enqueueSessionMutation(async () => {
            const area = getSessionStorageArea();
            if (!area) return;
            const res = await area.get(SESSION_ENVELOPE_KEY);
            const envelope = res[SESSION_ENVELOPE_KEY] as SealedSessionEnvelope | undefined;
            if (!envelope) return;
            const now = Date.now();
            if (shouldSkipSessionTouchReseal(envelope, now)) {
              return;
            }
            const unsealed = await unsealSessionPassphrase(envelope, now, sessionKeyStore);
            if (!unsealed) {
              await area.remove(SESSION_ENVELOPE_KEY);
              await clearSessionKey();
              return;
            }
            try {
              const seedMeta =
                unsealed.signingSeed && unsealed.publicKeyHex
                  ? { signingSeed: unsealed.signingSeed, publicKeyHex: unsealed.publicKeyHex }
                  : undefined;
              await saveSessionEnvelope(unsealed.passphrase, unsealed.autoLockMinutes, seedMeta, {
                persistAutoLockSetting: false,
              });
            } finally {
              unsealed.signingSeed?.fill(0);
            }
          });
          return { ok: true };
        }
        case "TURQ_INTERNAL_SESSION_CLEAR": {
          await enqueueSessionMutation(() => clearSessionEnvelope(true));
          return { ok: true };
        }
        case "TURQ_INTERNAL_SET_AUTO_LOCK": {
          const mins =
            typeof msg.minutes === "number"
              ? Math.max(0, Math.min(240, Math.trunc(msg.minutes)))
              : 15;
          await enqueueSessionMutation(async () => {
            await browser.storage.local.set({ [AUTO_LOCK_STORAGE_KEY]: mins });
            const cur = await readSessionEnvelope();
            try {
              if (cur.unlocked && cur.passphrase) {
                const seedMeta =
                  cur.signingSeed && cur.publicKeyHex
                    ? { signingSeed: cur.signingSeed, publicKeyHex: cur.publicKeyHex }
                    : undefined;
                await saveSessionEnvelope(cur.passphrase, mins, seedMeta, {
                  persistAutoLockSetting: false,
                });
              }
            } finally {
              cur.signingSeed?.fill(0);
            }
          });
          return { ok: true, autoLockMinutes: mins };
        }
        case "TURQ_INTERNAL_SYNC_BADGE": {
          await updateBadge(msg.pendingApprovalsCount);
          return { ok: true };
        }
        case "TURQ_INTERNAL_DISCONNECT_SITE": {
          const sites = await removeConnectedSite(String(msg.origin ?? ""));
          return { ok: true, sites };
        }
        case "TURQ_INTERNAL_DISCONNECT_ALL": {
          await removeAllConnectedSites();
          return { ok: true, sites: [] };
        }
        case "TURQ_INTERNAL_GET_DAPP_REQ": {
          const reqId = String(msg.reqId ?? "");
          const live = waitingDappRequests.get(reqId)?.record;
          if (live) {
            return { ok: true, request: live };
          }
          const area = getSessionStorageArea();
          if (area) {
            const stored = await area.get(PENDING_DAPP_STORAGE_KEY);
            const map = stored[PENDING_DAPP_STORAGE_KEY] as
              Record<string, PendingDappApproval> | undefined;
            const found = map?.[reqId];
            if (found && Date.now() < found.expiresAt) {
              return { ok: true, request: found };
            }
          }
          return { ok: true, request: null };
        }
        case "TURQ_INTERNAL_RESOLVE_DAPP_REQ": {
          const reqId = String(msg.reqId ?? "");
          const entry = waitingDappRequests.get(reqId);
          if (msg.approved && entry) {
            if (entry.record.method === "turq:connect") {
              const resultObj = msg.result as { cAddress?: string } | undefined;
              if (resultObj?.cAddress) {
                await saveConnectedSite(
                  entry.record.origin,
                  resultObj.cAddress,
                  entry.record.params.appName,
                );
                await broadcastDappEventToOrigin(entry.record.origin, "accountsChanged", {
                  cAddress: resultObj.cAddress,
                });
              }
            } else {
              const [identity, sites] = await Promise.all([
                readMirroredPublicIdentity(),
                readConnectedSites(),
              ]);
              const stillConnected = Boolean(
                identity && sites.some((s) => s.origin === entry.record.origin),
              );
              if (!stillConnected) {
                finalizeDappRequest(reqId, {
                  ok: false,
                  error: { ...SITE_NOT_CONNECTED_ERROR },
                });
                return { ok: false, error: SITE_NOT_CONNECTED_ERROR.message };
              }
            }
          }
          finalizeDappRequest(
            reqId,
            msg.approved
              ? { ok: true, result: msg.result }
              : {
                  ok: false,
                  error: msg.error ?? { code: 4001, message: "Request declined in Turq Wallet." },
                },
          );
          return { ok: true };
        }
        default:
          return { ok: false, error: `Unknown internal message: ${String(msg.type)}` };
      }
    })().then(sendResponse);

    return true;
  });
});
