import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletTour } from "../wallet-tour";
import { PlatformAdapterProvider } from "../../context/platform-adapter";
import { findElement, setupFakeDom } from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider } from "../../testing/wallet-test-provider";

const currentDir = import.meta.dirname;

interface RegisteredListener {
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
}

function createMinimalDomHarness() {
  const getBoundingClientRectSpy = vi.fn(() => ({
    top: 100,
    left: 40,
    width: 240,
    height: 80,
    right: 280,
    bottom: 180,
    x: 40,
    y: 100,
    toJSON: () => ({}),
  }));

  const stepTwoRectSpy = vi.fn(() => ({
    top: 220,
    left: 60,
    width: 180,
    height: 44,
    right: 240,
    bottom: 264,
    x: 60,
    y: 220,
    toJSON: () => ({}),
  }));

  const targetEl = {
    getBoundingClientRect: getBoundingClientRectSpy,
  };
  const stepTwoTargetEl = {
    getBoundingClientRect: stepTwoRectSpy,
  };

  const registered: RegisteredListener[] = [];
  let nextRafId = 1;
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];

  const addEventListener = vi.fn(
    (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      registered.push({ type, listener, options });
    },
  );
  const removeEventListener = vi.fn();
  const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    cancelledRafIds.push(id);
    pendingRafs.delete(id);
  });

  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      if (selector === '[data-tour="action-receive"]') {
        return [targetEl];
      }
      if (selector === '[data-tour="action-faucet"]') {
        return [stepTwoTargetEl];
      }
      return [];
    },
    windowOverrides: {
      addEventListener,
      removeEventListener,
      requestAnimationFrame,
      cancelAnimationFrame,
    },
  });

  const dispatchWindowEvent = (type: string) => {
    for (const entry of registered) {
      if (entry.type !== type) continue;
      if (typeof entry.options === "object" && entry.options?.signal?.aborted) continue;
      if (typeof entry.listener === "function") {
        entry.listener({ type } as Event);
      } else {
        entry.listener.handleEvent({ type } as Event);
      }
    }
  };

  const flushAnimationFrames = () => {
    const callbacks = [...pendingRafs.entries()];
    pendingRafs.clear();
    for (const [, cb] of callbacks) {
      cb(performance.now());
    }
  };

  return {
    doc: dom.doc,
    container: dom.container,
    cleanup: dom.cleanup,
    win: {
      ...dom.win,
      addEventListener,
      removeEventListener,
      requestAnimationFrame,
      cancelAnimationFrame,
    },
    registered,
    pendingRafs,
    cancelledRafIds,
    getBoundingClientRectSpy,
    stepTwoRectSpy,
    dispatchWindowEvent,
    flushAnimationFrames,
  };
}

describe("WalletTourOverlay scroll/resize lifecycle guards", () => {
  let cleanupDom: (() => void) | null = null;

  afterEach(() => {
    cleanupDom?.();
    cleanupDom = null;
    vi.restoreAllMocks();
  });

  it("registers passive signal-bound scroll/resize listeners, coalesces rapid events into one RAF per frame, and cleans up on unmount", async () => {
    const harness = createMinimalDomHarness();
    cleanupDom = harness.cleanup;

    const root: Root = createRoot(harness.container as unknown as Element);

    await act(async () => {
      root.render(
        React.createElement(
          WalletTestProvider,
          {
            auth: { isCompact: false },
            ui: { tourOpen: true },
            actions: { closeTour: vi.fn() },
          },
          React.createElement(WalletTour),
        ),
      );
    });

    const resizeEntry = harness.registered.find((r) => r.type === "resize");
    const scrollEntry = harness.registered.find((r) => r.type === "scroll");

    expect(resizeEntry).toBeDefined();
    expect(scrollEntry).toBeDefined();

    const resizeOpts = resizeEntry?.options as AddEventListenerOptions;
    const scrollOpts = scrollEntry?.options as AddEventListenerOptions;

    expect(resizeOpts.passive).toBe(true);
    expect(resizeOpts.signal).toBeInstanceOf(AbortSignal);
    expect(resizeOpts.signal?.aborted).toBe(false);

    expect(scrollOpts.passive).toBe(true);
    expect(scrollOpts.capture).toBe(true);
    expect(scrollOpts.signal).toBeInstanceOf(AbortSignal);
    expect(scrollOpts.signal).toBe(resizeOpts.signal);

    // Flush the initial measurement scheduled on mount.
    expect(harness.win.requestAnimationFrame).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.flushAnimationFrames();
    });
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(1);

    // Fire 10 rapid scroll + resize events before the next animation frame.
    harness.win.requestAnimationFrame.mockClear();
    harness.getBoundingClientRectSpy.mockClear();
    for (let i = 0; i < 6; i++) {
      harness.dispatchWindowEvent("scroll");
    }
    for (let i = 0; i < 4; i++) {
      harness.dispatchWindowEvent("resize");
    }

    // Must schedule only 1 RAF callback and perform 0 synchronous measurements during scroll.
    expect(harness.win.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      harness.flushAnimationFrames();
    });
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(1);

    // Schedule one more frame and unmount before it fires to verify cleanup.
    harness.dispatchWindowEvent("scroll");
    expect(harness.pendingRafs.size).toBe(1);

    await act(async () => {
      root.unmount();
    });

    expect(scrollOpts.signal?.aborted).toBe(true);
    expect(harness.win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(harness.pendingRafs.size).toBe(0);
  });

  it("positions the spotlight with translate3d and disables transform transitions during scroll and resize", async () => {
    const harness = createMinimalDomHarness();
    cleanupDom = harness.cleanup;

    const root: Root = createRoot(harness.container as unknown as Element);

    await act(async () => {
      root.render(
        React.createElement(
          WalletTestProvider,
          {
            auth: { isCompact: false },
            ui: { tourOpen: true },
            actions: { closeTour: vi.fn() },
          },
          React.createElement(WalletTour),
        ),
      );
    });

    await act(async () => {
      harness.flushAnimationFrames();
    });

    const getSpotlight = () =>
      findElement(
        harness.container,
        (el) => el.getAttribute("data-testid") === "wallet-tour-spotlight",
      );

    const spotlight = getSpotlight();
    expect(spotlight).not.toBeNull();
    expect(spotlight?.classList.contains("top-0")).toBe(true);
    expect(spotlight?.classList.contains("left-0")).toBe(true);
    expect(spotlight?.classList.contains("motion-safe:transition-transform")).toBe(true);
    expect(spotlight?.classList.contains("motion-safe:duration-150")).toBe(true);
    expect(spotlight?.className).not.toContain("transition-[top,left,width,height]");
    expect(spotlight?.style.transform).toBe("translate3d(34px, 94px, 0)");
    expect(spotlight?.style.top).toBeUndefined();
    expect(spotlight?.style.left).toBeUndefined();

    // Simulate scroll: transform updates immediately without transition lag.
    harness.getBoundingClientRectSpy.mockReturnValue({
      top: 24,
      left: 40,
      width: 240,
      height: 80,
      right: 280,
      bottom: 104,
      x: 40,
      y: 24,
      toJSON: () => ({}),
    });

    harness.dispatchWindowEvent("scroll");
    await act(async () => {
      harness.flushAnimationFrames();
    });

    expect(getSpotlight()?.style.transform).toBe("translate3d(34px, 18px, 0)");
    expect(getSpotlight()?.classList.contains("motion-safe:transition-transform")).toBe(false);
    expect(getSpotlight()?.classList.contains("motion-safe:duration-150")).toBe(false);

    // Advance to step 2: transition-transform re-enables for the step transition.
    const nextButton = findElement(
      harness.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Next"),
    );
    expect(nextButton).not.toBeNull();

    await act(async () => {
      nextButton?.click();
    });
    await act(async () => {
      harness.flushAnimationFrames();
    });

    expect(getSpotlight()?.style.transform).toBe("translate3d(54px, 214px, 0)");
    expect(getSpotlight()?.classList.contains("motion-safe:transition-transform")).toBe(true);
    expect(getSpotlight()?.classList.contains("motion-safe:duration-150")).toBe(true);

    // Simulate resize: transition-transform disables again.
    harness.stepTwoRectSpy.mockReturnValue({
      top: 190,
      left: 50,
      width: 200,
      height: 44,
      right: 250,
      bottom: 234,
      x: 50,
      y: 190,
      toJSON: () => ({}),
    });

    harness.dispatchWindowEvent("resize");
    await act(async () => {
      harness.flushAnimationFrames();
    });

    expect(getSpotlight()?.style.transform).toBe("translate3d(44px, 184px, 0)");
    expect(getSpotlight()?.classList.contains("motion-safe:transition-transform")).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it("scrolls off-screen targets into view before measuring and respects prefers-reduced-motion", async () => {
    for (const reducedMotion of [false, true]) {
      const scrollIntoView = vi.fn();
      let scrolled = false;
      const rectSpy = vi.fn(() => {
        if (!scrolled) {
          return {
            top: 900,
            left: 40,
            width: 140,
            height: 44,
            right: 180,
            bottom: 944,
            x: 40,
            y: 900,
            toJSON: () => ({}),
          };
        }
        return {
          top: 260,
          left: 40,
          width: 140,
          height: 44,
          right: 180,
          bottom: 304,
          x: 40,
          y: 260,
          toJSON: () => ({}),
        };
      });
      scrollIntoView.mockImplementation(() => {
        scrolled = true;
      });

      const pendingRafs: FrameRequestCallback[] = [];
      const dom = setupFakeDom({
        querySelectorAll: (selector: string) =>
          selector === '[data-tour="action-receive"]'
            ? [{ getBoundingClientRect: rectSpy, scrollIntoView }]
            : [],
        windowOverrides: {
          innerHeight: 600,
          innerWidth: 400,
          matchMedia: vi.fn((query: string) => ({
            matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
          })),
          requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
            pendingRafs.push(cb);
            return pendingRafs.length;
          }),
          cancelAnimationFrame: vi.fn(),
        },
      });
      cleanupDom = dom.cleanup;

      const root: Root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root.render(
          React.createElement(
            WalletTestProvider,
            {
              auth: { isCompact: true },
              ui: { tourOpen: true },
              actions: { closeTour: vi.fn() },
            },
            React.createElement(WalletTour),
          ),
        );
      });

      await act(async () => {
        while (pendingRafs.length > 0) {
          pendingRafs.shift()?.(performance.now());
        }
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "center",
        inline: "nearest",
        behavior: reducedMotion ? "instant" : "smooth",
      });

      const spotlight = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "wallet-tour-spotlight",
      );
      expect(spotlight?.style.transform).toBe("translate3d(36px, 256px, 0)");

      const title = findElement(
        dom.container,
        (el) => el.getAttribute("id") === "wallet-tour-title",
      );
      const desc = findElement(
        dom.container,
        (el) => el.getAttribute("id") === "wallet-tour-description",
      );
      expect(title?.textContent).toBe("Receive tokens");
      expect(desc?.textContent).toContain("Receive");

      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
      cleanupDom = null;
    }
  });

  it("tethers to active targets via data-tour-anchor, flips fallback placement when target is in lower half, and uses plain language on step 4", async () => {
    const attrs = new Map<string, string>();
    const makeAnchorTarget = (top: number, height: number) => ({
      getBoundingClientRect: vi.fn(() => ({
        top,
        left: 24,
        width: 140,
        height,
        right: 164,
        bottom: top + height,
        x: 24,
        y: top,
        toJSON: () => ({}),
      })),
      setAttribute: vi.fn((k: string, v: string) => {
        attrs.set(k, v);
      }),
      removeAttribute: vi.fn((k: string) => {
        attrs.delete(k);
      }),
    });

    const topTarget = makeAnchorTarget(120, 44);
    const bottomTarget = makeAnchorTarget(540, 48);

    const pendingRafs: FrameRequestCallback[] = [];
    const dom = setupFakeDom({
      querySelectorAll: (selector: string) => {
        if (selector === '[data-tour="action-receive"]') return [topTarget];
        if (selector === '[data-tour="action-faucet"]') return [topTarget];
        if (selector === '[data-tour="action-send"]') return [topTarget];
        if (selector === '[data-tour="nav-explore"]') return [bottomTarget];
        return [];
      },
      windowOverrides: {
        innerHeight: 600,
        innerWidth: 360,
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          pendingRafs.push(cb);
          return pendingRafs.length;
        }),
        cancelAnimationFrame: vi.fn(),
      },
    });
    cleanupDom = dom.cleanup;

    const flush = async () => {
      await act(async () => {
        while (pendingRafs.length > 0) {
          pendingRafs.shift()?.(performance.now());
        }
      });
    };

    const root: Root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(
        React.createElement(
          WalletTestProvider,
          {
            auth: { isCompact: true },
            ui: { tourOpen: true },
            actions: { closeTour: vi.fn() },
          },
          React.createElement(WalletTour),
        ),
      );
    });
    await flush();

    const getCard = () =>
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "wallet-tour-card");

    expect(topTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");
    expect(getCard()?.className).toContain("turq-tour-popover-anchored");
    expect(getCard()?.className).toContain("turq-tour-popover-fallback-bottom");

    // Advance to step 4 (nav-explore in bottom half of viewport)
    for (let i = 0; i < 3; i++) {
      const nextBtn = findElement(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Next"),
      );
      await act(async () => {
        nextBtn?.click();
      });
      await flush();
    }

    expect(bottomTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");
    expect(getCard()?.className).toContain("turq-tour-popover-fallback-top");

    const desc = findElement(
      dom.container,
      (el) => el.getAttribute("id") === "wallet-tour-description",
    );
    expect(desc?.textContent).toContain("verified Stellar apps");
    expect(desc?.textContent).toContain("TurqPulse");
    expect(desc?.textContent).toContain("deposit and withdraw test XLM or USDC");
    expect(desc?.textContent).not.toContain("saved notes");
    expect(desc?.textContent).not.toMatch(/dApps/i);
    expect(desc?.textContent).not.toMatch(/on-chain/i);

    await act(async () => {
      root.unmount();
    });
    expect(bottomTarget.removeAttribute).toHaveBeenCalledWith("data-tour-anchor");
  });

  it("uses declarative CSS Anchor Positioning without scroll/resize listeners or inline spotlight coordinates when supported", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevCss = g.CSS;
    const hadCss = Object.prototype.hasOwnProperty.call(g, "CSS");
    g.CSS = {
      supports: (condition: string) => condition === "position-area: block-end",
    };

    try {
      for (const reducedMotion of [false, true]) {
        const scrollIntoView = vi.fn();
        const stepOneTarget = {
          getBoundingClientRect: vi.fn(() => ({
            top: 900,
            left: 40,
            width: 140,
            height: 44,
            right: 180,
            bottom: 944,
            x: 40,
            y: 900,
            toJSON: () => ({}),
          })),
          scrollIntoView,
          setAttribute: vi.fn(),
          removeAttribute: vi.fn(),
        };
        const stepTwoTarget = {
          getBoundingClientRect: vi.fn(() => ({
            top: 120,
            left: 40,
            width: 160,
            height: 44,
            right: 200,
            bottom: 164,
            x: 40,
            y: 120,
            toJSON: () => ({}),
          })),
          scrollIntoView: vi.fn(),
          setAttribute: vi.fn(),
          removeAttribute: vi.fn(),
        };

        const addEventListener = vi.fn();
        const pendingRafs: FrameRequestCallback[] = [];
        const dom = setupFakeDom({
          querySelectorAll: (selector: string) => {
            if (selector === '[data-tour="action-receive"]') return [stepOneTarget];
            if (selector === '[data-tour="action-faucet"]') return [stepTwoTarget];
            return [];
          },
          windowOverrides: {
            innerHeight: 600,
            innerWidth: 400,
            addEventListener,
            matchMedia: vi.fn((query: string) => ({
              matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
            })),
            requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
              pendingRafs.push(cb);
              return pendingRafs.length;
            }),
            cancelAnimationFrame: vi.fn(),
          },
        });
        cleanupDom = dom.cleanup;

        const flush = async () => {
          await act(async () => {
            while (pendingRafs.length > 0) {
              pendingRafs.shift()?.(performance.now());
            }
          });
        };

        const root: Root = createRoot(dom.container as unknown as Element);
        await act(async () => {
          root.render(
            React.createElement(
              WalletTestProvider,
              {
                auth: { isCompact: reducedMotion },
                ui: { tourOpen: true },
                actions: { closeTour: vi.fn() },
              },
              React.createElement(WalletTour),
            ),
          );
        });
        await flush();

        // Zero scroll or resize listeners attached in anchor-capable browsers.
        const viewportListenerCalls = addEventListener.mock.calls.filter(
          ([type]) => type === "scroll" || type === "resize",
        );
        expect(viewportListenerCalls).toHaveLength(0);

        // Off-screen target scrolled into view once respecting prefers-reduced-motion.
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
        expect(scrollIntoView).toHaveBeenCalledWith({
          block: "center",
          inline: "nearest",
          behavior: reducedMotion ? "instant" : "smooth",
        });

        // Target anchored declaratively via data-tour-anchor="active".
        expect(stepOneTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");

        // Spotlight renders declaratively without inline coordinate styles or top-0/left-0 overrides.
        const spotlight = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "wallet-tour-spotlight",
        );
        expect(spotlight).not.toBeNull();
        expect(spotlight?.classList.contains("turq-tour-spotlight")).toBe(true);
        expect(spotlight?.classList.contains("turq-tour-spotlight-compact")).toBe(reducedMotion);
        expect(spotlight?.classList.contains("top-0")).toBe(false);
        expect(spotlight?.classList.contains("left-0")).toBe(false);
        expect(spotlight?.style.transform).toBeUndefined();
        expect(spotlight?.style.width).toBeUndefined();
        expect(spotlight?.style.height).toBeUndefined();

        // Card uses native anchor class without JS fallback placement classes.
        const card = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "wallet-tour-card",
        );
        expect(card?.className).toContain("turq-tour-popover-anchored");
        expect(card?.className).not.toContain("turq-tour-popover-fallback-top");
        expect(card?.className).not.toContain("turq-tour-popover-fallback-bottom");

        // Step change moves anchor cleanly and still attaches zero scroll/resize listeners.
        const nextBtn = findElement(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.textContent.includes("Next"),
        );
        await act(async () => {
          nextBtn?.click();
        });
        await flush();

        expect(stepOneTarget.removeAttribute).toHaveBeenCalledWith("data-tour-anchor");
        expect(stepTwoTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");
        expect(stepTwoTarget.scrollIntoView).not.toHaveBeenCalled();

        await act(async () => {
          root.unmount();
        });
        expect(stepTwoTarget.removeAttribute).toHaveBeenCalledWith("data-tour-anchor");
        dom.cleanup();
        cleanupDom = null;
      }
    } finally {
      if (hadCss) {
        g.CSS = prevCss;
      } else {
        delete g.CSS;
      }
    }
  });

  it("defines declarative tour spotlight anchoring in a11y.css and omits fallback-top inside @supports (position-area: block-end)", () => {
    const css = readFileSync(resolve(currentDir, "../../styles/a11y.css"), "utf8");
    const supportsStart = css.indexOf("@supports (position-area: block-end)");
    const supportsNotStart = css.indexOf("@supports not (position-area: block-end)");
    expect(supportsStart).toBeGreaterThan(-1);
    expect(supportsNotStart).toBeGreaterThan(supportsStart);

    const anchorBlock = css.slice(supportsStart, supportsNotStart);
    expect(anchorBlock).toContain(".turq-tour-spotlight");
    expect(anchorBlock).toContain("position-anchor: --turq-tour-target;");
    expect(anchorBlock).toContain("anchor(top)");
    expect(anchorBlock).toContain("anchor(right)");
    expect(anchorBlock).toContain("anchor(bottom)");
    expect(anchorBlock).toContain("anchor(left)");
    expect(anchorBlock).toContain(
      "dialog.turq-dialog.turq-tour-popover.turq-tour-popover-anchored",
    );
    expect(anchorBlock).not.toContain(".turq-tour-popover-fallback-top");

    const fallbackBlock = css.slice(supportsNotStart);
    expect(fallbackBlock).toContain(".turq-tour-popover-fallback-top");
    expect(fallbackBlock).toContain(".turq-tour-popover-fallback-bottom");
    expect(css).toContain("dialog.turq-dialog.turq-tour-popover::backdrop");
    expect(css).toContain("dialog.turq-dialog.turq-tour-popover:modal::backdrop");
    expect(css).toContain("background-color: transparent;");
  });

  it("re-measures and anchors the spotlight when pathname changes via PlatformAdapterProvider", async () => {
    let homeMounted = false;
    const receiveTarget = {
      getBoundingClientRect: vi.fn(() => ({
        top: 140,
        left: 32,
        width: 160,
        height: 48,
        right: 192,
        bottom: 188,
        x: 32,
        y: 140,
        toJSON: () => ({}),
      })),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    };

    const pendingRafs: FrameRequestCallback[] = [];
    const dom = setupFakeDom({
      querySelectorAll: (selector: string) =>
        homeMounted && selector === '[data-tour="action-receive"]' ? [receiveTarget] : [],
      windowOverrides: {
        innerHeight: 800,
        innerWidth: 1200,
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          pendingRafs.push(cb);
          return pendingRafs.length;
        }),
        cancelAnimationFrame: vi.fn(),
      },
    });
    cleanupDom = dom.cleanup;

    const flush = async () => {
      await act(async () => {
        while (pendingRafs.length > 0) {
          pendingRafs.shift()?.(performance.now());
        }
      });
    };

    const renderWithPathname = (pathname: string) =>
      React.createElement(
        PlatformAdapterProvider,
        {
          adapter: createMockPlatformAdapter({ navigation: { pathname } }),
        },
        React.createElement(
          WalletTestProvider,
          {
            auth: { isCompact: false },
            ui: { tourOpen: true },
            actions: { closeTour: vi.fn() },
          },
          React.createElement(WalletTour),
        ),
      );

    const root: Root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(renderWithPathname("/explore"));
    });
    await flush();

    const getSpotlight = () =>
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "wallet-tour-spotlight",
      );

    expect(getSpotlight()).toBeNull();
    expect(receiveTarget.setAttribute).not.toHaveBeenCalled();

    // Navigate to "/" where PortfolioView mounts [data-tour="action-receive"].
    homeMounted = true;
    await act(async () => {
      root.render(renderWithPathname("/"));
    });
    await flush();

    expect(getSpotlight()).not.toBeNull();
    expect(getSpotlight()?.style.transform).toBe("translate3d(26px, 134px, 0)");
    expect(receiveTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");

    await act(async () => {
      root.unmount();
    });
    expect(receiveTarget.removeAttribute).toHaveBeenCalledWith("data-tour-anchor");
  });

  it("anchors via MutationObserver when the target mounts asynchronously and disconnects immediately afterward", async () => {
    let targetMounted = false;
    const receiveTarget = {
      getBoundingClientRect: vi.fn(() => ({
        top: 180,
        left: 50,
        width: 120,
        height: 44,
        right: 170,
        bottom: 224,
        x: 50,
        y: 180,
        toJSON: () => ({}),
      })),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    };

    const observerInstances: Array<{
      callback: MutationCallback;
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];

    class MockMutationObserver {
      callback: MutationCallback;
      observe = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);

      constructor(callback: MutationCallback) {
        this.callback = callback;
        observerInstances.push(this);
      }
    }

    const g = globalThis as Record<string, unknown>;
    const hadMutationObserver = Object.prototype.hasOwnProperty.call(g, "MutationObserver");
    const previousMutationObserver = g.MutationObserver;
    g.MutationObserver = MockMutationObserver;

    const pendingRafs: FrameRequestCallback[] = [];
    const dom = setupFakeDom({
      querySelectorAll: (selector: string) =>
        targetMounted && selector === '[data-tour="action-receive"]' ? [receiveTarget] : [],
      windowOverrides: {
        innerHeight: 800,
        innerWidth: 1200,
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          pendingRafs.push(cb);
          return pendingRafs.length;
        }),
        cancelAnimationFrame: vi.fn(),
      },
    });
    cleanupDom = () => {
      dom.cleanup();
      if (hadMutationObserver) {
        g.MutationObserver = previousMutationObserver;
      } else {
        delete g.MutationObserver;
      }
    };

    const flush = async () => {
      await act(async () => {
        while (pendingRafs.length > 0) {
          pendingRafs.shift()?.(performance.now());
        }
      });
    };

    const root: Root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(
        React.createElement(
          WalletTestProvider,
          {
            auth: { isCompact: false },
            ui: { tourOpen: true },
            actions: { closeTour: vi.fn() },
          },
          React.createElement(WalletTour),
        ),
      );
    });
    await flush();

    const getSpotlight = () =>
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "wallet-tour-spotlight",
      );

    expect(getSpotlight()).toBeNull();
    expect(observerInstances).toHaveLength(1);
    const firstObserver = observerInstances[0]!;
    expect(firstObserver.observe).toHaveBeenCalledWith(dom.doc.body, {
      childList: true,
      subtree: true,
    });
    expect(firstObserver.disconnect).not.toHaveBeenCalled();

    // Simulate async mount of [data-tour="action-receive"] triggering DOM mutations.
    targetMounted = true;
    firstObserver.callback([], firstObserver as unknown as MutationObserver);
    await flush();

    expect(getSpotlight()).not.toBeNull();
    expect(getSpotlight()?.style.transform).toBe("translate3d(44px, 174px, 0)");
    expect(receiveTarget.setAttribute).toHaveBeenCalledWith("data-tour-anchor", "active");
    expect(firstObserver.disconnect).toHaveBeenCalledTimes(1);

    // Advance to step 2 whose target never mounts, then unmount to verify observer cleanup.
    const nextBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Next"),
    );
    await act(async () => {
      nextBtn?.click();
    });
    await flush();

    expect(observerInstances).toHaveLength(2);
    const secondObserver = observerInstances[1]!;
    expect(secondObserver.observe).toHaveBeenCalledWith(dom.doc.body, {
      childList: true,
      subtree: true,
    });
    expect(secondObserver.disconnect).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    expect(secondObserver.disconnect).toHaveBeenCalledTimes(1);
  });
});
