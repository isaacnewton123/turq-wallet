import { afterEach, describe, expect, it, vi } from "vitest";
import { applyColorScheme } from "../../components/theme-toggle";
import { FakeElement, setupFakeDom } from "../../testing/dom-shim";
import {
  DARK_MEDIA_QUERY,
  DARK_THEME_COLOR,
  LIGHT_MEDIA_QUERY,
  LIGHT_THEME_COLOR,
  THEME_CHANGE_EVENT,
  THEME_COLOR_META_PAIRS,
  THEME_COLOR_SCHEME_DEFAULT,
  THEME_STORAGE_KEY,
  VIEWPORT_THEME_COLORS,
  buildThemeInitScript,
} from "@turq/wallet-ui/theme-bootstrap";

const activeCleanups: Array<() => void> = [];

interface MetaState {
  media: string | null;
  content: string | null;
}

interface FakeMetaElement {
  attrs: Map<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  remove: ReturnType<typeof vi.fn>;
}

function createBootstrapDomFixture(
  options: {
    includeColorSchemeMeta?: boolean;
    initialColorScheme?: string;
    initialThemeMetas?: Array<{ media?: string; content: string }>;
    initialStorage?: Record<string, string>;
    throwOnStorageGet?: boolean;
    throwOnStorageWrite?: boolean;
  } = {},
) {
  const store = new Map<string, string>(Object.entries(options.initialStorage ?? {}));
  const dispatchedEvents: string[] = [];

  const makeMeta = (
    name: string,
    initialAttrs: Record<string, string>,
    list: FakeMetaElement[],
  ): FakeMetaElement => {
    const attrs = new Map<string, string>([["name", name], ...Object.entries(initialAttrs)]);
    const el: FakeMetaElement = {
      attrs,
      getAttribute: (attrName: string) => attrs.get(attrName) ?? null,
      setAttribute: (attrName: string, value: string) => {
        attrs.set(attrName, value);
      },
      removeAttribute: (attrName: string) => {
        attrs.delete(attrName);
      },
      remove: vi.fn(() => {
        const idx = list.indexOf(el);
        if (idx >= 0) list.splice(idx, 1);
      }),
    };
    return el;
  };

  const colorSchemeEls: FakeMetaElement[] = [];
  if (options.includeColorSchemeMeta ?? true) {
    colorSchemeEls.push(
      makeMeta(
        "color-scheme",
        { content: options.initialColorScheme ?? THEME_COLOR_SCHEME_DEFAULT },
        colorSchemeEls,
      ),
    );
  }

  const themeColorEls: FakeMetaElement[] = [];
  const initialThemeMetas = options.initialThemeMetas ?? [
    { media: LIGHT_MEDIA_QUERY, content: LIGHT_THEME_COLOR },
    { media: DARK_MEDIA_QUERY, content: DARK_THEME_COLOR },
  ];
  for (const entry of initialThemeMetas) {
    const attrs: Record<string, string> = { content: entry.content };
    if (entry.media !== undefined) attrs.media = entry.media;
    themeColorEls.push(makeMeta("theme-color", attrs, themeColorEls));
  }

  const fakeStorage = {
    getItem: (key: string) => {
      if (options.throwOnStorageGet) {
        throw new Error("SecurityError: storage blocked");
      }
      return store.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (options.throwOnStorageWrite) {
        throw new Error("QuotaExceededError: storage blocked");
      }
      store.set(key, value);
    },
    removeItem: (key: string) => {
      if (options.throwOnStorageWrite) {
        throw new Error("SecurityError: storage blocked");
      }
      store.delete(key);
    },
  };

  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      if (selector === 'meta[name="color-scheme"]') return [...colorSchemeEls];
      if (selector === 'meta[name="theme-color"]') return [...themeColorEls];
      return [];
    },
    windowOverrides: {
      localStorage: fakeStorage,
      dispatchEvent: (event: Event) => {
        dispatchedEvents.push(event.type);
        return true;
      },
    },
  });

  const originalAppendChild = dom.doc.head.appendChild.bind(dom.doc.head);
  dom.doc.head.appendChild = ((child: Parameters<typeof originalAppendChild>[0]) => {
    const appended = originalAppendChild(child);
    if (child instanceof FakeElement && child.tagName === "META") {
      const name = child.getAttribute("name");
      if (name === "color-scheme") {
        const synced = makeMeta(
          "color-scheme",
          { content: child.getAttribute("content") ?? "" },
          colorSchemeEls,
        );
        const origSetAttr = child.setAttribute.bind(child);
        child.setAttribute = (attrName: string, value: string) => {
          origSetAttr(attrName, value);
          synced.setAttribute(attrName, value);
        };
        colorSchemeEls.push(synced);
      } else if (name === "theme-color") {
        const attrs: Record<string, string> = {};
        const media = child.getAttribute("media");
        const content = child.getAttribute("content");
        if (media !== null) attrs.media = media;
        if (content !== null) attrs.content = content;
        const synced = makeMeta("theme-color", attrs, themeColorEls);
        const origSetAttr = child.setAttribute.bind(child);
        child.setAttribute = (attrName: string, value: string) => {
          origSetAttr(attrName, value);
          synced.setAttribute(attrName, value);
        };
        themeColorEls.push(synced);
      }
    }
    return appended;
  }) as typeof dom.doc.head.appendChild;

  activeCleanups.push(dom.cleanup);

  return {
    dom,
    store,
    fakeStorage,
    dispatchedEvents,
    colorSchemeEls,
    themeColorEls,
    snapshot: (): { colorScheme: string | null; themeColors: MetaState[] } => ({
      colorScheme: colorSchemeEls[0]?.getAttribute("content") ?? null,
      themeColors: themeColorEls.map((el) => ({
        media: el.getAttribute("media"),
        content: el.getAttribute("content"),
      })),
    }),
  };
}

function executeBootstrapScript(script: string): void {
  const runner = new Function(script);
  runner();
}

describe("theme-bootstrap shared constants and script builder", () => {
  afterEach(() => {
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.unstubAllGlobals();
  });

  it("exports canonical storage, media query, and palette constants", () => {
    expect(THEME_STORAGE_KEY).toBe("turq_theme");
    expect(THEME_CHANGE_EVENT).toBe("turq-theme-change");
    expect(THEME_COLOR_SCHEME_DEFAULT).toBe("light dark");
    expect(LIGHT_MEDIA_QUERY).toBe("(prefers-color-scheme: light)");
    expect(DARK_MEDIA_QUERY).toBe("(prefers-color-scheme: dark)");
    expect(LIGHT_THEME_COLOR).toBe("#f5f7fa");
    expect(DARK_THEME_COLOR).toBe("#000000");
    expect(THEME_COLOR_META_PAIRS).toEqual([
      ["(prefers-color-scheme: light)", "#f5f7fa"],
      ["(prefers-color-scheme: dark)", "#000000"],
    ]);
    expect(VIEWPORT_THEME_COLORS).toEqual([
      { media: "(prefers-color-scheme: light)", color: "#f5f7fa" },
      { media: "(prefers-color-scheme: dark)", color: "#000000" },
    ]);
  });

  it("generates deterministic, zero-dependency synchronous IIFE scripts", () => {
    const a = buildThemeInitScript({ createMissingColorSchemeMeta: true });
    const b = buildThemeInitScript({ createMissingColorSchemeMeta: true });
    expect(a).toBe(b);
    expect(a.startsWith("(()=>{")).toBe(true);
    expect(a.endsWith("})();")).toBe(true);
    expect(a).not.toMatch(/\bimport\b|\brequire\s*\(/);
    expect(a).not.toMatch(/\bvar\b|Array\.prototype\.slice\.call/);

    const extScript = buildThemeInitScript({ includeExtensionStorage: true });
    expect(extScript.startsWith("(()=>{")).toBe(true);
    expect(extScript.endsWith("})();")).toBe(true);
    expect(extScript).not.toMatch(/\bimport\b|\brequire\s*\(/);
    expect(extScript).not.toMatch(/\bvar\b|Array\.prototype\.slice\.call/);
  });

  it("matches applyColorScheme parity for web bootstrap including missing meta creation", () => {
    const webScript = buildThemeInitScript({ createMissingColorSchemeMeta: true });

    for (const pref of ["dark", "light"] as const) {
      const scriptEnv = createBootstrapDomFixture({
        includeColorSchemeMeta: false,
        initialThemeMetas: [],
        initialStorage: { [THEME_STORAGE_KEY]: pref },
      });
      executeBootstrapScript(webScript);
      const scriptSnapshot = scriptEnv.snapshot();
      activeCleanups.pop()?.();

      const runtimeEnv = createBootstrapDomFixture({
        includeColorSchemeMeta: false,
        initialThemeMetas: [],
      });
      applyColorScheme(pref);
      const runtimeSnapshot = runtimeEnv.snapshot();
      activeCleanups.pop()?.();

      expect(scriptSnapshot).toEqual(runtimeSnapshot);
    }

    // Existing dual media theme-color tags are pinned without removing secondary tags
    for (const pref of ["dark", "light"] as const) {
      const scriptEnv = createBootstrapDomFixture({
        initialStorage: { [THEME_STORAGE_KEY]: pref },
      });
      executeBootstrapScript(webScript);
      const scriptSnapshot = scriptEnv.snapshot();
      activeCleanups.pop()?.();

      const runtimeEnv = createBootstrapDomFixture();
      applyColorScheme(pref);
      const runtimeSnapshot = runtimeEnv.snapshot();
      activeCleanups.pop()?.();

      expect(scriptSnapshot).toEqual(runtimeSnapshot);
    }
  });

  it("respects custom storageKey and handles system, invalid, and throwing storage for Pulse", () => {
    const pulseScript = buildThemeInitScript({ storageKey: "turq_pulse_theme" });
    const defaultSnapshot = {
      colorScheme: THEME_COLOR_SCHEME_DEFAULT,
      themeColors: [
        { media: LIGHT_MEDIA_QUERY, content: LIGHT_THEME_COLOR },
        { media: DARK_MEDIA_QUERY, content: DARK_THEME_COLOR },
      ],
    };

    // Ignores default turq_theme when configured for turq_pulse_theme
    const ignoredKeyEnv = createBootstrapDomFixture({
      initialStorage: { turq_theme: "dark" },
    });
    executeBootstrapScript(pulseScript);
    expect(ignoredKeyEnv.snapshot()).toEqual(defaultSnapshot);
    activeCleanups.pop()?.();

    // Applies turq_pulse_theme and matches applyColorScheme
    const pulseDarkEnv = createBootstrapDomFixture({
      initialStorage: { turq_pulse_theme: "dark" },
    });
    executeBootstrapScript(pulseScript);
    const pulseDarkSnapshot = pulseDarkEnv.snapshot();
    activeCleanups.pop()?.();

    const runtimeDarkEnv = createBootstrapDomFixture();
    applyColorScheme("dark");
    expect(pulseDarkSnapshot).toEqual(runtimeDarkEnv.snapshot());
    activeCleanups.pop()?.();

    // Does not create missing color-scheme meta when createMissingColorSchemeMeta is false
    const missingMetaEnv = createBootstrapDomFixture({
      includeColorSchemeMeta: false,
      initialStorage: { turq_pulse_theme: "light" },
    });
    executeBootstrapScript(pulseScript);
    expect(missingMetaEnv.snapshot().colorScheme).toBeNull();
    expect(missingMetaEnv.snapshot().themeColors).toEqual([
      { media: null, content: LIGHT_THEME_COLOR },
      { media: "not all", content: LIGHT_THEME_COLOR },
    ]);
    activeCleanups.pop()?.();

    // Leaves defaults untouched for system, invalid, and throwing storage
    for (const cfg of [
      { initialStorage: { turq_pulse_theme: "system" } },
      { initialStorage: { turq_pulse_theme: "invalid" } },
      { throwOnStorageGet: true },
    ]) {
      const env = createBootstrapDomFixture(cfg);
      executeBootstrapScript(pulseScript);
      expect(env.snapshot()).toEqual(defaultSnapshot);
      activeCleanups.pop()?.();
    }
  });

  it("reconciles Promise-based browser.storage.local, restores system theme, and dispatches changeEvent", async () => {
    const extScript = buildThemeInitScript({
      storageKey: THEME_STORAGE_KEY,
      includeExtensionStorage: true,
    });

    // 1. Stale localStorage "light" overridden by browser.storage.local "dark"
    const env1 = createBootstrapDomFixture({
      initialStorage: { [THEME_STORAGE_KEY]: "light" },
    });
    const browserGet1 = vi.fn(async (key: string) => ({ [key]: "dark" }));
    vi.stubGlobal("browser", { storage: { local: { get: browserGet1 } } });
    vi.stubGlobal("chrome", undefined);

    executeBootstrapScript(extScript);
    expect(env1.snapshot().colorScheme).toBe("light");

    await Promise.resolve();
    expect(env1.snapshot()).toEqual({
      colorScheme: "dark",
      themeColors: [
        { media: null, content: DARK_THEME_COLOR },
        { media: "not all", content: DARK_THEME_COLOR },
      ],
    });
    expect(env1.store.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(env1.dispatchedEvents).toEqual([THEME_CHANGE_EVENT]);
    activeCleanups.pop()?.();

    // 2. Stale localStorage "dark" reset to system when browser.storage.local has no value
    const env2 = createBootstrapDomFixture({
      initialStorage: { [THEME_STORAGE_KEY]: "dark" },
      initialThemeMetas: [
        { media: LIGHT_MEDIA_QUERY, content: LIGHT_THEME_COLOR },
        { media: DARK_MEDIA_QUERY, content: DARK_THEME_COLOR },
        { media: "screen", content: "#123456" },
      ],
    });
    const browserGet2 = vi.fn(async () => ({}));
    vi.stubGlobal("browser", { storage: { local: { get: browserGet2 } } });

    executeBootstrapScript(extScript);
    expect(env2.snapshot().colorScheme).toBe("dark");

    await Promise.resolve();
    const restoredSnapshot = env2.snapshot();
    expect(env2.store.has(THEME_STORAGE_KEY)).toBe(false);
    expect(env2.dispatchedEvents).toEqual([THEME_CHANGE_EVENT]);
    activeCleanups.pop()?.();

    // Verify exact parity with applyColorScheme("system")
    const runtimeSystemEnv = createBootstrapDomFixture({
      initialThemeMetas: [
        { media: LIGHT_MEDIA_QUERY, content: LIGHT_THEME_COLOR },
        { media: DARK_MEDIA_QUERY, content: DARK_THEME_COLOR },
        { media: "screen", content: "#123456" },
      ],
    });
    applyColorScheme("dark");
    applyColorScheme("system");
    expect(restoredSnapshot).toEqual(runtimeSystemEnv.snapshot());
    activeCleanups.pop()?.();

    // 3. Rejected browser.storage.local promise is handled silently
    const env3 = createBootstrapDomFixture({
      initialStorage: { [THEME_STORAGE_KEY]: "light" },
    });
    vi.stubGlobal("browser", {
      storage: {
        local: {
          get: vi.fn(() => Promise.reject(new Error("storage unavailable"))),
        },
      },
    });
    executeBootstrapScript(extScript);
    await Promise.resolve();
    await Promise.resolve();
    expect(env3.snapshot().colorScheme).toBe("light");
    expect(env3.dispatchedEvents).toEqual([]);
  });

  it("reconciles Promise-based chrome.storage.local with custom changeEvent and tolerates localStorage write errors", async () => {
    const customEvent = "custom-theme-change";
    const extScript = buildThemeInitScript({
      storageKey: THEME_STORAGE_KEY,
      changeEvent: customEvent,
      includeExtensionStorage: true,
    });

    const env = createBootstrapDomFixture({
      initialStorage: { [THEME_STORAGE_KEY]: "light" },
      throwOnStorageWrite: true,
    });
    const chromeGet = vi.fn(async (key: string) => ({ [key]: "dark" }));
    vi.stubGlobal("browser", undefined);
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: chromeGet,
        },
      },
    });

    executeBootstrapScript(extScript);
    expect(chromeGet).toHaveBeenCalledWith(THEME_STORAGE_KEY);
    expect(env.snapshot().colorScheme).toBe("light");

    await Promise.resolve();
    expect(env.snapshot()).toEqual({
      colorScheme: "dark",
      themeColors: [
        { media: null, content: DARK_THEME_COLOR },
        { media: "not all", content: DARK_THEME_COLOR },
      ],
    });
    expect(env.dispatchedEvents).toEqual([customEvent]);
  });
});
