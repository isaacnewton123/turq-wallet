"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export type TurqTheme = "dark" | "light";
export type TurqThemePreference = "system" | "light" | "dark";

export interface TurqThemeStoreOptions {
  storageKey?: string;
  changeEvent?: string;
}

const THEME_STORAGE_KEY = "turq_theme";
const THEME_CHANGE_EVENT = "turq-theme-change";
const LIGHT_MEDIA_QUERY = "(prefers-color-scheme: light)";
const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";
const LIGHT_THEME_COLOR = "#f5f7fa";
const DARK_THEME_COLOR = "#000000";

interface ResolvedThemeStoreOptions {
  storageKey: string;
  changeEvent: string;
}

function resolveThemeStoreOptions(options?: TurqThemeStoreOptions): ResolvedThemeStoreOptions {
  return {
    storageKey: options?.storageKey ?? THEME_STORAGE_KEY,
    changeEvent: options?.changeEvent ?? THEME_CHANGE_EVENT,
  };
}

interface BrowserStorageLike {
  local?: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove?: (key: string) => Promise<void>;
  };
  onChanged?: {
    addListener: (
      listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
    ) => void;
    removeListener: (
      listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
    ) => void;
  };
}

function getExtensionStorage(): BrowserStorageLike | undefined {
  const g = globalThis as { browser?: { storage?: BrowserStorageLike } };
  return g.browser?.storage;
}

function parseThemePreference(value: unknown): TurqThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function getSystemTheme(): TurqTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

function readMetaPreference(): TurqThemePreference {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return "system";
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = meta?.getAttribute("content")?.trim().toLowerCase();
  if (content === "dark") return "dark";
  if (content === "light") return "light";
  return "system";
}

function syncColorSchemeMeta(pref: TurqThemePreference): void {
  if (typeof document === "undefined") return;
  const content = pref === "system" ? "light dark" : pref;
  const metas =
    typeof document.querySelectorAll === "function"
      ? Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="color-scheme"]'))
      : [];
  const [first, ...rest] = metas;
  if (first) {
    first.setAttribute("content", content);
    for (const extra of rest) {
      extra.remove();
    }
    return;
  }
  const existing =
    typeof document.querySelector === "function"
      ? document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
      : null;
  if (existing) {
    existing.setAttribute("content", content);
    return;
  }
  if (document.head && typeof document.createElement === "function") {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "color-scheme");
    meta.setAttribute("content", content);
    document.head.appendChild(meta);
  }
}

function syncThemeColorMeta(pref: TurqThemePreference): void {
  if (typeof document === "undefined") return;
  const existing =
    typeof document.querySelectorAll === "function"
      ? Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
      : [];

  if (pref === "light" || pref === "dark") {
    const color = pref === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
    const [first, ...rest] = existing;
    if (first) {
      first.removeAttribute("media");
      first.setAttribute("content", color);
      // Keep secondary tags attached (React/Next.js may own them in <head>)
      // and disable them via `media="not all"` so only the pinned color matches.
      for (const extra of rest) {
        extra.setAttribute("media", "not all");
        extra.setAttribute("content", color);
      }
      return;
    }
    if (document.head && typeof document.createElement === "function") {
      const meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      meta.setAttribute("content", color);
      document.head.appendChild(meta);
    }
    return;
  }

  const pairs: ReadonlyArray<readonly [string, string]> = [
    [LIGHT_MEDIA_QUERY, LIGHT_THEME_COLOR],
    [DARK_MEDIA_QUERY, DARK_THEME_COLOR],
  ];
  for (let i = pairs.length; i < existing.length; i += 1) {
    existing[i]?.setAttribute("media", "not all");
  }
  pairs.forEach(([media, color], i) => {
    const tag = existing[i];
    if (tag) {
      tag.setAttribute("media", media);
      tag.setAttribute("content", color);
    } else if (document.head && typeof document.createElement === "function") {
      const meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      meta.setAttribute("media", media);
      meta.setAttribute("content", color);
      document.head.appendChild(meta);
    }
  });
}

export function applyColorScheme(pref: TurqThemePreference): void {
  syncColorSchemeMeta(pref);
  syncThemeColorMeta(pref);
}

function syncLocalStorage(pref: TurqThemePreference, storageKey: string): void {
  if (typeof window === "undefined") return;
  try {
    if (pref === "system") {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, pref);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

const themeSubscribers = new Map<string, (callback: () => void) => () => void>();

function getThemeSubscriber(
  storageKey: string,
  changeEvent: string,
): (callback: () => void) => () => void {
  const cacheKey = `${storageKey}\0${changeEvent}`;
  const cached = themeSubscribers.get(cacheKey);
  if (cached) return cached;

  const subscribe = (callback: () => void): (() => void) => {
    if (typeof window === "undefined") {
      return () => {};
    }
    const onChange = () => callback();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== storageKey) return;
      const nextPref = parseThemePreference(event.newValue);
      applyColorScheme(nextPref);
      callback();
    };
    window.addEventListener(changeEvent, onChange);
    window.addEventListener("storage", onStorage);

    const mediaQuery =
      typeof window.matchMedia === "function" ? window.matchMedia(DARK_MEDIA_QUERY) : null;
    const onMediaChange = () => {
      // Never clear a user-pinned override when OS schedule switches schemes.
      callback();
    };
    mediaQuery?.addEventListener("change", onMediaChange);

    const extStorage = getExtensionStorage();
    const onExtStorage = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes[storageKey]) {
        const nextPref = parseThemePreference(changes[storageKey].newValue);
        applyColorScheme(nextPref);
        syncLocalStorage(nextPref, storageKey);
        callback();
      }
    };
    if (extStorage?.onChanged) {
      extStorage.onChanged.addListener(onExtStorage);
    }

    return () => {
      window.removeEventListener(changeEvent, onChange);
      window.removeEventListener("storage", onStorage);
      mediaQuery?.removeEventListener("change", onMediaChange);
      if (extStorage?.onChanged) {
        extStorage.onChanged.removeListener(onExtStorage);
      }
    };
  };

  themeSubscribers.set(cacheKey, subscribe);
  return subscribe;
}

export function initThemeFromStorage(options?: TurqThemeStoreOptions): void {
  if (typeof window === "undefined") return;
  const { storageKey, changeEvent } = resolveThemeStoreOptions(options);
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(storageKey);
  } catch {
    // Ignore storage errors
  }
  applyColorScheme(parseThemePreference(saved));
  const extStorage = getExtensionStorage();
  if (extStorage?.local) {
    void extStorage.local.get(storageKey).then((res) => {
      const nextPref = parseThemePreference(res[storageKey]);
      applyColorScheme(nextPref);
      syncLocalStorage(nextPref, storageKey);
      window.dispatchEvent(new Event(changeEvent));
    });
  }
}

function getThemeSnapshotKey(): string {
  return `${readMetaPreference()}:${getSystemTheme()}`;
}

function getServerThemeSnapshotKey(): string {
  return "system:light";
}

export function useTurqTheme(options?: TurqThemeStoreOptions): {
  theme: TurqTheme;
  preference: TurqThemePreference;
  systemTheme: TurqTheme;
  toggleTheme: () => void;
  setTheme: (next: TurqThemePreference) => void;
} {
  const { storageKey, changeEvent } = resolveThemeStoreOptions(options);
  const subscribeTheme = getThemeSubscriber(storageKey, changeEvent);
  const snapshot = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshotKey,
    getServerThemeSnapshotKey,
  );
  const [rawPref, rawSystem] = snapshot.split(":") as [TurqThemePreference, TurqTheme];
  const preference = rawPref;
  const systemTheme = rawSystem;
  const theme: TurqTheme = preference === "system" ? systemTheme : preference;

  const setTheme = (next: TurqThemePreference) => {
    applyColorScheme(next);
    syncLocalStorage(next, storageKey);
    const extStorage = getExtensionStorage();
    if (extStorage?.local) {
      if (next === "system") {
        void extStorage.local.remove?.(storageKey);
      } else {
        void extStorage.local.set({ [storageKey]: next });
      }
    }
    window.dispatchEvent(new Event(changeEvent));
  };

  const toggleTheme = () => {
    const target: TurqTheme = theme === "dark" ? "light" : "dark";
    setTheme(target === systemTheme ? "system" : target);
  };

  return { theme, preference, systemTheme, toggleTheme, setTheme };
}

export function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, toggleTheme } = useTurqTheme();
  const isDark = theme === "dark";

  return (
    <button
      id="theme-toggle"
      type="button"
      onClick={toggleTheme}
      aria-label="Dark mode"
      aria-pressed={isDark}
      title={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors duration-150 ease-out hover:bg-container-high hover:text-ink sm:h-9 sm:w-9 ${className}`}
    >
      {isDark ? (
        <Sun className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Moon className="h-4 w-4" aria-hidden="true" />
      )}
    </button>
  );
}
