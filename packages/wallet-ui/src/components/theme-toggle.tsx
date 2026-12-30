"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export type TurqTheme = "dark" | "light";
export type TurqThemePreference = "system" | "light" | "dark";

const THEME_STORAGE_KEY = "turq_theme";
const THEME_CHANGE_EVENT = "turq-theme-change";
const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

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

export function applyColorScheme(pref: TurqThemePreference): void {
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

function syncLocalStorage(pref: TurqThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    if (pref === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function subscribeTheme(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const onChange = () => callback();
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    const nextPref = parseThemePreference(event.newValue);
    applyColorScheme(nextPref);
    callback();
  };
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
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
    if (area === "local" && changes[THEME_STORAGE_KEY]) {
      const nextPref = parseThemePreference(changes[THEME_STORAGE_KEY].newValue);
      applyColorScheme(nextPref);
      syncLocalStorage(nextPref);
      callback();
    }
  };
  if (extStorage?.onChanged) {
    extStorage.onChanged.addListener(onExtStorage);
  }

  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
    mediaQuery?.removeEventListener("change", onMediaChange);
    if (extStorage?.onChanged) {
      extStorage.onChanged.removeListener(onExtStorage);
    }
  };
}

export function initThemeFromStorage(): void {
  if (typeof window === "undefined") return;
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  applyColorScheme(parseThemePreference(saved));
  const extStorage = getExtensionStorage();
  if (extStorage?.local) {
    void extStorage.local.get(THEME_STORAGE_KEY).then((res) => {
      const nextPref = parseThemePreference(res[THEME_STORAGE_KEY]);
      applyColorScheme(nextPref);
      syncLocalStorage(nextPref);
      window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
    });
  }
}

function getThemeSnapshotKey(): string {
  return `${readMetaPreference()}:${getSystemTheme()}`;
}

function getServerThemeSnapshotKey(): string {
  return "system:light";
}

export function useTurqTheme(): {
  theme: TurqTheme;
  preference: TurqThemePreference;
  systemTheme: TurqTheme;
  toggleTheme: () => void;
  setTheme: (next: TurqThemePreference) => void;
} {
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
    syncLocalStorage(next);
    const extStorage = getExtensionStorage();
    if (extStorage?.local) {
      if (next === "system") {
        void extStorage.local.remove?.(THEME_STORAGE_KEY);
      } else {
        void extStorage.local.set({ [THEME_STORAGE_KEY]: next });
      }
    }
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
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
