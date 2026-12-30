import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PULSE_THEME_STORAGE_KEY,
  applyPulseColorScheme,
  getPulseSystemTheme,
  readPulseThemePreference,
} from "../theme";

function stubPulseDom(options: {
  metaContent?: string;
  prefersDark?: boolean;
  stored?: string | null;
}) {
  let metaContent = options.metaContent ?? "light dark";
  const metaEl = {
    getAttribute: (name: string) => (name === "content" ? metaContent : null),
    setAttribute: (name: string, value: string) => {
      if (name === "content") metaContent = value;
    },
  };
  const store = new Map<string, string>();
  if (options.stored) store.set(PULSE_THEME_STORAGE_KEY, options.stored);

  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === 'meta[name="color-scheme"]' ? metaEl : null),
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => store.set(key, val),
      removeItem: (key: string) => store.delete(key),
    },
    matchMedia: () => ({
      matches: options.prefersDark ?? false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });

  return {
    getMetaContent: () => metaContent,
    store,
  };
}

describe("apps/pulse theme color-scheme helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to system preference when meta is light dark and storage is unset", () => {
    stubPulseDom({ metaContent: "light dark", prefersDark: false });
    expect(readPulseThemePreference()).toBe("system");
    expect(getPulseSystemTheme()).toBe("light");
  });

  it("reads dark OS preference from matchMedia", () => {
    stubPulseDom({ metaContent: "light dark", prefersDark: true });
    expect(readPulseThemePreference()).toBe("system");
    expect(getPulseSystemTheme()).toBe("dark");
  });

  it("updates <meta name='color-scheme'> for dark, light, and system states", () => {
    const env = stubPulseDom({ metaContent: "light dark" });

    applyPulseColorScheme("dark");
    expect(env.getMetaContent()).toBe("dark");
    expect(readPulseThemePreference()).toBe("dark");

    applyPulseColorScheme("light");
    expect(env.getMetaContent()).toBe("light");
    expect(readPulseThemePreference()).toBe("light");

    applyPulseColorScheme("system");
    expect(env.getMetaContent()).toBe("light dark");
    expect(readPulseThemePreference()).toBe("system");
  });
});
