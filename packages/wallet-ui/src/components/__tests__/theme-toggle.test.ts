import { afterEach, describe, expect, it, vi } from "vitest";
import { applyColorScheme, getSystemTheme, initThemeFromStorage } from "../theme-toggle";

function createThemeDomStub(options: {
  initialMeta?: string;
  prefersDark?: boolean;
  initialStorage?: Record<string, string>;
  extInitialStorage?: Record<string, unknown>;
}) {
  let metaContent = options.initialMeta ?? "light dark";
  let prefersDark = options.prefersDark ?? false;
  const store = new Map<string, string>(Object.entries(options.initialStorage ?? {}));
  const extStore = new Map<string, unknown>(Object.entries(options.extInitialStorage ?? {}));
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const mediaListeners = new Set<() => void>();
  const extListeners = new Set<
    (changes: Record<string, { newValue?: unknown }>, area: string) => void
  >();

  const metaEl = {
    getAttribute: (name: string) => (name === "content" ? metaContent : null),
    setAttribute: (name: string, value: string) => {
      if (name === "content") metaContent = value;
    },
    remove: vi.fn(),
  };

  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === 'meta[name="color-scheme"]' ? metaEl : null),
    querySelectorAll: (selector: string) =>
      selector === 'meta[name="color-scheme"]' ? [metaEl] : [],
  });

  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
    matchMedia: () => ({
      get matches() {
        return prefersDark;
      },
      addEventListener: (_type: string, cb: () => void) => mediaListeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => mediaListeners.delete(cb),
    }),
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(cb);
    },
    removeEventListener: (type: string, cb: (event: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent: (event: Event) => {
      for (const cb of listeners.get(event.type) ?? []) {
        cb(event);
      }
      return true;
    },
  });

  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: extStore.get(key) }),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) extStore.set(k, v);
        },
        remove: async (key: string) => {
          extStore.delete(key);
        },
      },
      onChanged: {
        addListener: (
          cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
        ) => extListeners.add(cb),
        removeListener: (
          cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
        ) => extListeners.delete(cb),
      },
    },
  });

  return {
    getMetaContent: () => metaContent,
    setPrefersDark: (next: boolean) => {
      prefersDark = next;
      for (const cb of mediaListeners) cb();
    },
    store,
    extStore,
  };
}

describe("theme-toggle color-scheme synchronization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps system, light, and dark preferences to <meta name='color-scheme'>", () => {
    const env = createThemeDomStub({ initialMeta: "light dark" });

    applyColorScheme("dark");
    expect(env.getMetaContent()).toBe("dark");

    applyColorScheme("light");
    expect(env.getMetaContent()).toBe("light");

    applyColorScheme("system");
    expect(env.getMetaContent()).toBe("light dark");
  });

  it("reads OS preference from matchMedia", () => {
    const env = createThemeDomStub({ prefersDark: false });
    expect(getSystemTheme()).toBe("light");

    env.setPrefersDark(true);
    expect(getSystemTheme()).toBe("dark");
  });

  it("initializes from localStorage and reconciles browser.storage.local without defaulting to dark", async () => {
    const env = createThemeDomStub({
      initialMeta: "light dark",
      initialStorage: {},
      extInitialStorage: {},
    });

    initThemeFromStorage();
    expect(env.getMetaContent()).toBe("light dark");

    await Promise.resolve();
    expect(env.getMetaContent()).toBe("light dark");
    expect(env.store.get("turq_theme")).toBeUndefined();
  });

  it("reconciles pinned override from browser.storage.local and clears stale localStorage when reset to system", async () => {
    const env = createThemeDomStub({
      initialMeta: "light dark",
      initialStorage: { turq_theme: "light" },
      extInitialStorage: { turq_theme: "dark" },
    });

    initThemeFromStorage();
    expect(env.getMetaContent()).toBe("light");

    await Promise.resolve();
    expect(env.getMetaContent()).toBe("dark");
    expect(env.store.get("turq_theme")).toBe("dark");

    // Simulate extension storage cleared back to system
    env.extStore.delete("turq_theme");
    initThemeFromStorage();
    await Promise.resolve();
    expect(env.getMetaContent()).toBe("light dark");
    expect(env.store.get("turq_theme")).toBeUndefined();
  });
});
