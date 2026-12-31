import type { SessionSeedMetadata } from "@/lib/session-seal";
import type {
  ConnectedSiteRecord,
  OnboardingDraft,
  PendingDappApproval,
} from "@/lib/extension-types";

export const CONNECTED_SITES_KEY = "turq_connected_sites_v1";
export const AUTO_LOCK_STORAGE_KEY = "turq_auto_lock_minutes_v1";
export const ONBOARDING_DRAFT_KEY = "turq_onboarding_draft_v1";
export const SESSION_TOUCH_MIN_INTERVAL_MS = 15_000;

let lastSessionTouchAt = 0;
let inFlightSessionTouch: Promise<void> | null = null;
let sessionTouchGeneration = 0;

export interface BackgroundSessionState {
  unlocked: boolean;
  passphrase: string | null;
  signingSeed: Uint8Array | null;
  publicKeyHex: string | null;
  autoLockMinutes: number;
}

function decodeSeedResponse(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    try {
      if (raw.byteLength !== 32) return null;
      const out = new Uint8Array(32);
      out.set(raw);
      return out;
    } finally {
      raw.fill(0);
    }
  }
  if (Array.isArray(raw)) {
    try {
      if (raw.length !== 32) return null;
      const out = new Uint8Array(32);
      for (let i = 0; i < 32; i++) {
        const v = raw[i];
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) {
          out.fill(0);
          return null;
        }
        out[i] = v;
      }
      return out;
    } finally {
      raw.fill(0);
    }
  }
  return null;
}

export async function getBackgroundSession(): Promise<BackgroundSessionState> {
  try {
    const res = (await browser.runtime.sendMessage({
      type: "TURQ_INTERNAL_SESSION_GET",
    })) as {
      ok?: boolean;
      unlocked?: boolean;
      passphrase?: string | null;
      signingSeed?: unknown;
      publicKeyHex?: string | null;
      autoLockMinutes?: number;
    };
    if (res?.ok) {
      const signingSeed = decodeSeedResponse(res.signingSeed);
      return {
        unlocked: Boolean(res.unlocked && (res.passphrase || signingSeed)),
        passphrase: res.passphrase ?? null,
        signingSeed,
        publicKeyHex: typeof res.publicKeyHex === "string" ? res.publicKeyHex : null,
        autoLockMinutes: typeof res.autoLockMinutes === "number" ? res.autoLockMinutes : 15,
      };
    }
  } catch {
    // Background may be reloading
  }
  return {
    unlocked: false,
    passphrase: null,
    signingSeed: null,
    publicKeyHex: null,
    autoLockMinutes: 15,
  };
}

export async function setBackgroundUnlockedSession(
  passphrase: string,
  autoLockMinutes: number,
  seedMeta?: SessionSeedMetadata,
): Promise<void> {
  const seedBytes = seedMeta ? Array.from(seedMeta.signingSeed) : undefined;
  try {
    const res = (await browser.runtime.sendMessage({
      type: "TURQ_INTERNAL_SESSION_SET",
      passphrase,
      autoLockMinutes,
      ...(seedMeta && seedBytes
        ? { signingSeed: seedBytes, publicKeyHex: seedMeta.publicKeyHex }
        : {}),
    })) as { ok?: boolean } | undefined;
    if (res?.ok !== false) {
      lastSessionTouchAt = Date.now();
    }
  } finally {
    seedBytes?.fill(0);
  }
}

export async function touchBackgroundSession(): Promise<void> {
  const now = Date.now();
  if (
    lastSessionTouchAt > 0 &&
    now >= lastSessionTouchAt &&
    now - lastSessionTouchAt < SESSION_TOUCH_MIN_INTERVAL_MS
  ) {
    return;
  }
  if (inFlightSessionTouch) {
    return inFlightSessionTouch;
  }
  const generation = sessionTouchGeneration;
  const promise = (async () => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: "TURQ_INTERNAL_SESSION_TOUCH",
      })) as { ok?: boolean } | undefined;
      if (res?.ok !== false && generation === sessionTouchGeneration) {
        lastSessionTouchAt = Date.now();
      }
    } catch {
      // Ignore transient message failures so the next call retries the touch
    } finally {
      if (generation === sessionTouchGeneration) {
        inFlightSessionTouch = null;
      }
    }
  })();
  inFlightSessionTouch = promise;
  return promise;
}

export async function clearBackgroundSession(): Promise<void> {
  sessionTouchGeneration += 1;
  lastSessionTouchAt = 0;
  inFlightSessionTouch = null;
  try {
    await browser.runtime.sendMessage({ type: "TURQ_INTERNAL_SESSION_CLEAR" });
  } catch {
    // Ignore transient message failures
  }
}

export async function setBackgroundAutoLockMinutes(minutes: number): Promise<void> {
  try {
    const res = (await browser.runtime.sendMessage({
      type: "TURQ_INTERNAL_SET_AUTO_LOCK",
      minutes,
    })) as { ok?: boolean } | undefined;
    if (res?.ok !== false) {
      lastSessionTouchAt = Date.now();
    }
  } catch {
    // Ignore transient message failures
  }
}

export async function syncBackgroundBadgeCount(pendingApprovalsCount?: number): Promise<void> {
  try {
    await browser.runtime.sendMessage({
      type: "TURQ_INTERNAL_SYNC_BADGE",
      pendingApprovalsCount,
    });
  } catch {
    // Ignore transient message failures
  }
}

export async function getConnectedSites(): Promise<ConnectedSiteRecord[]> {
  try {
    const res = await browser.storage.local.get(CONNECTED_SITES_KEY);
    const list = res[CONNECTED_SITES_KEY];
    return Array.isArray(list) ? (list as ConnectedSiteRecord[]) : [];
  } catch {
    return [];
  }
}

export async function disconnectSite(origin: string): Promise<ConnectedSiteRecord[]> {
  const res = (await browser.runtime.sendMessage({
    type: "TURQ_INTERNAL_DISCONNECT_SITE",
    origin,
  })) as { ok?: boolean; sites?: ConnectedSiteRecord[] };
  return res?.sites ?? [];
}

export async function disconnectAllSites(): Promise<void> {
  await browser.runtime.sendMessage({ type: "TURQ_INTERNAL_DISCONNECT_ALL" });
}

export async function getPendingDappRequest(reqId: string): Promise<PendingDappApproval | null> {
  const res = (await browser.runtime.sendMessage({
    type: "TURQ_INTERNAL_GET_DAPP_REQ",
    reqId,
  })) as { ok?: boolean; request?: PendingDappApproval | null };
  return res?.request ?? null;
}

export async function resolvePendingDappRequest(params: {
  reqId: string;
  approved: boolean;
  result?: unknown;
  error?: { code: number; message: string };
}): Promise<void> {
  await browser.runtime.sendMessage({
    type: "TURQ_INTERNAL_RESOLVE_DAPP_REQ",
    ...params,
  });
}

export async function readOnboardingDraft(): Promise<OnboardingDraft | null> {
  try {
    const storageArea = browser.storage?.session ?? browser.storage?.local;
    if (!storageArea) return null;
    const res = await storageArea.get(ONBOARDING_DRAFT_KEY);
    const draft = res[ONBOARDING_DRAFT_KEY] as OnboardingDraft | undefined;
    if (!draft || typeof draft !== "object") return null;
    return draft;
  } catch {
    return null;
  }
}

export async function saveOnboardingDraft(draft: OnboardingDraft): Promise<void> {
  try {
    const storageArea = browser.storage?.session ?? browser.storage?.local;
    if (!storageArea) return;
    await storageArea.set({ [ONBOARDING_DRAFT_KEY]: draft });
  } catch {
    // Ignore restricted context failures
  }
}

export async function clearOnboardingDraft(): Promise<void> {
  try {
    const storageArea = browser.storage?.session ?? browser.storage?.local;
    if (!storageArea) return;
    await storageArea.remove(ONBOARDING_DRAFT_KEY);
  } catch {
    // Ignore restricted context failures
  }
}

export function canOpenSidePanel(): boolean {
  if (import.meta.env.BROWSER === "opera") return false;
  const b = browser as unknown as {
    sidePanel?: { open?: unknown };
    sidebarAction?: { open?: unknown };
  };
  return Boolean(b.sidePanel?.open || b.sidebarAction?.open);
}

export async function openExtensionSidePanel(): Promise<boolean> {
  const b = browser as unknown as {
    sidePanel?: { open?: (opts: { windowId?: number }) => Promise<void> };
    sidebarAction?: { open?: () => Promise<void> };
    windows?: { getCurrent?: () => Promise<{ id?: number }> };
  };
  try {
    if (b.sidePanel?.open && b.windows?.getCurrent) {
      const win = await b.windows.getCurrent();
      await b.sidePanel.open({ windowId: win?.id });
      return true;
    }
    if (b.sidebarAction?.open) {
      await b.sidebarAction.open();
      return true;
    }
  } catch {
    // Side panel opening may require user gesture or unsupported browser
  }
  return false;
}

export async function openWalletInFullTab(routePath = "/"): Promise<void> {
  const normalized = routePath.startsWith("/") ? routePath : `/${routePath}`;
  const url = `${browser.runtime.getURL("/wallet.html")}#${normalized}`;
  await browser.tabs.create({ url });
}

export function subscribeSessionEvents(handlers: {
  onLocked: () => void;
  onChanged: () => void;
}): () => void {
  const onMessage = (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const msg = message as { type?: string };
    if (msg.type === "TURQ_EVENT_SESSION_LOCKED") {
      handlers.onLocked();
    } else if (msg.type === "TURQ_EVENT_SESSION_CHANGED") {
      handlers.onChanged();
    }
  };
  browser.runtime.onMessage.addListener(onMessage);
  return () => {
    browser.runtime.onMessage.removeListener(onMessage);
  };
}
