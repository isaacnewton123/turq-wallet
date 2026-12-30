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
} from "@turq/wallet-ui";

function createFakePopoverElement(rect: PopoverRectLike): FallbackPopoverElement & {
  dispatch(type: string, event: Record<string, unknown>): void;
  listenerCount(type: string): number;
  showPopover: ReturnType<typeof vi.fn>;
  hidePopover: ReturnType<typeof vi.fn>;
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

function TestExtensionNativeMenu({ open }: { open: boolean }) {
  return React.createElement(
    "div",
    null,
    React.createElement(
      "button",
      {
        id: "extension-account-menu-trigger",
        type: "button",
        popoverTarget: "extension-account-menu-popover",
        "aria-controls": "extension-account-menu-popover",
        "aria-expanded": open,
        "aria-label": "Account menu",
      },
      "Account",
    ),
    React.createElement(
      "div",
      {
        id: "extension-account-menu-popover",
        popover: "auto",
        role: "region",
        "aria-labelledby": "extension-account-menu-trigger",
      },
      React.createElement("a", { href: "https://example.com" }, "Explorer"),
      React.createElement("button", { type: "button" }, "Copy"),
    ),
  );
}

describe("Native disclosure popover (extension)", () => {
  it("exposes always-mounted popover='auto' with popovertarget and matching ARIA attributes", () => {
    const html = renderToStaticMarkup(
      React.createElement(TestExtensionNativeMenu, { open: false }),
    );
    expect(html).toContain('id="extension-account-menu-trigger"');
    expect(html).toMatch(/popovertarget="extension-account-menu-popover"/i);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="extension-account-menu-popover"');
    expect(html).toContain('id="extension-account-menu-popover"');
    expect(html).toContain('popover="auto"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="extension-account-menu-trigger"');
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain('role="menuitem"');
    expect(html).not.toContain('aria-haspopup="menu"');

    const triggerIndex = html.indexOf('id="extension-account-menu-trigger"');
    const popoverIndex = html.indexOf('id="extension-account-menu-popover"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);
  });

  it("keeps popup fallback placement within 360x600 extension popup bounds", () => {
    const pos = computeAnchoredPopoverPosition(
      { top: 12, right: 346, bottom: 44, left: 226, width: 120, height: 32 },
      { top: 0, right: 256, bottom: 360, left: 0, width: 256, height: 360 },
      { width: 360, height: 600 },
    );
    expect(pos.top).toBe(52);
    expect(pos.left).toBe(90);
    expect(pos.left + 256).toBeLessThanOrEqual(360 - 8);
    expect(pos.top + 360).toBeLessThanOrEqual(600 - 8);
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

  it("hides popover and restores focus to trigger on action dismissal", () => {
    const popover = createFakePopoverElement({
      top: 0,
      right: 256,
      bottom: 300,
      left: 0,
      width: 256,
      height: 300,
    });
    const focus = vi.fn();
    showNativePopover(popover);
    hideNativePopover(popover, {
      getBoundingClientRect: () => ({ top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 }),
      focus,
    });
    expect(popover.hidePopover).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("ensures extension AccountMenu uses native popover='auto' without useDisclosurePopover or z-50 clipping", () => {
    const source = readFileSync(
      resolve(__dirname, "../../../packages/wallet-ui/src/components/account-menu.tsx"),
      "utf8",
    );
    expect(source).toContain('popover="auto"');
    expect(source).toContain("popoverTarget={popoverId}");
    expect(source).not.toContain("useDisclosurePopover");
    expect(source).not.toContain("z-50");
    expect(source).not.toContain('role="menu"');
    expect(source).not.toContain('role="menuitem"');
    expect(source).not.toContain('aria-haspopup="menu"');
  });
});
