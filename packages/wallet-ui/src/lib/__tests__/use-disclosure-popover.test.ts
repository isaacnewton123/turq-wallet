import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

const currentDir = dirname(fileURLToPath(import.meta.url));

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
