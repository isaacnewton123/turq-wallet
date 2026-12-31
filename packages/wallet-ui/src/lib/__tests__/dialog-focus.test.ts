import { describe, expect, it, vi } from "vitest";
import {
  attachDialogClosedByFallback,
  findFallbackFocusTarget,
  findFirstFocusableElement,
  hasOpenTopLayerDismissibleOverlay,
  isPointerOutsideRect,
  moveFocusToDialog,
  restoreFocus,
  shouldRestoreDialogFocus,
  type ClosedByFallbackDialogLike,
  type RectBounds,
} from "../dialog-focus";

class MockElement {
  tagName: string;
  attributes = new Map<string, string>();
  children: MockElement[] = [];
  parentElement: MockElement | null = null;
  ownerDocument: MockDocument;
  isConnected = true;
  inert = false;
  disabled = false;
  tabIndex = 0;
  computedStyle: { display: string; visibility: string } = {
    display: "block",
    visibility: "visible",
  };
  focusCalls = 0;

  constructor(tagName: string, doc: MockDocument, attrs: Record<string, string> = {}) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
  }

  appendChild(child: MockElement): MockElement {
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
    if (key === "inert") this.inert = true;
    if (key === "tabindex") this.tabIndex = Number.parseInt(value, 10);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "disabled") this.disabled = false;
    if (key === "inert") this.inert = false;
    if (key === "tabindex") this.tabIndex = 0;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  closest(selector: string): MockElement | null {
    const matches = (el: MockElement) =>
      (selector.includes("[hidden]") && el.hasAttribute("hidden")) ||
      (selector.includes("[inert]") && (el.inert || el.hasAttribute("inert")));
    if (matches(this)) return this;
    let cur: MockElement | null = this.parentElement;
    while (cur) {
      if (matches(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  focus(): void {
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
  }

  querySelectorAll(selector: string): MockElement[] {
    const matchesFocusable = (el: MockElement): boolean => {
      if (el.tagName === "A" || el.tagName === "AREA") return el.hasAttribute("href");
      if (el.tagName === "BUTTON" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") {
        return !el.hasAttribute("disabled");
      }
      if (el.tagName === "INPUT") {
        return !el.hasAttribute("disabled") && el.getAttribute("type") !== "hidden";
      }
      if (el.tagName === "SUMMARY") return true;
      if (el.hasAttribute("tabindex")) return el.getAttribute("tabindex") !== "-1";
      return false;
    };

    const results: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        if (selector.includes("button:not([disabled])") && matchesFocusable(child)) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }
}

class MockDocument {
  documentElement: MockElement;
  body: MockElement;
  activeElement: MockElement | null = null;
  defaultView = {
    getComputedStyle: (el: unknown) => (el as MockElement).computedStyle,
  };

  constructor() {
    this.documentElement = new MockElement("html", this);
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string, attrs: Record<string, string> = {}): MockElement {
    return new MockElement(tag, this, attrs);
  }

  querySelector(selector: string): MockElement | null {
    const find = (
      node: MockElement,
      predicate: (el: MockElement) => boolean,
    ): MockElement | null => {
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
    if (selector === "h1") {
      return find(this.body, (el) => el.tagName === "H1");
    }
    if (selector === "main") {
      return find(this.body, (el) => el.tagName === "MAIN");
    }
    return null;
  }
}

function createMockDialogForClosedBy(rect: RectBounds) {
  const listeners = new Map<string, Set<EventListener>>();
  const close = vi.fn();

  const dialog: ClosedByFallbackDialogLike = {
    getBoundingClientRect: () => rect,
    close,
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  const dispatch = (
    type: string,
    event: { clientX: number; clientY: number; pointerType?: string; button?: number },
  ) => {
    const payload = {
      pointerType: "mouse",
      button: 0,
      ...event,
    } as unknown as Event;
    for (const listener of listeners.get(type) ?? []) {
      listener(payload);
    }
  };

  return { dialog, close, dispatch };
}

describe("dialog focus utilities", () => {
  it("finds first visible enabled focusable element and skips disabled, hidden, inert, or tabindex=-1 controls", () => {
    const doc = new MockDocument();
    const container = doc.createElement("div");

    const disabledBtn = doc.createElement("button", { disabled: "" });
    const hiddenBtn = doc.createElement("button", { hidden: "" });
    const displayNoneBtn = doc.createElement("button");
    displayNoneBtn.computedStyle = { display: "none", visibility: "visible" };
    const inertWrapper = doc.createElement("div", { inert: "" });
    const inertBtn = doc.createElement("button");
    inertWrapper.appendChild(inertBtn);
    const negTabBtn = doc.createElement("button", { tabindex: "-1" });
    const enabledBtn = doc.createElement("button");
    const link = doc.createElement("a", { href: "https://example.com" });

    container.appendChild(disabledBtn);
    container.appendChild(hiddenBtn);
    container.appendChild(displayNoneBtn);
    container.appendChild(inertWrapper);
    container.appendChild(negTabBtn);
    container.appendChild(enabledBtn);
    container.appendChild(link);
    doc.body.appendChild(container);

    expect(findFirstFocusableElement(container as unknown as HTMLElement)).toBe(enabledBtn);

    // When all focusables are disabled or hidden, returns null
    enabledBtn.disabled = true;
    link.computedStyle = { display: "block", visibility: "hidden" };
    expect(findFirstFocusableElement(container as unknown as HTMLElement)).toBeNull();
  });

  it("moves focus to explicit initialFocusEl when visible and enabled, otherwise dialog container with tabindex=-1", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("dialog");
    const closeBtn = doc.createElement("button");
    const disabledBtn = doc.createElement("button", { disabled: "" });
    dialog.appendChild(closeBtn);
    dialog.appendChild(disabledBtn);
    doc.body.appendChild(dialog);

    const target1 = moveFocusToDialog(
      dialog as unknown as HTMLElement,
      closeBtn as unknown as HTMLElement,
    );
    expect(target1).toBe(closeBtn);
    expect(doc.activeElement).toBe(closeBtn);

    const target2 = moveFocusToDialog(
      dialog as unknown as HTMLElement,
      disabledBtn as unknown as HTMLElement,
    );
    expect(target2).toBe(dialog);
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(doc.activeElement).toBe(dialog);
  });

  it("restores focus to trigger when connected, or falls back to main heading when removed", () => {
    const doc = new MockDocument();
    const main = doc.createElement("main");
    const heading = doc.createElement("h1");
    const trigger = doc.createElement("button");
    main.appendChild(heading);
    main.appendChild(trigger);
    doc.body.appendChild(main);

    expect(findFallbackFocusTarget(doc as unknown as Document)).toBe(heading);

    const restored1 = restoreFocus(trigger as unknown as Element, doc as unknown as Document);
    expect(restored1).toBe(trigger);
    expect(doc.activeElement).toBe(trigger);

    // Trigger removed from DOM -> fallback to main h1
    trigger.remove();
    const restored2 = restoreFocus(trigger as unknown as Element, doc as unknown as Document);
    expect(restored2).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(doc.activeElement).toBe(heading);
  });

  it("detects pointer coordinates outside dialog bounds", () => {
    const rect: RectBounds = { top: 100, right: 500, bottom: 400, left: 100 };
    expect(isPointerOutsideRect({ clientX: 50, clientY: 200 }, rect)).toBe(true);
    expect(isPointerOutsideRect({ clientX: 520, clientY: 200 }, rect)).toBe(true);
    expect(isPointerOutsideRect({ clientX: 250, clientY: 50 }, rect)).toBe(true);
    expect(isPointerOutsideRect({ clientX: 250, clientY: 450 }, rect)).toBe(true);
    expect(isPointerOutsideRect({ clientX: 100, clientY: 100 }, rect)).toBe(false);
    expect(isPointerOutsideRect({ clientX: 300, clientY: 250 }, rect)).toBe(false);
  });

  it("closedby fallback closes only when both pointerdown and pointerup occur outside dialog bounds", () => {
    const rect: RectBounds = { top: 100, right: 500, bottom: 400, left: 100 };
    const { dialog, close, dispatch } = createMockDialogForClosedBy(rect);
    const detach = attachDialogClosedByFallback(dialog);

    // Dragging text selection from inside dialog to backdrop must not close
    dispatch("pointerdown", { clientX: 250, clientY: 250 });
    dispatch("pointerup", { clientX: 20, clientY: 20 });
    expect(close).not.toHaveBeenCalled();

    // Dragging from backdrop into dialog must not close
    dispatch("pointerdown", { clientX: 20, clientY: 20 });
    dispatch("pointerup", { clientX: 250, clientY: 250 });
    expect(close).not.toHaveBeenCalled();

    // Right-click on backdrop must not close
    dispatch("pointerdown", { clientX: 20, clientY: 20, button: 2 });
    dispatch("pointerup", { clientX: 20, clientY: 20, button: 2 });
    expect(close).not.toHaveBeenCalled();

    // Clicking inside dialog must not close
    dispatch("pointerdown", { clientX: 200, clientY: 200 });
    dispatch("pointerup", { clientX: 200, clientY: 200 });
    expect(close).not.toHaveBeenCalled();

    // Clicking outside (both pointerdown and pointerup outside) closes the dialog
    dispatch("pointerdown", { clientX: 20, clientY: 20 });
    dispatch("pointerup", { clientX: 25, clientY: 25 });
    expect(close).toHaveBeenCalledTimes(1);

    // After detaching, outside clicks no longer trigger close
    detach();
    dispatch("pointerdown", { clientX: 20, clientY: 20 });
    dispatch("pointerup", { clientX: 20, clientY: 20 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("detects open auto-dismiss popovers and modal dialogs while ignoring unsupported selector errors", () => {
    const fakePopover = {} as Element;
    const fakeModal = {} as Element;

    expect(
      hasOpenTopLayerDismissibleOverlay({
        querySelector: (selector: string) =>
          selector.includes(":popover-open") ? fakePopover : null,
      }),
    ).toBe(true);

    expect(
      hasOpenTopLayerDismissibleOverlay({
        querySelector: (selector: string) => (selector === "dialog:modal" ? fakeModal : null),
      }),
    ).toBe(true);

    expect(
      hasOpenTopLayerDismissibleOverlay({
        querySelector: () => null,
      }),
    ).toBe(false);

    // If :popover-open throws (older browsers / JSDOM), still checks dialog:modal safely
    expect(
      hasOpenTopLayerDismissibleOverlay({
        querySelector: (selector: string) => {
          if (selector.includes(":popover-open")) {
            throw new SyntaxError("Unsupported selector :popover-open");
          }
          return selector === "dialog:modal" ? fakeModal : null;
        },
      }),
    ).toBe(true);

    // If both selectors throw, fails safely without throwing
    expect(
      hasOpenTopLayerDismissibleOverlay({
        querySelector: () => {
          throw new SyntaxError("Unsupported selector");
        },
      }),
    ).toBe(false);

    expect(hasOpenTopLayerDismissibleOverlay(null)).toBe(false);
  });

  it("restores focus only when focus is inside dialog, on body/documentElement, or missing", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("dialog");
    const insideBtn = doc.createElement("button");
    const outsideTrigger = doc.createElement("button");
    dialog.appendChild(insideBtn);
    doc.body.appendChild(outsideTrigger);
    doc.body.appendChild(dialog);

    doc.activeElement = insideBtn;
    expect(
      shouldRestoreDialogFocus(dialog as unknown as HTMLElement, doc as unknown as Document),
    ).toBe(true);

    doc.activeElement = doc.body;
    expect(
      shouldRestoreDialogFocus(dialog as unknown as HTMLElement, doc as unknown as Document),
    ).toBe(true);

    doc.activeElement = doc.documentElement;
    expect(
      shouldRestoreDialogFocus(dialog as unknown as HTMLElement, doc as unknown as Document),
    ).toBe(true);

    doc.activeElement = null;
    expect(
      shouldRestoreDialogFocus(dialog as unknown as HTMLElement, doc as unknown as Document),
    ).toBe(true);

    doc.activeElement = outsideTrigger;
    expect(
      shouldRestoreDialogFocus(dialog as unknown as HTMLElement, doc as unknown as Document),
    ).toBe(false);
  });
});
