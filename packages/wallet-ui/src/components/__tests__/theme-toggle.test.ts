import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyColorScheme,
  getSystemTheme,
  initThemeFromStorage,
  useTurqTheme,
  type TurqThemeStoreOptions,
} from "../theme-toggle";
import { FakeElement, setupFakeDom } from "../../testing/dom-shim";

const activeCleanups: Array<() => void> = [];

function createThemeDomStub(options: {
  initialMeta?: string;
  extraMetaCount?: number;
  prefersDark?: boolean;
  initialStorage?: Record<string, string>;
  extInitialStorage?: Record<string, unknown>;
  includeExtensionStorage?: boolean;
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
  const dispatchedEvents: string[] = [];

  const createMetaEl = (isPrimary: boolean) => {
    const el = {
      getAttribute: (name: string) => (name === "content" ? metaContent : null),
      setAttribute: (name: string, value: string) => {
        if (isPrimary && name === "content") metaContent = value;
      },
      remove: vi.fn(() => {
        const idx = metaEls.indexOf(el);
        if (idx >= 0) metaEls.splice(idx, 1);
      }),
    };
    return el;
  };

  const metaEls = [
    createMetaEl(true),
    ...Array.from({ length: options.extraMetaCount ?? 0 }, () => createMetaEl(false)),
  ];

  interface FakeThemeColorMeta {
    attrs: Map<string, string>;
    getAttribute: (name: string) => string | null;
    setAttribute: (name: string, value: string) => void;
    removeAttribute: (name: string) => void;
    remove: ReturnType<typeof vi.fn>;
  }

  const createThemeColorMeta = (initialAttrs: Record<string, string>): FakeThemeColorMeta => {
    const attrs = new Map<string, string>(Object.entries(initialAttrs));
    const el: FakeThemeColorMeta = {
      attrs,
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => {
        attrs.set(name, value);
      },
      removeAttribute: (name: string) => {
        attrs.delete(name);
      },
      remove: vi.fn(() => {
        const idx = themeColorEls.indexOf(el);
        if (idx >= 0) themeColorEls.splice(idx, 1);
      }),
    };
    return el;
  };

  const themeColorEls: FakeThemeColorMeta[] = [
    createThemeColorMeta({
      name: "theme-color",
      media: "(prefers-color-scheme: light)",
      content: "#f5f7fa",
    }),
    createThemeColorMeta({
      name: "theme-color",
      media: "(prefers-color-scheme: dark)",
      content: "#000000",
    }),
  ];

  const addEventListenerSpy = vi.fn((type: string, cb: (event: unknown) => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)?.add(cb);
  });
  const removeEventListenerSpy = vi.fn((type: string, cb: (event: unknown) => void) => {
    listeners.get(type)?.delete(cb);
  });

  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      if (selector === 'meta[name="color-scheme"]') return [...metaEls];
      if (selector === 'meta[name="theme-color"]') return [...themeColorEls];
      return [];
    },
    windowOverrides: {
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
      addEventListener: addEventListenerSpy,
      removeEventListener: removeEventListenerSpy,
      dispatchEvent: (event: Event) => {
        dispatchedEvents.push(event.type);
        for (const cb of listeners.get(event.type) ?? []) {
          cb(event);
        }
        return true;
      },
    },
  });
  const originalAppendChild = dom.doc.head.appendChild.bind(dom.doc.head);
  dom.doc.head.appendChild = ((child: Parameters<typeof originalAppendChild>[0]) => {
    const appended = originalAppendChild(child);
    if (
      child instanceof FakeElement &&
      child.tagName === "META" &&
      child.getAttribute("name") === "theme-color"
    ) {
      const attrs: Record<string, string> = { name: "theme-color" };
      const media = child.getAttribute("media");
      const content = child.getAttribute("content");
      if (media !== null) attrs.media = media;
      if (content !== null) attrs.content = content;
      themeColorEls.push(createThemeColorMeta(attrs));
    }
    return appended;
  }) as typeof dom.doc.head.appendChild;
  activeCleanups.push(dom.cleanup);

  if (options.includeExtensionStorage ?? true) {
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
  } else {
    vi.stubGlobal("browser", undefined);
  }

  return {
    getMetaContent: () => metaContent,
    metaEls,
    themeColorEls,
    getThemeColors: () =>
      themeColorEls.map((el) => ({
        media: el.getAttribute("media"),
        content: el.getAttribute("content"),
      })),
    setPrefersDark: (next: boolean) => {
      prefersDark = next;
      for (const cb of mediaListeners) cb();
    },
    dispatchStorageEvent: (key: string | null, newValue: string | null) => {
      for (const cb of listeners.get("storage") ?? []) {
        cb({ key, newValue });
      }
    },
    createContainer: () => dom.doc.createElement("div") as unknown as HTMLElement,
    addEventListenerSpy,
    removeEventListenerSpy,
    dispatchedEvents,
    store,
    extStore,
  };
}

describe("theme-toggle color-scheme synchronization", () => {
  afterEach(() => {
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.unstubAllGlobals();
  });

  it("maps system, light, and dark preferences to <meta name='color-scheme'> and <meta name='theme-color'> without detaching head nodes", () => {
    const env = createThemeDomStub({ initialMeta: "light dark" });
    const [firstThemeMeta, secondThemeMeta] = env.themeColorEls;

    applyColorScheme("dark");
    expect(env.getMetaContent()).toBe("dark");
    expect(env.getThemeColors()).toEqual([
      { media: null, content: "#000000" },
      { media: "not all", content: "#000000" },
    ]);
    expect(firstThemeMeta.remove).not.toHaveBeenCalled();
    expect(secondThemeMeta.remove).not.toHaveBeenCalled();

    applyColorScheme("light");
    expect(env.getMetaContent()).toBe("light");
    expect(env.getThemeColors()).toEqual([
      { media: null, content: "#f5f7fa" },
      { media: "not all", content: "#f5f7fa" },
    ]);
    expect(firstThemeMeta.remove).not.toHaveBeenCalled();
    expect(secondThemeMeta.remove).not.toHaveBeenCalled();

    applyColorScheme("system");
    expect(env.getMetaContent()).toBe("light dark");
    expect(env.getThemeColors()).toEqual([
      { media: "(prefers-color-scheme: light)", content: "#f5f7fa" },
      { media: "(prefers-color-scheme: dark)", content: "#000000" },
    ]);
  });

  it("removes duplicate <meta name='color-scheme'> tags when applying a color scheme", () => {
    const env = createThemeDomStub({ initialMeta: "light dark", extraMetaCount: 2 });
    const [primary, duplicateA, duplicateB] = env.metaEls;

    applyColorScheme("dark");

    expect(env.getMetaContent()).toBe("dark");
    expect(primary.remove).not.toHaveBeenCalled();
    expect(duplicateA.remove).toHaveBeenCalledTimes(1);
    expect(duplicateB.remove).toHaveBeenCalledTimes(1);
    expect(env.metaEls).toHaveLength(1);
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

  it("supports custom storageKey and changeEvent in initThemeFromStorage", async () => {
    const env = createThemeDomStub({
      initialMeta: "light dark",
      initialStorage: { turq_pulse_theme: "light", turq_theme: "dark" },
      extInitialStorage: { turq_pulse_theme: "dark" },
    });

    initThemeFromStorage({
      storageKey: "turq_pulse_theme",
      changeEvent: "turq-pulse-theme-change",
    });
    expect(env.getMetaContent()).toBe("light");

    await Promise.resolve();
    expect(env.getMetaContent()).toBe("dark");
    expect(env.store.get("turq_pulse_theme")).toBe("dark");
    expect(env.store.get("turq_theme")).toBe("dark");
    expect(env.dispatchedEvents).toContain("turq-pulse-theme-change");
    expect(env.dispatchedEvents).not.toContain("turq-theme-change");
  });

  it("supports custom storageKey and changeEvent in useTurqTheme with stable subscriptions", () => {
    const env = createThemeDomStub({
      initialMeta: "light dark",
      prefersDark: false,
      includeExtensionStorage: false,
    });

    let latest: ReturnType<typeof useTurqTheme> | undefined;
    function Harness({ options }: { options: TurqThemeStoreOptions }) {
      latest = useTurqTheme(options);
      return null;
    }

    const container = env.createContainer();
    let root: Root | null = null;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(Harness, {
          options: { storageKey: "turq_pulse_theme", changeEvent: "turq-pulse-theme-change" },
        }),
      );
    });

    expect(latest?.theme).toBe("light");
    expect(latest?.preference).toBe("system");

    const pulseListenerCountBeforeRerender = env.addEventListenerSpy.mock.calls.filter(
      ([type]) => type === "turq-pulse-theme-change",
    ).length;
    expect(pulseListenerCountBeforeRerender).toBe(1);

    // Re-render with a fresh inline options object and ensure no re-subscription occurs
    act(() => {
      root?.render(
        React.createElement(Harness, {
          options: { storageKey: "turq_pulse_theme", changeEvent: "turq-pulse-theme-change" },
        }),
      );
    });
    const pulseListenerCountAfterRerender = env.addEventListenerSpy.mock.calls.filter(
      ([type]) => type === "turq-pulse-theme-change",
    ).length;
    expect(pulseListenerCountAfterRerender).toBe(1);

    // Toggling writes to the custom storage key and dispatches the custom event
    act(() => {
      latest?.toggleTheme();
    });
    expect(latest?.theme).toBe("dark");
    expect(latest?.preference).toBe("dark");
    expect(env.getMetaContent()).toBe("dark");
    expect(env.store.get("turq_pulse_theme")).toBe("dark");
    expect(env.store.get("turq_theme")).toBeUndefined();
    expect(env.dispatchedEvents).toContain("turq-pulse-theme-change");
    expect(env.dispatchedEvents).not.toContain("turq-theme-change");

    // Ignores storage events for unrelated keys, reacts to the configured key
    act(() => {
      env.dispatchStorageEvent("turq_theme", "light");
    });
    expect(latest?.preference).toBe("dark");

    act(() => {
      env.dispatchStorageEvent("turq_pulse_theme", null);
    });
    expect(latest?.preference).toBe("system");
    expect(latest?.theme).toBe("light");
    expect(env.getMetaContent()).toBe("light dark");

    act(() => {
      root?.unmount();
    });
  });
});
