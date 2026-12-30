import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SCROLL_PAD_CLEARANCE_PX,
  FullReviewScaffold,
  PlatformAdapterProvider,
  TURQ_SCROLL_PAD_BOTTOM_VAR,
  WalletContext,
  syncStickyFooterScrollPadding,
  type PlatformAdapter,
  type PlatformLinkProps,
  type WalletContextValue,
} from "@turq/wallet-ui";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../../app/globals.css");
const sharedBaseCssPath = resolve(
  currentDir,
  "../../../../../packages/wallet-ui/src/styles/base.css",
);

function createMockRootStyle() {
  const props = new Map<string, string>();
  return {
    props,
    style: {
      getPropertyValue: (name: string) => props.get(name) ?? "",
      setProperty: (name: string, value: string) => {
        props.set(name, value);
      },
      removeProperty: (name: string) => {
        const prev = props.get(name) ?? "";
        props.delete(name);
        return prev;
      },
    },
  };
}

function createMockFooter(initialHeight: number) {
  let height = initialHeight;
  const rootStyle = createMockRootStyle();
  const footer = {
    ownerDocument: {
      documentElement: {
        style: rootStyle.style,
      },
    },
    getBoundingClientRect: () => ({ height }),
    get offsetHeight() {
      return Math.round(height);
    },
    setHeight(next: number) {
      height = next;
    },
  };
  return {
    footer: footer as unknown as HTMLElement & { setHeight: (next: number) => void },
    rootStyle,
  };
}

function createTestAdapter(surface: "web" | "popup" = "web"): PlatformAdapter {
  return {
    navigation: {
      pathname: "/approve/test",
      searchParams: new URLSearchParams(),
      fullPath: "/approve/test",
      params: {},
      push: vi.fn(),
      replace: vi.fn(),
      Link: ({ href, children, ...props }: PlatformLinkProps) =>
        React.createElement("a", { href, ...props }, children),
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    surface: { surface, isCompact: surface === "popup" },
    assets: {
      resolveAssetUrl: (p: string) => p,
      Image: ({ alt }: { alt: string }) => React.createElement("img", { alt }),
    },
    services: {
      stroops: {
        truncateStrKey: (a: string) => a,
      },
    } as unknown as PlatformAdapter["services"],
  };
}

describe("shared wallet-ui CSS scroll-padding tokens (WCAG 2.2 SC 2.4.11 / C43)", () => {
  const globalsCss = readFileSync(globalsCssPath, "utf8");
  const baseCss = readFileSync(sharedBaseCssPath, "utf8");

  it("imports @turq/wallet-ui/styles/base.css in apps/web globals.css", () => {
    expect(globalsCss).toContain('@import "@turq/wallet-ui/styles/base.css"');
  });

  it("defines default scroll-padding custom properties in :root matched to sticky header and fixed nav heights plus outline clearance", () => {
    expect(baseCss).toMatch(/--turq-scroll-pad-baseline:\s*1rem;/);
    expect(baseCss).toMatch(/--turq-scroll-pad-top:\s*5rem;/);
    expect(baseCss).toMatch(
      /--turq-scroll-pad-bottom:\s*calc\(4\.5rem \+ env\(safe-area-inset-bottom,\s*0px\)\);/,
    );
  });

  it("adjusts bottom scroll-padding for sm fixed nav and resets to baseline on desktop lg viewports except sidepanel", () => {
    expect(baseCss).toMatch(
      /@media\s*\(min-width:\s*40rem\)\s*\{\s*:root\s*\{\s*--turq-scroll-pad-bottom:\s*calc\(5rem \+ env\(safe-area-inset-bottom,\s*0px\)\);/s,
    );
    expect(baseCss).toMatch(
      /@media\s*\(min-width:\s*64rem\)\s*\{\s*:root:not\(\[data-turq-surface="sidepanel"\]\)\s*\{\s*--turq-scroll-pad-bottom:\s*var\(--turq-scroll-pad-baseline\);/s,
    );
  });

  it("configures compact sidepanel top padding and resets popup scroll-padding to baseline", () => {
    expect(baseCss).toMatch(
      /html\[data-turq-surface="sidepanel"\]\s*\{\s*--turq-scroll-pad-top:\s*4\.5rem;/s,
    );
    expect(baseCss).toMatch(
      /html\[data-turq-surface="popup"\]\s*\{[^}]*--turq-scroll-pad-top:\s*var\(--turq-scroll-pad-baseline\);[^}]*--turq-scroll-pad-bottom:\s*var\(--turq-scroll-pad-baseline\);/s,
    );
  });

  it("applies scroll-padding-top and scroll-padding-bottom to html and .turq-scroll", () => {
    expect(baseCss).toMatch(
      /html\s*\{[^}]*scroll-padding-top:\s*var\(--turq-scroll-pad-top\);[^}]*scroll-padding-bottom:\s*var\(--turq-scroll-pad-bottom\);/s,
    );
    expect(baseCss).toMatch(
      /\.turq-scroll\s*\{[^}]*scroll-padding-top:\s*var\(--turq-scroll-pad-top\);[^}]*scroll-padding-bottom:\s*var\(--turq-scroll-pad-bottom\);/s,
    );
  });

  it("uses Baseline scrollbar-color, scrollbar-gutter, prefers-contrast: more, and root overflow-x: clip without vendor scrollbar selectors", () => {
    expect(baseCss).toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(baseCss).not.toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*hidden;/s);
    expect(baseCss).toMatch(
      /\.turq-scroll\s*\{[^}]*--scrollbar-thumb:\s*var\(--input-border\);[^}]*--scrollbar-track:\s*transparent;[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--scrollbar-track\);[^}]*scrollbar-gutter:\s*stable;/s,
    );
    expect(baseCss).toMatch(
      /@media\s*\(prefers-contrast:\s*more\)\s*\{\s*\.turq-scroll\s*\{[^}]*--scrollbar-thumb:\s*var\(--on-surface\);[^}]*--scrollbar-track:\s*var\(--surface\);/s,
    );
    expect(baseCss).not.toContain("::-webkit-scrollbar");
    expect(baseCss).not.toMatch(/scrollbar-width:\s*thin/);
  });
});

describe("syncStickyFooterScrollPadding", () => {
  it("measures initial footer height, updates on ResizeObserver resize, and cleans up on unmount", () => {
    const { footer, rootStyle } = createMockFooter(76.2);
    const captured: { cb: ResizeObserverCallback | null } = { cb: null };
    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        captured.cb = cb;
      }
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = disconnectSpy;
    }

    const cleanup = syncStickyFooterScrollPadding(footer, {
      ResizeObserverCtor: MockResizeObserver as unknown as typeof ResizeObserver,
    });

    expect(observeSpy).toHaveBeenCalledWith(footer);
    expect(rootStyle.props.get(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(
      `${77 + DEFAULT_SCROLL_PAD_CLEARANCE_PX}px`,
    );

    // Simulate a multi-button or wrapping approval footer expanding to 132px
    footer.setHeight(132);
    captured.cb?.(
      [
        {
          borderBoxSize: [{ blockSize: 132, inlineSize: 400 }],
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    );

    expect(rootStyle.props.get(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(
      `${132 + DEFAULT_SCROLL_PAD_CLEARANCE_PX}px`,
    );

    cleanup();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(rootStyle.props.has(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(false);
  });

  it("restores a pre-existing inline --turq-scroll-pad-bottom value on cleanup", () => {
    const { footer, rootStyle } = createMockFooter(88);
    rootStyle.style.setProperty(TURQ_SCROLL_PAD_BOTTOM_VAR, "6rem");

    const cleanup = syncStickyFooterScrollPadding(footer, { ResizeObserverCtor: null });
    expect(rootStyle.props.get(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(
      `${88 + DEFAULT_SCROLL_PAD_CLEARANCE_PX}px`,
    );

    cleanup();
    expect(rootStyle.props.get(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe("6rem");
  });

  it("skips setting the custom property when measured footer height is zero", () => {
    const { footer, rootStyle } = createMockFooter(0);

    const cleanup = syncStickyFooterScrollPadding(footer, { ResizeObserverCtor: null });
    expect(rootStyle.props.has(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(false);

    cleanup();
    expect(rootStyle.props.has(TURQ_SCROLL_PAD_BOTTOM_VAR)).toBe(false);
  });
});

describe("FullReviewScaffold sticky chrome markup", () => {
  it("renders sticky header and footer over document scroll on web and flex-contained scroll on popup", () => {
    const webHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createTestAdapter("web")}>
        <WalletContext.Provider
          value={{ surface: "web", isCompact: false } as unknown as WalletContextValue}
        >
          <FullReviewScaffold
            headerLabel="Transaction Review"
            title="Confirm transaction"
            footer={<button type="button">Approve</button>}
          >
            <p>Body content</p>
          </FullReviewScaffold>
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );

    expect(webHtml).toContain("min-h-[100dvh]");
    expect(webHtml).toContain("sticky top-0");
    expect(webHtml).toContain("sticky bottom-0");

    const popupHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createTestAdapter("popup")}>
        <WalletContext.Provider
          value={{ surface: "popup", isCompact: true } as unknown as WalletContextValue}
        >
          <FullReviewScaffold
            headerLabel="Transaction Review"
            title="Confirm transaction"
            footer={<button type="button">Approve</button>}
          >
            <p>Body content</p>
          </FullReviewScaffold>
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );

    expect(popupHtml).toContain("h-[600px] overflow-hidden");
    expect(popupHtml).toContain("turq-scroll");
  });
});
