import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  bindDisclosurePopoverEvents,
  getDisclosurePopoverProps,
  getDisclosureTriggerProps,
  useDisclosurePopover,
  type DisclosureEventTarget,
} from "@turq/wallet-ui";

function createFakeEventTarget(): DisclosureEventTarget & {
  dispatch(type: string, event: Record<string, unknown>): void;
  listenerCount(type: string): number;
} {
  const listeners = new Map<string, Set<EventListener>>();
  return {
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

function TestDisclosureMenu({ initialOpen }: { initialOpen: boolean }) {
  const { open, containerRef, triggerProps, popoverProps } = useDisclosurePopover({
    id: "extension-account-menu",
    initialOpen,
  });

  return React.createElement(
    "div",
    { ref: containerRef },
    React.createElement("button", { ...triggerProps, "aria-label": "Account menu" }, "Account"),
    open
      ? React.createElement(
          "div",
          popoverProps,
          React.createElement("a", { href: "https://example.com" }, "Explorer"),
          React.createElement("button", { type: "button" }, "Copy"),
        )
      : null,
  );
}

describe("useDisclosurePopover (extension)", () => {
  it("exposes matching aria-expanded, aria-controls, role='region', and aria-labelledby attributes", () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(TestDisclosureMenu, { initialOpen: false }),
    );
    expect(closedHtml).toContain('id="extension-account-menu-trigger"');
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).toContain('aria-controls="extension-account-menu-popover"');
    expect(closedHtml).not.toContain('id="extension-account-menu-popover"');
    expect(closedHtml).not.toContain('aria-haspopup="menu"');

    const openHtml = renderToStaticMarkup(
      React.createElement(TestDisclosureMenu, { initialOpen: true }),
    );
    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain('aria-controls="extension-account-menu-popover"');
    expect(openHtml).toContain('id="extension-account-menu-popover"');
    expect(openHtml).toContain('role="region"');
    expect(openHtml).toContain('aria-labelledby="extension-account-menu-trigger"');
    expect(openHtml).not.toContain('role="menu"');
    expect(openHtml).not.toContain('role="menuitem"');

    const triggerIndex = openHtml.indexOf('id="extension-account-menu-trigger"');
    const popoverIndex = openHtml.indexOf('id="extension-account-menu-popover"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);
  });

  it("builds consistent trigger and popover props", () => {
    const onClick = vi.fn();
    const triggerProps = getDisclosureTriggerProps({
      triggerId: "ext-t-1",
      popoverId: "ext-p-1",
      open: true,
      onClick,
    });
    const popoverProps = getDisclosurePopoverProps({
      popoverId: "ext-p-1",
      triggerId: "ext-t-1",
    });

    expect(triggerProps["aria-expanded"]).toBe(true);
    expect(triggerProps["aria-controls"]).toBe(popoverProps.id);
    expect(popoverProps.role).toBe("region");
    expect(popoverProps["aria-labelledby"]).toBe(triggerProps.id);
  });

  it("dismisses on Escape, prevents default, and restores focus to trigger", () => {
    const eventTarget = createFakeEventTarget();
    const triggerFocus = vi.fn();
    let open = true;

    const cleanup = bindDisclosurePopoverEvents({
      eventTarget,
      container: { contains: () => true },
      onEscape: () => {
        open = false;
        triggerFocus();
      },
      onOutsidePointerDown: () => {
        open = false;
      },
    });

    const preventDefault = vi.fn();
    eventTarget.dispatch("keydown", { key: "Enter", preventDefault });
    expect(open).toBe(true);
    expect(triggerFocus).not.toHaveBeenCalled();

    eventTarget.dispatch("keydown", { key: "Escape", preventDefault });
    expect(open).toBe(false);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(triggerFocus).toHaveBeenCalledTimes(1);

    cleanup();
    expect(eventTarget.listenerCount("keydown")).toBe(0);
    expect(eventTarget.listenerCount("pointerdown")).toBe(0);
    expect(eventTarget.listenerCount("mousedown")).toBe(0);
  });

  it("dismisses on outside click without trapping focus and ignores inside clicks", () => {
    const eventTarget = createFakeEventTarget();
    const insideNode = {} as Node;
    const outsideNode = {} as Node;
    const triggerFocus = vi.fn();
    const onOutside = vi.fn();

    const cleanup = bindDisclosurePopoverEvents({
      eventTarget,
      container: { contains: (node) => node === insideNode },
      onEscape: () => {
        triggerFocus();
      },
      onOutsidePointerDown: onOutside,
    });

    eventTarget.dispatch("pointerdown", { target: insideNode });
    eventTarget.dispatch("mousedown", { target: insideNode });
    expect(onOutside).not.toHaveBeenCalled();
    expect(triggerFocus).not.toHaveBeenCalled();

    eventTarget.dispatch("pointerdown", { target: outsideNode });
    expect(onOutside).toHaveBeenCalledTimes(1);
    expect(triggerFocus).not.toHaveBeenCalled();

    eventTarget.dispatch("mousedown", { target: outsideNode });
    expect(onOutside).toHaveBeenCalledTimes(2);
    expect(triggerFocus).not.toHaveBeenCalled();

    cleanup();
  });

  it("ensures extension AccountMenu removes invalid ARIA menu roles and uses useDisclosurePopover", () => {
    const source = readFileSync(
      resolve(__dirname, "../../../packages/wallet-ui/src/components/account-menu.tsx"),
      "utf8",
    );
    expect(source).toContain("useDisclosurePopover");
    expect(source).not.toContain('role="menu"');
    expect(source).not.toContain('role="menuitem"');
    expect(source).not.toContain('aria-haspopup="menu"');
  });
});
