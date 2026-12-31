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

  class FakeNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }
    get lastChild(): FakeNode | null {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    appendChild<T extends FakeNode>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild<T extends FakeNode>(child: T): T {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    insertBefore<T extends FakeNode>(newNode: T, refNode: FakeNode | null): T {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }
    addEventListener() {}
    removeEventListener() {}
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(val: string) {
      for (const c of [...this.childNodes]) c.parentNode = null;
      this.childNodes = [];
      if (val) this.appendChild(new FakeText(val, this.ownerDocument));
    }
  }

  class FakeText extends FakeNode {
    nodeValue: string;
    constructor(val: string, doc: FakeDocument) {
      super(3, "#text", doc);
      this.nodeValue = val;
    }
    override get textContent(): string {
      return this.nodeValue;
    }
    override set textContent(val: string) {
      this.nodeValue = val;
    }
  }

  class FakeElement extends FakeNode {
    tagName: string;
    style: Record<string, string> = {};
    constructor(tagName: string, doc: FakeDocument) {
      super(1, tagName.toUpperCase(), doc);
      this.tagName = tagName.toUpperCase();
    }
    setAttribute() {}
    removeAttribute() {}
    getAttribute() {
      return null;
    }
  }

  class FakeDocument {
    nodeType = 9;
    defaultView: unknown = null;
    activeElement: unknown = null;
    addEventListener() {}
    removeEventListener() {}
    querySelector(selector: string) {
      return selector === 'meta[name="color-scheme"]' ? (metaEls[0] ?? null) : null;
    }
    querySelectorAll(selector: string) {
      return selector === 'meta[name="color-scheme"]' ? [...metaEls] : [];
    }
    createElement(tagName: string) {
      return new FakeElement(tagName, this);
    }
    createTextNode(val: string) {
      return new FakeText(val, this);
    }
  }

  const fakeDoc = new FakeDocument();
  const addEventListenerSpy = vi.fn((type: string, cb: (event: unknown) => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)?.add(cb);
  });
  const removeEventListenerSpy = vi.fn((type: string, cb: (event: unknown) => void) => {
    listeners.get(type)?.delete(cb);
  });

  class FakeIFrameElement {}

  const fakeWindow = {
    document: fakeDoc,
    HTMLIFrameElement: FakeIFrameElement,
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
  };
  fakeDoc.defaultView = fakeWindow;

  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLIFrameElement", class {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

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
    setPrefersDark: (next: boolean) => {
      prefersDark = next;
      for (const cb of mediaListeners) cb();
    },
    dispatchStorageEvent: (key: string | null, newValue: string | null) => {
      for (const cb of listeners.get("storage") ?? []) {
        cb({ key, newValue });
      }
    },
    createContainer: () => fakeDoc.createElement("div") as unknown as HTMLElement,
    addEventListenerSpy,
    removeEventListenerSpy,
    dispatchedEvents,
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
