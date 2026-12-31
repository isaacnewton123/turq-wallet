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
});
