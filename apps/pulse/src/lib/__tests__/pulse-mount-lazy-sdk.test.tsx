/// <reference types="vite/client" />
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pulseHealthSource from "../pulse-health.ts?raw";
import { DEFAULT_PULSE_CONTRACT_ID } from "../constants";

const pulseChainLoaded = vi.fn();

vi.mock("../pulse-chain", () => {
  pulseChainLoaded();
  throw new Error("pulse-chain must not be dynamically imported on disconnected mount");
});

import App from "../../App";

class FakeNode {
  nodeType: number;
  nodeName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument;
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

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

  addEventListener(type: string, listener: (...args: unknown[]) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (...args: unknown[]) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    if (val) this.appendChild(new FakeText(val, this.ownerDocument));
  }
}

class FakeText extends FakeNode {
  private _text: string;
  constructor(text: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this._text = String(text);
  }
  get nodeValue(): string {
    return this._text;
  }
  set nodeValue(val: string) {
    this._text = String(val);
  }
  override get textContent(): string {
    return this._text;
  }
  override set textContent(val: string) {
    this._text = String(val);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  value = "";

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "disabled") this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  matches(): boolean {
    return false;
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  focus() {}
}

class FakeDocument extends FakeNode {
  body: FakeElement;
  documentElement: FakeElement;
  defaultView: unknown = null;
  activeElement: FakeElement | null = null;

  constructor() {
    super(9, "#document", null as unknown as FakeDocument);
    this.ownerDocument = this;
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }

  createElementNS(_ns: string, tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }

  createTextNode(text: string): FakeText {
    return new FakeText(text, this);
  }

  createComment(text: string): FakeText {
    return new FakeText(text, this);
  }

  querySelector(): null {
    return null;
  }
}

describe("TurqPulse disconnected mount lazy SDK guardrail", () => {
  let root: Root | null = null;

  beforeEach(() => {
    pulseChainLoaded.mockReset();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps pulse-health.ts completely free of Stellar SDK imports", () => {
    expect(pulseHealthSource).not.toContain("@stellar/stellar-sdk");
    expect(pulseHealthSource).not.toContain("stellar-xdr");
    expect(pulseHealthSource).not.toContain("pulse-chain");
  });

  it("fetches relayer health on disconnected mount without dynamically importing pulse-chain", async () => {
    class FakeIFrameElement extends FakeElement {}
    class FakeShadowRoot extends FakeNode {}

    const doc = new FakeDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    const win = {
      document: doc,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeIFrameElement,
      ShadowRoot: FakeShadowRoot,
      Element: FakeElement,
      Node: FakeNode,
      location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      CSS: { supports: () => false },
    };
    doc.defaultView = win;

    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
    vi.stubGlobal("ShadowRoot", FakeShadowRoot);
    vi.stubGlobal("Node", FakeNode);

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(React.createElement(App));
    });

    // Flush microtasks so the mount-time health fetch resolves cleanly.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/v1/health");
    expect(pulseChainLoaded).not.toHaveBeenCalled();
  });
});
