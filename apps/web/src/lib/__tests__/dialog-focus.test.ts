import { describe, expect, it, vi } from "vitest";
import {
  applyBackgroundInert,
  getFocusableElements,
  handleDialogKeyDown,
  moveFocusToDialog,
  restoreFocus,
} from "@/lib/dialog-focus";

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

  querySelectorAll(): MockElement[] {
    const result: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        const tag = child.tagName;
        const isCandidate =
          (tag === "A" && child.hasAttribute("href")) ||
          (tag === "BUTTON" && !child.disabled && !child.hasAttribute("disabled")) ||
          (tag === "INPUT" &&
            !child.disabled &&
            !child.hasAttribute("disabled") &&
            child.getAttribute("type") !== "hidden") ||
          (child.hasAttribute("tabindex") && child.getAttribute("tabindex") !== "-1");
        if (isCandidate) {
          result.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return result;
  }

  focus(): void {
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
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
    const find = (node: MockElement, predicate: (el: MockElement) => boolean): MockElement | null => {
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

function makeKeyEvent(key: string, options: { shiftKey?: boolean; defaultPrevented?: boolean } = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    key,
    shiftKey: options.shiftKey ?? false,
    defaultPrevented: options.defaultPrevented ?? false,
    preventDefault,
    stopPropagation,
  };
}

describe("dialog focus utilities", () => {
  it("discovers tabbable elements while excluding disabled, hidden, inert, and negative tabindex", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("div", { role: "dialog", tabindex: "-1" });
    doc.body.appendChild(dialog);

    const closeBtn = doc.createElement("button");
    const disabledBtn = doc.createElement("button", { disabled: "" });
    const hiddenBtn = doc.createElement("button", { hidden: "" });
    const invisibleBtn = doc.createElement("button");
    invisibleBtn.computedStyle = { display: "none", visibility: "visible" };
    const negTabBtn = doc.createElement("button", { tabindex: "-1" });
    const inertWrapper = doc.createElement("div", { inert: "" });
    const inertBtn = doc.createElement("button");
    inertWrapper.appendChild(inertBtn);
    const link = doc.createElement("a", { href: "https://stellar.expert" });

    dialog.appendChild(closeBtn);
    dialog.appendChild(disabledBtn);
    dialog.appendChild(hiddenBtn);
    dialog.appendChild(invisibleBtn);
    dialog.appendChild(negTabBtn);
    dialog.appendChild(inertWrapper);
    dialog.appendChild(link);

    const focusables = getFocusableElements(dialog as unknown as HTMLElement);
    expect(focusables).toEqual([closeBtn, link]);
  });

  it("moves initial focus to explicit ref, otherwise dialog container with tabindex=-1", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("div", { role: "dialog" });
    const closeBtn = doc.createElement("button");
    dialog.appendChild(closeBtn);
    doc.body.appendChild(dialog);

    const target1 = moveFocusToDialog(
      dialog as unknown as HTMLElement,
      closeBtn as unknown as HTMLElement,
    );
    expect(target1).toBe(closeBtn);
    expect(doc.activeElement).toBe(closeBtn);

    const target2 = moveFocusToDialog(dialog as unknown as HTMLElement);
    expect(target2).toBe(dialog);
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(doc.activeElement).toBe(dialog);
  });

  it("traps forward Tab and backward Shift+Tab in modal dialogs and handles Escape", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("div", { role: "dialog", tabindex: "-1" });
    const first = doc.createElement("button");
    const middle = doc.createElement("button");
    const last = doc.createElement("a", { href: "https://stellar.expert" });
    dialog.appendChild(first);
    dialog.appendChild(middle);
    dialog.appendChild(last);
    doc.body.appendChild(dialog);

    const onClose = vi.fn();

    // From dialog container -> Tab goes to first
    dialog.focus();
    const tabFromDialog = makeKeyEvent("Tab");
    handleDialogKeyDown(tabFromDialog, dialog as unknown as HTMLElement, {
      modal: true,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(tabFromDialog.preventDefault).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(first);

    // From middle -> Tab is not intercepted
    middle.focus();
    const tabFromMiddle = makeKeyEvent("Tab");
    handleDialogKeyDown(tabFromMiddle, dialog as unknown as HTMLElement, {
      modal: true,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(tabFromMiddle.preventDefault).not.toHaveBeenCalled();

    // From last -> Tab wraps to first
    last.focus();
    const tabFromLast = makeKeyEvent("Tab");
    handleDialogKeyDown(tabFromLast, dialog as unknown as HTMLElement, {
      modal: true,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(tabFromLast.preventDefault).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(first);

    // From first -> Shift+Tab wraps to last
    first.focus();
    const shiftTabFromFirst = makeKeyEvent("Tab", { shiftKey: true });
    handleDialogKeyDown(shiftTabFromFirst, dialog as unknown as HTMLElement, {
      modal: true,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(shiftTabFromFirst.preventDefault).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(last);

    // Escape closes dialog
    const escapeEvt = makeKeyEvent("Escape");
    handleDialogKeyDown(escapeEvt, dialog as unknown as HTMLElement, {
      modal: true,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(escapeEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not trap Tab when modal is false while still supporting Escape", () => {
    const doc = new MockDocument();
    const dialog = doc.createElement("div", { role: "dialog", tabindex: "-1" });
    const btn = doc.createElement("button");
    dialog.appendChild(btn);
    doc.body.appendChild(dialog);
    btn.focus();

    const onClose = vi.fn();
    const tabEvt = makeKeyEvent("Tab");
    handleDialogKeyDown(tabEvt, dialog as unknown as HTMLElement, {
      modal: false,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(tabEvt.preventDefault).not.toHaveBeenCalled();

    const escEvt = makeKeyEvent("Escape");
    handleDialogKeyDown(escEvt, dialog as unknown as HTMLElement, {
      modal: false,
      onClose,
      doc: doc as unknown as Document,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applies inert and aria-hidden to background siblings and reference-counts restoration", () => {
    const doc = new MockDocument();
    const appRoot = doc.createElement("div");
    const preHidden = doc.createElement("div", { "aria-hidden": "true" });
    const scriptEl = doc.createElement("script");
    const portal1 = doc.createElement("div", { "data-turq-dialog-portal": "true" });
    const portal2 = doc.createElement("div", { "data-turq-dialog-portal": "true" });

    doc.body.appendChild(appRoot);
    doc.body.appendChild(preHidden);
    doc.body.appendChild(scriptEl);
    doc.body.appendChild(portal1);

    const release1 = applyBackgroundInert(
      portal1 as unknown as Element,
      doc as unknown as Document,
    );

    expect(appRoot.inert).toBe(true);
    expect(appRoot.hasAttribute("inert")).toBe(true);
    expect(appRoot.getAttribute("aria-hidden")).toBe("true");
    expect(scriptEl.inert).toBe(false);
    expect(portal1.inert).toBe(false);

    // Overlapping second modal (e.g. TokenDetailSheet -> ReceiveModal)
    doc.body.appendChild(portal2);
    const release2 = applyBackgroundInert(
      portal2 as unknown as Element,
      doc as unknown as Document,
    );

    // Releasing first keeps appRoot inert because second modal is still open
    release1();
    expect(appRoot.inert).toBe(true);
    expect(appRoot.getAttribute("aria-hidden")).toBe("true");

    // Releasing second restores exact original state
    release2();
    expect(appRoot.inert).toBe(false);
    expect(appRoot.hasAttribute("inert")).toBe(false);
    expect(appRoot.getAttribute("aria-hidden")).toBeNull();
    // Pre-existing aria-hidden="true" is preserved
    expect(preHidden.getAttribute("aria-hidden")).toBe("true");
  });

  it("restores focus to trigger when connected, or falls back to main heading when removed", () => {
    const doc = new MockDocument();
    const main = doc.createElement("main");
    const heading = doc.createElement("h1");
    const trigger = doc.createElement("button");
    main.appendChild(heading);
    main.appendChild(trigger);
    doc.body.appendChild(main);

    const restored1 = restoreFocus(
      trigger as unknown as Element,
      doc as unknown as Document,
    );
    expect(restored1).toBe(trigger);
    expect(doc.activeElement).toBe(trigger);

    // Trigger removed from DOM -> fallback to main h1
    trigger.remove();
    const restored2 = restoreFocus(
      trigger as unknown as Element,
      doc as unknown as Document,
    );
    expect(restored2).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(doc.activeElement).toBe(heading);
  });
});
