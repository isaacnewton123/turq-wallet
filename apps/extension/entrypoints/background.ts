import { readMirroredPublicIdentity } from "@/lib/crypto/vault-db";
import { AUTO_LOCK_STORAGE_KEY, CONNECTED_SITES_KEY } from "@/lib/extension-bridge";
import { getTurqApiBaseUrl, loadStoredEndpoints } from "@/lib/runtime-config";
import {
  isAllowedDappOrigin,
  sealSessionPassphrase,
  type SealedSessionEnvelope,
  unsealSessionPassphrase,
} from "@/lib/session-seal";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";
import type {
  ConnectedSiteRecord,
  DappApprovalParams,
  DappRpcMethod,
  PendingDappApproval,
} from "@/lib/types";

const SESSION_ENVELOPE_KEY = "turq_session_envelope_v1";
const PENDING_DAPP_STORAGE_KEY = "turq_pending_dapp_v1";
const AUTO_LOCK_ALARM = "turq-auto-lock";
const BADGE_POLL_ALARM = "turq-badge-poll";
const DAPP_REQ_TTL_MS = 5 * 60_000;
const MAX_PENDING_DAPP_REQUESTS_PER_ORIGIN = 1;
const MAX_PENDING_DAPP_REQUESTS = 5;
const SITE_NOT_CONNECTED_ERROR = {
  code: 4100,
  message: "Site is not connected to Turq Wallet yet.",
} as const;

interface WaitingDappResolver {
  record: PendingDappApproval;
  resolve: (resp: { ok: boolean; result?: unknown; error?: { code: number; message: string } }) => void;
  timer: ReturnType<typeof setTimeout>;
}

const waitingDappRequests = new Map<string, WaitingDappResolver>();
let lastServerPendingCount = 0;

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

async function saveSessionEnvelope(passphrase: string, autoLockMinutes: number): Promise<void> {
  const area = getSessionStorageArea();
  const safeMinutes = Math.max(0, Math.min(240, Math.trunc(autoLockMinutes)));
  await browser.storage.local.set({ [AUTO_LOCK_STORAGE_KEY]: safeMinutes });
  if (area) {
    const envelope = await sealSessionPassphrase(passphrase, safeMinutes);
    await area.set({ [SESSION_ENVELOPE_KEY]: envelope });
  }
  await browser.alarms.clear(AUTO_LOCK_ALARM);
  if (safeMinutes > 0) {
    browser.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: safeMinutes });
  }
}

async function readSessionPassphrase(): Promise<{
  unlocked: boolean;
  passphrase: string | null;
  autoLockMinutes: number;
}> {
  const autoLockMinutes = await getAutoLockMinutesSetting();
  const area = getSessionStorageArea();
  if (!area) {
    return { unlocked: false, passphrase: null, autoLockMinutes };
  }
  const res = await area.get(SESSION_ENVELOPE_KEY);
  const envelope = res[SESSION_ENVELOPE_KEY] as SealedSessionEnvelope | undefined;
  const unsealed = await unsealSessionPassphrase(envelope);
  if (!unsealed) {
    if (envelope) {
      await area.remove(SESSION_ENVELOPE_KEY);
    }
    return { unlocked: false, passphrase: null, autoLockMinutes };
  }
  return {
    unlocked: true,
    passphrase: unsealed.passphrase,
    autoLockMinutes: unsealed.autoLockMinutes,
  };
}

async function clearSessionEnvelope(broadcast = true): Promise<void> {
  const area = getSessionStorageArea();
  if (area) {
    await area.remove(SESSION_ENVELOPE_KEY);
  }
  await browser.alarms.clear(AUTO_LOCK_ALARM);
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

async function saveConnectedSite(origin: string, cAddress: string, appName?: string): Promise<void> {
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
  try {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (isAllowedDappOrigin(tab.url) === origin) {
        void browser.tabs
          .sendMessage(tab.id, { type: "TURQ_DAPP_EVENT", event, data })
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

async function pollServerPendingApprovals() {
  try {
    await loadStoredEndpoints();
    const identity = await readMirroredPublicIdentity();
    if (!identity?.c_address) {
      lastServerPendingCount = 0;
      await updateBadge();
      return;
    }
    const base = getTurqApiBaseUrl();
    const resp = await fetch(
      `${base}/api/v1/approvals/${encodeURIComponent(identity.c_address)}?status=PENDING_APPROVAL`,
      { cache: "no-store" },
    );
    if (!resp.ok) return;
    const data = (await resp.json()) as { approvals?: unknown[] };
    lastServerPendingCount = Array.isArray(data?.approvals) ? data.approvals.length : 0;
    await updateBadge();
  } catch {
    // Silent offline poll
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
  const origin = isAllowedDappOrigin(sender.tab?.url);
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

    case "turq:sign_auth_entry":
      if (!isConnected) {
        return {
          ok: false,
          error: {
            code: 4100,
            message: "Site is not connected to Turq Wallet. Connect first before requesting authorization.",
          },
        };
      }
      return queueDappApprovalPopup({
        origin,
        method,
        dappParams: params,
        tabId: sender.tab?.id,
      });

    case "turq:sign_message":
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
  void loadStoredEndpoints();
  void pollServerPendingApprovals();

  browser.alarms.create(BADGE_POLL_ALARM, { periodInMinutes: 1 });

  browser.runtime.onInstalled.addListener(() => {
    void restrictSessionStorage();
    void pollServerPendingApprovals();
  });

  browser.runtime.onStartup.addListener(() => {
    void clearSessionEnvelope(false);
    void pollServerPendingApprovals();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === AUTO_LOCK_ALARM) {
      void clearSessionEnvelope(true);
    } else if (alarm.name === BADGE_POLL_ALARM) {
      void pollServerPendingApprovals();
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
          const state = await readSessionPassphrase();
          return { ok: true, ...state };
        }
        case "TURQ_INTERNAL_SESSION_SET": {
          if (typeof msg.passphrase === "string" && msg.passphrase.length > 0) {
            const mins =
              typeof msg.autoLockMinutes === "number"
                ? msg.autoLockMinutes
                : await getAutoLockMinutesSetting();
            await saveSessionEnvelope(msg.passphrase, mins);
            notifyExtensionViews("TURQ_EVENT_SESSION_CHANGED");
          }
          return { ok: true };
        }
        case "TURQ_INTERNAL_SESSION_TOUCH": {
          const cur = await readSessionPassphrase();
          if (cur.unlocked && cur.passphrase) {
            await saveSessionEnvelope(cur.passphrase, cur.autoLockMinutes);
          }
          return { ok: true };
        }
        case "TURQ_INTERNAL_SESSION_CLEAR": {
          await clearSessionEnvelope(true);
          return { ok: true };
        }
        case "TURQ_INTERNAL_SET_AUTO_LOCK": {
          const mins =
            typeof msg.minutes === "number"
              ? Math.max(0, Math.min(240, Math.trunc(msg.minutes)))
              : 15;
          await browser.storage.local.set({ [AUTO_LOCK_STORAGE_KEY]: mins });
          const cur = await readSessionPassphrase();
          if (cur.unlocked && cur.passphrase) {
            await saveSessionEnvelope(cur.passphrase, mins);
          }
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
              | Record<string, PendingDappApproval>
              | undefined;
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
