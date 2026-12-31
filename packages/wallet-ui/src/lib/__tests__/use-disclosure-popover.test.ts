import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  bindPopoverFallbackPositioning,
  computeAnchoredPopoverPosition,
  hideNativePopover,
  showNativePopover,
  type FallbackPopoverElement,
  type FallbackWindowLike,
  type PopoverRectLike,
} from "../popover-position";

const currentDir = import.meta.dirname;

function createFakePopoverElement(rect: PopoverRectLike): FallbackPopoverElement & {
  dispatch(type: string, event: Record<string, unknown>): void;
  listenerCount(type: string): number;
  showPopover: ReturnType<typeof vi.fn>;
  hidePopover: ReturnType<typeof vi.fn>;
  setOpen(open: boolean): void;
} {
  const listeners = new Map<string, Set<EventListener>>();
  let isOpen = false;
  return {
    style: {
      position: "",
      inset: "",
      margin: "",
      top: "",
      right: "",
      bottom: "",
      left: "",
    },
    getBoundingClientRect: () => rect,
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    matches(selector: string) {
      return selector === ":popover-open" ? isOpen : false;
    },
    showPopover: vi.fn(() => {
      isOpen = true;
    }),
    hidePopover: vi.fn(() => {
      isOpen = false;
    }),
    setOpen(open: boolean) {
      isOpen = open;
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event as unknown as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function createFakeWindow(
  width: number,
  height: number,
): FallbackWindowLike & {
  dispatch(type: string): void;
  listenerCount(type: string): number;
} {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    innerWidth: width,
    innerHeight: height,
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener({ type } as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function TestNativeDisclosureMenu({ open }: { open: boolean }) {
  return React.createElement(
    "div",
    null,
    React.createElement(
      "button",
      {
        id: "account-menu-trigger",
        type: "button",
        popoverTarget: "account-menu-popover",
        "aria-controls": "account-menu-popover",
        "aria-expanded": open,
        "aria-label": "Account menu",
      },
      "Account",
    ),
    React.createElement(
      "div",
      {
        id: "account-menu-popover",
        popover: "auto",
        role: "region",
        "aria-labelledby": "account-menu-trigger",
      },
      React.createElement("a", { href: "https://example.com" }, "Explorer"),
      React.createElement("button", { type: "button" }, "Copy"),
    ),
  );
}

describe("Native disclosure popover", () => {
  it("renders always-mounted popover='auto' with popovertarget and matching ARIA disclosure attributes", () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(TestNativeDisclosureMenu, { open: false }),
    );
    expect(closedHtml).toContain('id="account-menu-trigger"');
    expect(closedHtml).toMatch(/popovertarget="account-menu-popover"/i);
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).toContain('aria-controls="account-menu-popover"');
    expect(closedHtml).toContain('id="account-menu-popover"');
    expect(closedHtml).toContain('popover="auto"');
    expect(closedHtml).toContain('role="region"');
    expect(closedHtml).toContain('aria-labelledby="account-menu-trigger"');
    expect(closedHtml).not.toContain('aria-haspopup="menu"');
    expect(closedHtml).not.toContain('role="menu"');
    expect(closedHtml).not.toContain('role="menuitem"');

    const triggerIndex = closedHtml.indexOf('id="account-menu-trigger"');
    const popoverIndex = closedHtml.indexOf('id="account-menu-popover"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);

    const openHtml = renderToStaticMarkup(
      React.createElement(TestNativeDisclosureMenu, { open: true }),
    );
    expect(openHtml).toContain('aria-expanded="true"');
  });

  it("computes right-aligned, viewport-clamped fallback positions including bottom flip and 360x600 popup bounds", () => {
    const below = computeAnchoredPopoverPosition(
      { top: 12, right: 340, bottom: 44, left: 220, width: 120, height: 32 },
      { top: 0, right: 256, bottom: 200, left: 0, width: 256, height: 200 },
      { width: 360, height: 600 },
    );
    expect(below).toEqual({ top: 52, left: 84 });

    const flippedAbove = computeAnchoredPopoverPosition(
      { top: 540, right: 340, bottom: 572, left: 220, width: 120, height: 32 },
      { top: 0, right: 256, bottom: 220, left: 0, width: 256, height: 220 },
      { width: 360, height: 600 },
    );
    expect(flippedAbove).toEqual({ top: 312, left: 84 });

    const popupPos = computeAnchoredPopoverPosition(
      { top: 12, right: 346, bottom: 44, left: 226, width: 120, height: 32 },
      { top: 0, right: 256, bottom: 360, left: 0, width: 256, height: 360 },
      { width: 360, height: 600 },
    );
    expect(popupPos).toEqual({ top: 52, left: 90 });
    expect(popupPos.left + 256).toBeLessThanOrEqual(360 - 8);
    expect(popupPos.top + 360).toBeLessThanOrEqual(600 - 8);

    const desktopPos = computeAnchoredPopoverPosition(
      { top: 14, right: 980, bottom: 50, left: 840, width: 140, height: 36 },
      { top: 0, right: 288, bottom: 160, left: 0, width: 288, height: 160 },
      { width: 1024, height: 768 },
    );
    expect(desktopPos).toEqual({ top: 58, left: 692 });
  });

  it("syncs open state on toggle and positions fallback on beforetoggle, resize, and scroll without CSS Anchor Positioning", () => {
    let triggerBottom = 48;
    const popover = createFakePopoverElement({
      top: 0,
      right: 288,
      bottom: 240,
      left: 0,
      width: 288,
      height: 240,
    });
    const trigger = {
      getBoundingClientRect: () => ({
        top: triggerBottom - 36,
        right: 980,
        bottom: triggerBottom,
        left: 840,
        width: 140,
        height: 36,
      }),
    };
    const win = createFakeWindow(1024, 768);
    const onOpenChange = vi.fn();

    const cleanup = bindPopoverFallbackPositioning({
      popover,
      trigger,
      win,
      supportsAnchorPositioning: () => false,
      onOpenChange,
    });

    popover.dispatch("beforetoggle", { newState: "open" });
    expect(popover.style.top).toBe("56px");
    expect(popover.style.left).toBe("692px");

    popover.dispatch("toggle", { newState: "open" });
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(win.listenerCount("resize")).toBe(1);
    expect(win.listenerCount("scroll")).toBe(1);

    triggerBottom = 72;
    win.dispatch("scroll");
    expect(popover.style.top).toBe("80px");

    popover.dispatch("toggle", { newState: "closed" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(win.listenerCount("resize")).toBe(0);
    expect(win.listenerCount("scroll")).toBe(0);
    expect(popover.style.top).toBe("");
    expect(popover.style.inset).toBe("");

    cleanup();
    expect(popover.listenerCount("beforetoggle")).toBe(0);
    expect(popover.listenerCount("toggle")).toBe(0);
  });

  it("skips JS inline positioning when CSS Anchor Positioning is supported", () => {
    const popover = createFakePopoverElement({
      top: 0,
      right: 256,
      bottom: 300,
      left: 0,
      width: 256,
      height: 300,
    });
    const trigger = {
      getBoundingClientRect: () => ({
        top: 12,
        right: 346,
        bottom: 44,
        left: 226,
        width: 120,
        height: 32,
      }),
    };
    const win = createFakeWindow(360, 600);
    const onOpenChange = vi.fn();

    const cleanup = bindPopoverFallbackPositioning({
      popover,
      trigger,
      win,
      supportsAnchorPositioning: () => true,
      onOpenChange,
    });

    popover.dispatch("beforetoggle", { newState: "open" });
    popover.dispatch("toggle", { newState: "open" });
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(popover.style.top).toBe("");
    expect(popover.style.inset).toBe("");
    expect(win.listenerCount("resize")).toBe(0);
    expect(win.listenerCount("scroll")).toBe(0);

    cleanup();
  });

  it("registers passive resize and capture-passive scroll listeners, coalesces bursts via rAF, and cancels pending frames on close or cleanup", () => {
    let triggerBottom = 48;
    const triggerGetRect = vi.fn(() => ({
      top: triggerBottom - 36,
      right: 980,
      bottom: triggerBottom,
      left: 840,
      width: 140,
      height: 36,
    }));
    const popoverGetRect = vi.fn(() => ({
      top: 0,
      right: 288,
      bottom: 240,
      left: 0,
      width: 288,
      height: 240,
    }));

    const popover = createFakePopoverElement({
      top: 0,
      right: 288,
      bottom: 240,
      left: 0,
      width: 288,
      height: 240,
    });
    popover.getBoundingClientRect = popoverGetRect;

    const trigger = { getBoundingClientRect: triggerGetRect };

    const registered: Array<{
      type: string;
      listener: EventListener;
      options?: boolean | AddEventListenerOptions;
    }> = [];
    const pendingRafs = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    });
    const cancelAnimationFrame = vi.fn((id: number) => {
      pendingRafs.delete(id);
    });

    const win: FallbackWindowLike & {
      dispatch(type: string): void;
      flushAnimationFrames(): void;
    } = {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener(type, listener, options) {
        registered.push({ type, listener, options });
      },
      removeEventListener(type, listener) {
        for (let i = registered.length - 1; i >= 0; i--) {
          const entry = registered[i];
          if (entry && entry.type === type && entry.listener === listener) {
            registered.splice(i, 1);
          }
        }
      },
      requestAnimationFrame,
      cancelAnimationFrame,
      dispatch(type) {
        for (const entry of [...registered]) {
          if (entry.type === type) {
            entry.listener({ type } as Event);
          }
        }
      },
      flushAnimationFrames() {
        const callbacks = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of callbacks) {
          cb(performance.now());
        }
      },
    };

    const cleanup = bindPopoverFallbackPositioning({
      popover,
      trigger,
      win,
      supportsAnchorPositioning: () => false,
    });

    // Synchronous positioning on beforetoggle and initial open toggle.
    popover.dispatch("beforetoggle", { newState: "open" });
    expect(popover.style.top).toBe("56px");
    expect(triggerGetRect).toHaveBeenCalledTimes(1);

    popover.dispatch("toggle", { newState: "open" });
    expect(popover.style.top).toBe("56px");
    expect(triggerGetRect).toHaveBeenCalledTimes(2);

    // Passive options on resize and capture + passive options on scroll.
    const resizeEntry = registered.find((r) => r.type === "resize");
    const scrollEntry = registered.find((r) => r.type === "scroll");
    expect(resizeEntry?.options).toEqual({ passive: true });
    expect(scrollEntry?.options).toEqual({ capture: true, passive: true });

    // Flush post-open rAF.
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    win.flushAnimationFrames();
    expect(triggerGetRect).toHaveBeenCalledTimes(3);

    // Rapid burst of scroll and resize events coalesces into a single rAF.
    requestAnimationFrame.mockClear();
    triggerGetRect.mockClear();
    popoverGetRect.mockClear();
    triggerBottom = 92;

    for (let i = 0; i < 6; i++) {
      win.dispatch("scroll");
    }
    for (let i = 0; i < 4; i++) {
      win.dispatch("resize");
    }

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(triggerGetRect).toHaveBeenCalledTimes(0);
    expect(popoverGetRect).toHaveBeenCalledTimes(0);

    win.flushAnimationFrames();
    expect(triggerGetRect).toHaveBeenCalledTimes(1);
    expect(popoverGetRect).toHaveBeenCalledTimes(1);
    expect(popover.style.top).toBe("100px");

    // Closing the popover cancels any pending animation frame and detaches listeners.
    win.dispatch("scroll");
    expect(pendingRafs.size).toBe(1);
    const pendingCloseId = [...pendingRafs.keys()][0]!;

    popover.dispatch("toggle", { newState: "closed" });
    expect(cancelAnimationFrame).toHaveBeenCalledWith(pendingCloseId);
    expect(pendingRafs.size).toBe(0);
    expect(registered).toHaveLength(0);

    // Cleanup/unmount while open cancels any pending animation frame.
    popover.dispatch("toggle", { newState: "open" });
    expect(pendingRafs.size).toBe(1);
    const pendingUnmountId = [...pendingRafs.keys()][0]!;

    cleanup();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(pendingUnmountId);
    expect(pendingRafs.size).toBe(0);
    expect(registered).toHaveLength(0);
  });

  it("supports programmatic showNativePopover and hideNativePopover with trigger focus restoration", () => {
    const popover = createFakePopoverElement({
      top: 0,
      right: 200,
      bottom: 100,
      left: 0,
      width: 200,
      height: 100,
    });
    const focus = vi.fn();
    const trigger = {
      getBoundingClientRect: () => ({
        top: 0,
        right: 100,
        bottom: 32,
        left: 0,
        width: 100,
        height: 32,
      }),
      focus,
    };

    showNativePopover(popover);
    expect(popover.showPopover).toHaveBeenCalledTimes(1);

    hideNativePopover(popover, trigger);
    expect(popover.hidePopover).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("moves focus to first enabled option on programmatic showNativePopover, falls back to popover container, and restores focus cleanly", () => {
    class MockDomElement {
      tagName: string;
      attributes = new Map<string, string>();
      children: MockDomElement[] = [];
      parentElement: MockDomElement | null = null;
      ownerDocument: MockDomDocument;
      isConnected = true;
      disabled = false;
      computedStyle = { display: "block", visibility: "visible" };
      style = {
        position: "",
        inset: "",
        margin: "",
        top: "",
        right: "",
        bottom: "",
        left: "",
      };
      private listeners = new Map<string, Set<EventListener>>();
      private open = false;

      constructor(tagName: string, doc: MockDomDocument, attrs: Record<string, string> = {}) {
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = doc;
        for (const [k, v] of Object.entries(attrs)) {
          this.setAttribute(k, v);
        }
      }

      appendChild(child: MockDomElement): MockDomElement {
        child.parentElement = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
        return child;
      }

      remove(): void {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement = null;
        }
        this.isConnected = false;
      }

      setAttribute(name: string, value: string): void {
        const key = name.toLowerCase();
        this.attributes.set(key, value);
        if (key === "disabled") this.disabled = true;
      }

      getAttribute(name: string): string | null {
        return this.attributes.get(name.toLowerCase()) ?? null;
      }

      hasAttribute(name: string): boolean {
        return this.attributes.has(name.toLowerCase());
      }

      contains(target: unknown): boolean {
        if (target === this) return true;
        return this.children.some((child) => child.contains(target));
      }

      closest(selector: string): MockDomElement | null {
        const matches = (el: MockDomElement) =>
          (selector.includes("[hidden]") && el.hasAttribute("hidden")) ||
          (selector.includes("[inert]") && el.hasAttribute("inert"));
        if (matches(this)) return this;
        let cur = this.parentElement;
        while (cur) {
          if (matches(cur)) return cur;
          cur = cur.parentElement;
        }
        return null;
      }

      querySelectorAll(): MockDomElement[] {
        const results: MockDomElement[] = [];
        const visit = (node: MockDomElement) => {
          for (const child of node.children) {
            if (
              (child.tagName === "BUTTON" && !child.hasAttribute("disabled")) ||
              (child.tagName === "A" && child.hasAttribute("href"))
            ) {
              results.push(child);
            }
            visit(child);
          }
        };
        visit(this);
        return results;
      }

      focus(): void {
        this.ownerDocument.activeElement = this;
      }

      getBoundingClientRect(): PopoverRectLike {
        return { top: 0, right: 288, bottom: 160, left: 0, width: 288, height: 160 };
      }

      addEventListener(type: string, listener: EventListener): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }

      removeEventListener(type: string, listener: EventListener): void {
        this.listeners.get(type)?.delete(listener);
      }

      matches(selector: string): boolean {
        return selector === ":popover-open" ? this.open : false;
      }

      showPopover(): void {
        this.open = true;
      }

      hidePopover(): void {
        this.open = false;
      }

      dispatch(type: string, event: Record<string, unknown>): void {
        for (const listener of [...(this.listeners.get(type) ?? [])]) {
          listener(event as unknown as Event);
        }
      }
    }

    class MockDomDocument {
      documentElement: MockDomElement;
      body: MockDomElement;
      activeElement: MockDomElement | null = null;
      defaultView = {
        getComputedStyle: (el: unknown) => (el as MockDomElement).computedStyle,
      };

      constructor() {
        this.documentElement = new MockDomElement("html", this);
        this.body = new MockDomElement("body", this);
        this.documentElement.appendChild(this.body);
        this.activeElement = this.body;
      }

      querySelector(selector: string): MockDomElement | null {
        const find = (
          node: MockDomElement,
          predicate: (el: MockDomElement) => boolean,
        ): MockDomElement | null => {
          for (const child of node.children) {
            if (predicate(child)) return child;
            const nested = find(child, predicate);
            if (nested) return nested;
          }
          return null;
        };
        if (selector === "main h1") {
          const main = find(this.body, (el) => el.tagName === "MAIN");
          return main ? find(main, (el) => el.tagName === "H1") : null;
        }
        return null;
      }
    }

    const doc = new MockDomDocument();
    const headerTrigger = new MockDomElement("button", doc);
    const popover = new MockDomElement("div", doc);
    const extBtn = new MockDomElement("button", doc, { disabled: "" });
    const webBtn = new MockDomElement("button", doc);
    popover.appendChild(extBtn);
    popover.appendChild(webBtn);

    const main = new MockDomElement("main", doc);
    const heading = new MockDomElement("h1", doc);
    const bodyCta = new MockDomElement("button", doc);
    const outsideBtn = new MockDomElement("button", doc);
    main.appendChild(heading);
    main.appendChild(bodyCta);
    main.appendChild(outsideBtn);

    doc.body.appendChild(headerTrigger);
    doc.body.appendChild(popover);
    doc.body.appendChild(main);

    let trackedInvoker: MockDomElement | null = bodyCta;
    const cleanup = bindPopoverFallbackPositioning({
      popover: popover as unknown as FallbackPopoverElement,
      trigger: headerTrigger,
      supportsAnchorPositioning: () => true,
      onOpenChange: (open) => {
        if (!open) trackedInvoker = null;
      },
      getRestoreFocusTarget: () => trackedInvoker as unknown as Element | null,
    });

    // 1. Programmatic open skips disabled extension button and focuses Web Wallet button
    const focused = showNativePopover(popover as unknown as FallbackPopoverElement, {
      focusOnOpen: true,
    });
    expect(focused).toBe(webBtn);
    expect(doc.activeElement).toBe(webBtn);

    // 2. Closing via Escape (focus dropped to body) restores focus to in-body CTA
    doc.activeElement = doc.body;
    popover.hidePopover();
    popover.dispatch("toggle", { newState: "closed" });
    expect(doc.activeElement).toBe(bodyCta);
    expect(trackedInvoker).toBeNull();

    // 3. Light-dismiss onto another interactive element must not steal focus
    trackedInvoker = bodyCta;
    showNativePopover(popover as unknown as FallbackPopoverElement, { focusOnOpen: true });
    expect(doc.activeElement).toBe(webBtn);
    doc.activeElement = outsideBtn;
    popover.hidePopover();
    popover.dispatch("toggle", { newState: "closed" });
    expect(doc.activeElement).toBe(outsideBtn);

    // 4. Fallback to popover container with tabindex="-1" when no enabled controls exist
    webBtn.disabled = true;
    trackedInvoker = bodyCta;
    const containerFocused = showNativePopover(popover as unknown as FallbackPopoverElement, {
      focusOnOpen: true,
    });
    expect(containerFocused).toBe(popover);
    expect(popover.getAttribute("tabindex")).toBe("-1");
    expect(doc.activeElement).toBe(popover);

    // 5. Programmatic close after invoker unmounts falls back cleanly to main h1
    bodyCta.remove();
    hideNativePopover(popover as unknown as FallbackPopoverElement, bodyCta as unknown as Element);
    expect(doc.activeElement).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");

    cleanup();
  });

  it("ensures AccountMenu uses native popover='auto' and gated CSS Anchor Positioning without custom listeners", () => {
    const source = readFileSync(resolve(currentDir, "../../components/account-menu.tsx"), "utf8");
    expect(source).toContain('popover="auto"');
    expect(source).toContain("popoverTarget={popoverId}");
    expect(source).not.toContain("useDisclosurePopover");
    expect(source).not.toContain("z-50");
    expect(source).not.toContain('role="menu"');
    expect(source).not.toContain('role="menuitem"');
    expect(source).not.toContain('aria-haspopup="menu"');
    expect(source).not.toContain("commandfor");

    const css = readFileSync(resolve(currentDir, "../../styles/a11y.css"), "utf8").replace(
      /\s+/g,
      " ",
    );
    expect(css).toContain("@supports (position-area: block-end)");
    expect(css).toContain("position-area: block-end span-inline-start;");
    expect(css).toContain(
      "position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;",
    );
  });
});
