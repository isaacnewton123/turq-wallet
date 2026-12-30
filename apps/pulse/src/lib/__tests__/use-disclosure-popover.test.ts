import {
  bindDisclosurePopoverEvents,
  getDisclosurePopoverProps,
  getDisclosureTriggerProps,
  useDisclosurePopover,
  type DisclosureEventTarget,
} from "@turq/wallet-ui/primitives";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import App from "../../App";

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

function TestConnectPopover({ initialOpen }: { initialOpen: boolean }) {
  const { open, containerRef, triggerProps, popoverProps } = useDisclosurePopover({
    id: "pulse-connect",
    initialOpen,
  });

  return React.createElement(
    "div",
    { ref: containerRef },
    React.createElement("button", triggerProps, "Connect Wallet"),
    open
      ? React.createElement(
          "div",
          popoverProps,
          React.createElement("button", { type: "button" }, "Browser Extension"),
          React.createElement("button", { type: "button" }, "Turq Web Wallet"),
        )
      : null,
  );
}

describe("useDisclosurePopover (pulse)", () => {
  it("exposes matching aria-expanded, aria-controls, role='region', and aria-labelledby attributes", () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(TestConnectPopover, { initialOpen: false }),
    );
    expect(closedHtml).toContain('id="pulse-connect-trigger"');
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).toContain('aria-controls="pulse-connect-popover"');
    expect(closedHtml).not.toContain('id="pulse-connect-popover"');

    const openHtml = renderToStaticMarkup(
      React.createElement(TestConnectPopover, { initialOpen: true }),
    );
    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain('aria-controls="pulse-connect-popover"');
    expect(openHtml).toContain('id="pulse-connect-popover"');
    expect(openHtml).toContain('role="region"');
    expect(openHtml).toContain('aria-labelledby="pulse-connect-trigger"');

    const triggerIndex = openHtml.indexOf('id="pulse-connect-trigger"');
    const popoverIndex = openHtml.indexOf('id="pulse-connect-popover"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);
  });

  it("builds consistent trigger and popover props", () => {
    const onClick = vi.fn();
    const triggerProps = getDisclosureTriggerProps({
      triggerId: "pulse-t-1",
      popoverId: "pulse-p-1",
      open: true,
      onClick,
    });
    const popoverProps = getDisclosurePopoverProps({
      popoverId: "pulse-p-1",
      triggerId: "pulse-t-1",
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
    eventTarget.dispatch("keydown", { key: "ArrowDown", preventDefault });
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

  it("renders TurqPulse Connect Wallet trigger with aria-expanded and aria-controls", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-testid="pulse-connect-btn"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/aria-controls="[^"]+-popover"/);
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain('role="menuitem"');
  });
});
