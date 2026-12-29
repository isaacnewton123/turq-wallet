"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export type TurqTheme = "dark" | "light";

const THEME_STORAGE_KEY = "turq_theme";
const THEME_CHANGE_EVENT = "turq-theme-change";

interface BrowserStorageLike {
  local?: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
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

function subscribeTheme(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const onChange = () => callback();
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  const extStorage = getExtensionStorage();
  const onExtStorage = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === "local" && changes[THEME_STORAGE_KEY]) {
      const next = changes[THEME_STORAGE_KEY].newValue === "light" ? "light" : "dark";
      applyThemeClass(next);
      callback();
    }
  };
  if (extStorage?.onChanged) {
    extStorage.onChanged.addListener(onExtStorage);
  }
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
    if (extStorage?.onChanged) {
      extStorage.onChanged.removeListener(onExtStorage);
    }
  };
}

export function applyThemeClass(next: TurqTheme) {
  if (typeof document === "undefined") return;
  if (next === "dark") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}

export function initThemeFromStorage() {
  if (typeof window === "undefined") return;
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  applyThemeClass(saved === "light" ? "light" : "dark");
  const extStorage = getExtensionStorage();
  if (extStorage?.local) {
    void extStorage.local.get(THEME_STORAGE_KEY).then((res) => {
      const val = res[THEME_STORAGE_KEY];
      if (val === "light" || val === "dark") {
        applyThemeClass(val);
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, val);
        } catch {
          // Ignore
        }
        window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
      }
    });
  }
}

function getThemeSnapshot(): TurqTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function getServerThemeSnapshot(): TurqTheme {
  return "dark";
}

export function useTurqTheme(): {
  theme: TurqTheme;
  toggleTheme: () => void;
  setTheme: (next: TurqTheme) => void;
} {
  const theme = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getServerThemeSnapshot,
  );

  const setTheme = (next: TurqTheme) => {
    applyThemeClass(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors in restricted contexts
    }
    const extStorage = getExtensionStorage();
    if (extStorage?.local) {
      void extStorage.local.set({ [THEME_STORAGE_KEY]: next });
    }
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  };

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  return { theme, toggleTheme, setTheme };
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
