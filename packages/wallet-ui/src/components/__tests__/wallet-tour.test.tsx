import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletTour } from "../wallet-tour";
import { WalletContext, type WalletContextValue } from "../../context/wallet-context";

interface RegisteredListener {
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
}

function createMinimalDomHarness() {
  class FakeNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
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
    addEventListener() {}
    removeEventListener() {}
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
    tabIndex = -1;
    hidden = false;
    classList = { contains: () => false, add: () => {}, remove: () => {} };

    constructor(tagName: string, doc: FakeDocument) {
      super(1, tagName.toUpperCase(), doc);
      this.tagName = tagName.toUpperCase();
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, String(value));
      if (name === "id") this.id = String(value);
      if (name === "class") this.className = String(value);
    }
    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }
    focus() {}
    querySelectorAll() {
      return [];
    }
    contains() {
      return false;
    }
  }

  const getBoundingClientRectSpy = vi.fn(() => ({
    top: 100,
    left: 40,
    width: 240,
    height: 80,
    right: 280,
    bottom: 180,
    x: 40,
    y: 100,
    toJSON: () => ({}),
  }));

  const targetEl = {
    getBoundingClientRect: getBoundingClientRectSpy,
  };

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
    }
    createElement(tag: string) {
      return new FakeElement(tag, this);
    }
    createElementNS(_ns: string, tag: string) {
      return new FakeElement(tag, this);
    }
    createTextNode(val: string) {
      return new FakeText(val, this);
    }
    querySelector() {
      return null;
    }
    querySelectorAll(selector: string) {
      if (selector === '[data-tour="hero-balance"]') {
        return [targetEl];
      }
      return [];
    }
  }

  const doc = new FakeDocument();
  const registered: RegisteredListener[] = [];
  let nextRafId = 1;
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];

  const win = {
    document: doc,
    addEventListener: vi.fn(
      (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        registered.push({ type, listener, options });
      },
    ),
    removeEventListener: vi.fn(),
    requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    }),
    cancelAnimationFrame: vi.fn((id: number) => {
      cancelledRafIds.push(id);
      pendingRafs.delete(id);
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    HTMLElement: FakeElement,
    HTMLIFrameElement: class FakeIFrame extends FakeElement {},
    Node: FakeNode,
  };
  doc.defaultView = win;

  const dispatchWindowEvent = (type: string) => {
    for (const entry of registered) {
      if (entry.type !== type) continue;
      if (typeof entry.options === "object" && entry.options?.signal?.aborted) continue;
      if (typeof entry.listener === "function") {
        entry.listener({ type } as Event);
      } else {
        entry.listener.handleEvent({ type } as Event);
      }
    }
  };

  const flushAnimationFrames = () => {
    const callbacks = [...pendingRafs.entries()];
    pendingRafs.clear();
    for (const [, cb] of callbacks) {
      cb(performance.now());
    }
  };

  return {
    doc,
    win,
    registered,
    pendingRafs,
    cancelledRafIds,
    getBoundingClientRectSpy,
    dispatchWindowEvent,
    flushAnimationFrames,
  };
}

describe("WalletTourOverlay scroll/resize lifecycle guards", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  });

  it("registers passive signal-bound scroll/resize listeners, coalesces rapid events into one RAF per frame, and cleans up on unmount", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const harness = createMinimalDomHarness();
    vi.stubGlobal("window", harness.win);
    vi.stubGlobal("document", harness.doc);
    vi.stubGlobal("HTMLElement", harness.win.HTMLElement);
    vi.stubGlobal("HTMLIFrameElement", harness.win.HTMLIFrameElement);
    vi.stubGlobal("Node", harness.win.Node);

    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(container);
    const root: Root = createRoot(container as unknown as Element);

    const mockContext = {
      isCompact: false,
      tourOpen: true,
      closeTour: vi.fn(),
    } as unknown as WalletContextValue;

    await act(async () => {
      root.render(
        React.createElement(
          WalletContext.Provider,
          { value: mockContext },
          React.createElement(WalletTour),
        ),
      );
    });

    const resizeEntry = harness.registered.find((r) => r.type === "resize");
    const scrollEntry = harness.registered.find((r) => r.type === "scroll");

    expect(resizeEntry).toBeDefined();
    expect(scrollEntry).toBeDefined();

    const resizeOpts = resizeEntry?.options as AddEventListenerOptions;
    const scrollOpts = scrollEntry?.options as AddEventListenerOptions;

    expect(resizeOpts.passive).toBe(true);
    expect(resizeOpts.signal).toBeInstanceOf(AbortSignal);
    expect(resizeOpts.signal?.aborted).toBe(false);

    expect(scrollOpts.passive).toBe(true);
    expect(scrollOpts.capture).toBe(true);
    expect(scrollOpts.signal).toBeInstanceOf(AbortSignal);
    expect(scrollOpts.signal).toBe(resizeOpts.signal);

    // Flush the initial measurement scheduled on mount.
    expect(harness.win.requestAnimationFrame).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.flushAnimationFrames();
    });
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(1);

    // Fire 10 rapid scroll + resize events before the next animation frame.
    harness.win.requestAnimationFrame.mockClear();
    harness.getBoundingClientRectSpy.mockClear();
    for (let i = 0; i < 6; i++) {
      harness.dispatchWindowEvent("scroll");
    }
    for (let i = 0; i < 4; i++) {
      harness.dispatchWindowEvent("resize");
    }

    // Must schedule only 1 RAF callback and perform 0 synchronous measurements during scroll.
    expect(harness.win.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      harness.flushAnimationFrames();
    });
    expect(harness.getBoundingClientRectSpy).toHaveBeenCalledTimes(1);

    // Schedule one more frame and unmount before it fires to verify cleanup.
    harness.dispatchWindowEvent("scroll");
    expect(harness.pendingRafs.size).toBe(1);

    await act(async () => {
      root.unmount();
    });

    expect(scrollOpts.signal?.aborted).toBe(true);
    expect(harness.win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(harness.pendingRafs.size).toBe(0);
  });
});
