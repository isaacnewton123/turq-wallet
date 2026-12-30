import { useSyncExternalStore } from "react";

export type PulseTheme = "dark" | "light";
export type PulseThemePreference = "system" | "light" | "dark";

export const PULSE_THEME_STORAGE_KEY = "turq_pulse_theme";
const PULSE_THEME_CHANGE_EVENT = "turq-pulse-theme-change";
const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

function parsePreference(value: unknown): PulseThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function getPulseSystemTheme(): PulseTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

export function readPulseThemePreference(): PulseThemePreference {
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    const content = meta?.getAttribute("content")?.trim().toLowerCase();
    if (content === "dark") return "dark";
    if (content === "light") return "light";
  }
  if (typeof window !== "undefined") {
    try {
      return parsePreference(window.localStorage.getItem(PULSE_THEME_STORAGE_KEY));
    } catch {
      return "system";
    }
  }
  return "system";
}

export function applyPulseColorScheme(pref: PulseThemePreference): void {
  if (typeof document === "undefined") return;
  const content = pref === "system" ? "light dark" : pref;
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

function subscribePulseTheme(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const onChange = () => callback();
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== PULSE_THEME_STORAGE_KEY) return;
    applyPulseColorScheme(parsePreference(event.newValue));
    callback();
  };
  window.addEventListener(PULSE_THEME_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);

  const mediaQuery =
    typeof window.matchMedia === "function" ? window.matchMedia(DARK_MEDIA_QUERY) : null;
  const onMediaChange = () => {
    // Keep pinned light/dark overrides intact when OS day-night schedules change.
    callback();
  };
  mediaQuery?.addEventListener("change", onMediaChange);

  return () => {
    window.removeEventListener(PULSE_THEME_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
    mediaQuery?.removeEventListener("change", onMediaChange);
  };
}

function getSnapshotKey(): string {
  return `${readPulseThemePreference()}:${getPulseSystemTheme()}`;
}

function getServerSnapshotKey(): string {
  return "system:light";
}

export function usePulseTheme(): {
  theme: PulseTheme;
  preference: PulseThemePreference;
  systemTheme: PulseTheme;
  setTheme: (next: PulseThemePreference) => void;
  toggleTheme: () => void;
} {
  const snapshot = useSyncExternalStore(subscribePulseTheme, getSnapshotKey, getServerSnapshotKey);
  const [preference, systemTheme] = snapshot.split(":") as [PulseThemePreference, PulseTheme];
  const theme: PulseTheme = preference === "system" ? systemTheme : preference;

  const setTheme = (next: PulseThemePreference) => {
    applyPulseColorScheme(next);
    try {
      if (next === "system") {
        window.localStorage.removeItem(PULSE_THEME_STORAGE_KEY);
      } else {
        window.localStorage.setItem(PULSE_THEME_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage errors
    }
    window.dispatchEvent(new Event(PULSE_THEME_CHANGE_EVENT));
  };

  const toggleTheme = () => {
    const target: PulseTheme = theme === "dark" ? "light" : "dark";
    setTheme(target === systemTheme ? "system" : target);
  };

  return { theme, preference, systemTheme, setTheme, toggleTheme };
}
