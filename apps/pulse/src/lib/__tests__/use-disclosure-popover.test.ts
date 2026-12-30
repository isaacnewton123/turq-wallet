import {
  bindPopoverFallbackPositioning,
  computeAnchoredPopoverPosition,
  hideNativePopover,
  showNativePopover,
  type FallbackPopoverElement,
  type FallbackWindowLike,
  type PopoverRectLike,
} from "@turq/wallet-ui/primitives";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import App from "../../App";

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

describe("Native disclosure popover (pulse)", () => {
  it("renders TurqPulse Connect Wallet trigger and always-mounted popover='auto' region", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-testid="pulse-connect-btn"');
    expect(html).toContain('data-testid="pulse-connect-dropdown"');
    expect(html).toContain('popover="auto"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/popovertarget="[^"]+-popover"/i);
    expect(html).toMatch(/aria-controls="[^"]+-popover"/);
    expect(html).toContain('role="region"');
    expect(html).toMatch(/aria-labelledby="[^"]+-trigger"/);
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain('role="menuitem"');
    expect(html).not.toContain('aria-haspopup="menu"');
    expect(html).not.toContain("z-40");

    const triggerIndex = html.indexOf('data-testid="pulse-connect-btn"');
    const popoverIndex = html.indexOf('data-testid="pulse-connect-dropdown"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);
  });

  it("positions fallback popover below header trigger and clamps to viewport", () => {
    const pos = computeAnchoredPopoverPosition(
      { top: 14, right: 980, bottom: 50, left: 840, width: 140, height: 36 },
      { top: 0, right: 288, bottom: 160, left: 0, width: 288, height: 160 },
      { width: 1024, height: 768 },
    );
    expect(pos).toEqual({ top: 58, left: 692 });
  });

  it("binds beforetoggle, toggle, resize, and scroll in fallback mode and cleans up on close", () => {
    const popover = createFakePopoverElement({
      top: 0,
      right: 288,
      bottom: 160,
      left: 0,
      width: 288,
      height: 160,
    });
    const trigger = {
      getBoundingClientRect: () => ({
        top: 14,
        right: 980,
        bottom: 50,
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
    popover.dispatch("toggle", { newState: "open" });
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(popover.style.top).toBe("58px");
    expect(popover.style.left).toBe("692px");
    expect(win.listenerCount("resize")).toBe(1);
    expect(win.listenerCount("scroll")).toBe(1);

    popover.dispatch("toggle", { newState: "closed" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(win.listenerCount("resize")).toBe(0);
    expect(win.listenerCount("scroll")).toBe(0);
    expect(popover.style.inset).toBe("");

    cleanup();
  });

  it("opens programmatically with showNativePopover and closes with trigger focus restoration", () => {
    const popover = createFakePopoverElement({
      top: 0,
      right: 288,
      bottom: 160,
      left: 0,
      width: 288,
      height: 160,
    });
    const focus = vi.fn();

    showNativePopover(popover);
    expect(popover.showPopover).toHaveBeenCalledTimes(1);

    hideNativePopover(popover, {
      getBoundingClientRect: () => ({ top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 }),
      focus,
    });
    expect(popover.hidePopover).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
