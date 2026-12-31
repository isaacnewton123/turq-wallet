import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessibleDialog } from "../../components/accessible-dialog";

function createDialogDomHarness() {
  class FakeNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    listeners = new Map<string, Set<EventListener>>();

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get isConnected(): boolean {
      if ((this as FakeNode) === this.ownerDocument) return true;
      let cur = this.parentNode;
      while (cur) {
        if (cur === this.ownerDocument) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }
    get lastChild(): FakeNode | null {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    appendChild<T extends FakeNode>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild<T extends FakeNode>(child: T): T {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    insertBefore<T extends FakeNode>(newNode: T, refNode: FakeNode | null): T {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      return newNode;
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
    dispatchEvent(event: Event): boolean {
      for (const listener of [...(this.listeners.get(event.type) ?? [])]) {
        listener(event);
      }
      return !event.defaultPrevented;
    }
    contains(target: unknown): boolean {
      if (target === this) return true;
      for (const child of this.childNodes) {
        if (child.contains(target)) return true;
      }
      return false;
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(val: string) {
      for (const c of [...this.childNodes]) c.parentNode = null;
      this.childNodes = [];
      if (val) this.appendChild(new FakeText(val, this.ownerDocument));
    }
  }

  class FakeText extends FakeNode {
    private _val: string;
    constructor(val: string, doc: FakeDocument) {
      super(3, "#text", doc);
      this._val = val;
    }
    get nodeValue() {
      return this._val;
    }
    set nodeValue(v: string) {
      this._val = String(v);
    }
    get data() {
      return this._val;
    }
    set data(v: string) {
      this._val = String(v);
    }
    override get textContent() {
      return this._val;
    }
    override set textContent(v: string) {
      this._val = String(v);
    }
  }

  class FakeElement extends FakeNode {
    tagName: string;
    namespaceURI = "http://www.w3.org/1999/xhtml";
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    className = "";
    id = "";
    tabIndex = 0;
    hidden = false;
    disabled = false;
    open = false;
    isModal = false;
    popoverOpen = false;
    classList = { contains: () => false, add: () => {}, remove: () => {} };

    constructor(tagName: string, doc: FakeDocument) {
      super(1, tagName.toUpperCase(), doc);
      this.tagName = tagName.toUpperCase();
    }

    setAttribute(name: string, value: string): void {
      const key = name.toLowerCase();
      this.attributes.set(key, String(value));
      if (key === "id") this.id = String(value);
      if (key === "class") this.className = String(value);
      if (key === "tabindex") this.tabIndex = Number.parseInt(value, 10);
      if (key === "disabled") this.disabled = true;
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
    }
    closest(): null {
      return null;
    }
    focus(): void {
      this.ownerDocument.activeElement = this;
    }
    matches(selector: string): boolean {
      if (selector === ":popover-open") {
        return this.popoverOpen;
      }
      return false;
    }
    showModal(): void {
      this.open = true;
      this.isModal = true;
      this.ownerDocument.activeElement = this;
    }
    close(): void {
      if (!this.open) return;
      this.open = false;
      this.isModal = false;
      // Match HTML Living Standard: dialog.close() queues an async task to fire `close`.
      queueMicrotask(() => {
        this.dispatchEvent({ type: "close", defaultPrevented: false } as Event);
      });
    }
    showPopover(): void {
      this.popoverOpen = true;
    }
    hidePopover(): void {
      this.popoverOpen = false;
    }
    getBoundingClientRect() {
      return { top: 100, left: 100, right: 400, bottom: 300, width: 300, height: 200 };
    }
    querySelectorAll() {
      return [];
    }
  }

  class FakeDocument extends FakeNode {
    body: FakeElement;
    documentElement: FakeElement;
    activeElement: FakeElement | null = null;
    defaultView: unknown = null;

    constructor() {
      super(9, "#document", null as unknown as FakeDocument);
      this.ownerDocument = this;
      this.documentElement = new FakeElement("html", this);
      this.body = new FakeElement("body", this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }

    createElement(tag: string): FakeElement {
      return new FakeElement(tag, this);
    }
    createElementNS(_ns: string, tag: string): FakeElement {
      return new FakeElement(tag, this);
    }
    createTextNode(val: string): FakeText {
      return new FakeText(val, this);
    }
    private findFirst(node: FakeNode, predicate: (el: FakeElement) => boolean): FakeElement | null {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (predicate(child)) return child;
        }
        const nested = this.findFirst(child, predicate);
        if (nested) return nested;
      }
      return null;
    }
    querySelector(selector: string): FakeElement | null {
      if (selector === '[popover="auto"]:popover-open, [popover=""]:popover-open') {
        return this.findFirst(
          this.body,
          (el) =>
            el.popoverOpen &&
            (el.getAttribute("popover") === "auto" || el.getAttribute("popover") === ""),
        );
      }
      if (selector === "dialog:modal") {
        return this.findFirst(this.body, (el) => el.tagName === "DIALOG" && el.isModal && el.open);
      }
      if (selector === "main h1") {
        const main = this.findFirst(this.body, (el) => el.tagName === "MAIN");
        return main ? this.findFirst(main, (el) => el.tagName === "H1") : null;
      }
      if (selector === "h1") {
        return this.findFirst(this.body, (el) => el.tagName === "H1");
      }
      if (selector === "main") {
        return this.findFirst(this.body, (el) => el.tagName === "MAIN");
      }
      if (selector === "dialog") {
        return this.findFirst(this.body, (el) => el.tagName === "DIALOG");
      }
      return null;
    }
  }

  const doc = new FakeDocument();
  const win = {
    document: doc,
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    HTMLElement: FakeElement,
    HTMLIFrameElement: class FakeIFrame extends FakeElement {},
    Node: FakeNode,
  };
  doc.defaultView = win;

  return { doc, win, FakeElement };
}

function createEscapeEvent() {
  const preventDefault = vi.fn(() => {
    event.defaultPrevented = true;
  });
  const stopPropagation = vi.fn();
  const event = {
    type: "keydown",
    key: "Escape",
    defaultPrevented: false,
    preventDefault,
    stopPropagation,
  };
  return { event: event as unknown as KeyboardEvent, preventDefault, stopPropagation };
}

describe("useDialogFocus lifecycle and Escape layering", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  });

  it("ignores stale async close events in React 19 StrictMode and closes on genuine native close", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const harness = createDialogDomHarness();
    vi.stubGlobal("window", harness.win);
    vi.stubGlobal("document", harness.doc);
    vi.stubGlobal("HTMLElement", harness.win.HTMLElement);
    vi.stubGlobal("HTMLIFrameElement", harness.win.HTMLIFrameElement);
    vi.stubGlobal("Node", harness.win.Node);

    const trigger = harness.doc.createElement("button");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(trigger);
    harness.doc.body.appendChild(container);
    trigger.focus();

    const onClose = vi.fn();
    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <StrictMode>
          <AccessibleDialog
            modal={true}
            onClose={onClose}
            ariaLabel="Receive tokens"
            testId="receive-modal"
          >
            <button type="button">Close</button>
          </AccessibleDialog>
        </StrictMode>,
      );
      // Flush microtasks so the queued async `close` event from StrictMode's cleanup fires.
      await Promise.resolve();
    });

    const dialogEl = harness.doc.querySelector("dialog");
    expect(dialogEl).not.toBeNull();
    expect(dialogEl?.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Simulate a genuine native close (e.g. Escape or backdrop click sets open=false and fires close).
    await act(async () => {
      dialogEl?.close();
      await Promise.resolve();
    });

    expect(dialogEl?.open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(trigger);
  });

  it("yields Escape to open popover='auto' and dialog:modal overlays before dismissing non-modal dialogs", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const harness = createDialogDomHarness();
    vi.stubGlobal("window", harness.win);
    vi.stubGlobal("document", harness.doc);
    vi.stubGlobal("HTMLElement", harness.win.HTMLElement);
    vi.stubGlobal("HTMLIFrameElement", harness.win.HTMLIFrameElement);
    vi.stubGlobal("Node", harness.win.Node);

    const accountMenuTrigger = harness.doc.createElement("button");
    const accountMenuPopover = harness.doc.createElement("div");
    accountMenuPopover.setAttribute("popover", "auto");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(accountMenuTrigger);
    harness.doc.body.appendChild(accountMenuPopover);
    harness.doc.body.appendChild(container);

    const onCloseTour = vi.fn();
    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <AccessibleDialog modal={false} onClose={onCloseTour} ariaLabel="Wallet tour">
          <button type="button">Next</button>
        </AccessibleDialog>,
      );
    });

    // Open AccountMenu popover="auto" while WalletTour is open.
    accountMenuPopover.showPopover();
    accountMenuPopover.focus();

    const firstEscape = createEscapeEvent();
    harness.doc.dispatchEvent(firstEscape.event);

    expect(firstEscape.preventDefault).not.toHaveBeenCalled();
    expect(firstEscape.stopPropagation).not.toHaveBeenCalled();
    expect(onCloseTour).not.toHaveBeenCalled();

    // Native browser light-dismiss closes AccountMenu and returns focus to accountMenuTrigger.
    accountMenuPopover.hidePopover();
    accountMenuTrigger.focus();

    // Also verify yielding when a modal dialog is open.
    const modalDialog = harness.doc.createElement("dialog");
    harness.doc.body.appendChild(modalDialog);
    modalDialog.showModal();

    const modalEscape = createEscapeEvent();
    harness.doc.dispatchEvent(modalEscape.event);
    expect(modalEscape.preventDefault).not.toHaveBeenCalled();
    expect(modalEscape.stopPropagation).not.toHaveBeenCalled();
    expect(onCloseTour).not.toHaveBeenCalled();

    modalDialog.open = false;
    modalDialog.isModal = false;
    accountMenuTrigger.focus();

    // Pressing Escape now that no auto-dismiss popover or modal is open dismisses WalletTour.
    const secondEscape = createEscapeEvent();
    harness.doc.dispatchEvent(secondEscape.event);

    expect(secondEscape.preventDefault).toHaveBeenCalledTimes(1);
    expect(secondEscape.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCloseTour).toHaveBeenCalledTimes(1);

    // Unmounting WalletTour while focus is on accountMenuTrigger preserves focus there.
    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(accountMenuTrigger);
  });

  it("restores focus to previous trigger when non-modal dialog unmounts with focus inside it", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const harness = createDialogDomHarness();
    vi.stubGlobal("window", harness.win);
    vi.stubGlobal("document", harness.doc);
    vi.stubGlobal("HTMLElement", harness.win.HTMLElement);
    vi.stubGlobal("HTMLIFrameElement", harness.win.HTMLIFrameElement);
    vi.stubGlobal("Node", harness.win.Node);

    const trigger = harness.doc.createElement("button");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(trigger);
    harness.doc.body.appendChild(container);
    trigger.focus();

    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <AccessibleDialog modal={false} onClose={vi.fn()} ariaLabel="Wallet tour">
          <button type="button">Next</button>
        </AccessibleDialog>,
      );
    });

    const dialogEl = harness.doc.querySelector("dialog");
    expect(harness.doc.activeElement).toBe(dialogEl);

    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(trigger);
  });
});
