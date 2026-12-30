import React, { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  type PlatformServicesContextValue,
} from "@turq/wallet-ui";
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ExtensionRouterProvider, useExtensionRouter } from "@/context/router-context";

class FakeEvent {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
}

class FakeNode {
  nodeType: number;
  nodeName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument;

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
}

class FakeText extends FakeNode {
  private _value: string;
  constructor(value: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this._value = value;
  }
  get nodeValue(): string {
    return this._value;
  }
  set nodeValue(val: string) {
    this._value = String(val);
  }
  get data(): string {
    return this._value;
  }
  set data(val: string) {
    this._value = String(val);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
}

class FakeDocument extends FakeNode {
  documentElement: FakeElement;
  body: FakeElement;
  head: FakeElement;
  defaultView: Record<string, unknown>;

  constructor(win: Record<string, unknown>) {
    super(9, "#document", null as unknown as FakeDocument);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new FakeElement("html", this);
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.head);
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
    const node = new FakeText(text, this);
    node.nodeType = 8;
    node.nodeName = "#comment";
    return node;
  }
}

function setupFakeDom() {
  const win: Record<string, unknown> = {
    Event: FakeEvent,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    Node: FakeNode,
    Element: FakeElement,
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { hash: "#/" },
    history: {
      pushState: (_s: unknown, _t: string, url: string) => {
        (win.location as { hash: string }).hash = url;
      },
      replaceState: (_s: unknown, _t: string, url: string) => {
        (win.location as { hash: string }).hash = url;
      },
    },
  };
  const doc = new FakeDocument(win);
  win.document = doc;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const root: Root = createRoot(container as unknown as Element);
  return {
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

describe("ExtensionPlatformProvider render isolation", () => {
  let env: ReturnType<typeof setupFakeDom>;

  beforeEach(() => {
    env = setupFakeDom();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("keeps PlatformServicesContext referentially stable across extension route transitions without re-rendering service-only consumers", async () => {
    const serviceRefs: PlatformServicesContextValue[] = [];
    let serviceRenders = 0;
    let optionalServiceRenders = 0;
    let navRenders = 0;
    let latestFullPath = "";
    let pushRoute!: (href: string) => void;

    const ServiceOnlyConsumer = memo(function ServiceOnlyConsumer() {
      const ctx = usePlatformServices();
      serviceRefs.push(ctx);
      serviceRenders += 1;
      return React.createElement("span", null, ctx.surface.surface);
    });

    const OptionalServiceConsumer = memo(function OptionalServiceConsumer() {
      const ctx = useOptionalPlatformServices();
      optionalServiceRenders += 1;
      return React.createElement("span", null, String(ctx?.surface.isCompact ?? false));
    });

    const NavConsumer = memo(function NavConsumer() {
      const nav = usePlatformNavigation();
      const router = useExtensionRouter();
      pushRoute = router.push;
      navRenders += 1;
      latestFullPath = nav.fullPath;
      return React.createElement("span", null, nav.fullPath);
    });

    await act(async () => {
      env.root.render(
        <ExtensionRouterProvider>
          <ExtensionPlatformProvider surface="popup">
            <ServiceOnlyConsumer />
            <OptionalServiceConsumer />
            <NavConsumer />
          </ExtensionPlatformProvider>
        </ExtensionRouterProvider>,
      );
    });

    expect(serviceRenders).toBe(1);
    expect(optionalServiceRenders).toBe(1);
    expect(navRenders).toBe(1);
    expect(latestFullPath).toBe("/");

    await act(async () => {
      pushRoute("/send");
    });

    await act(async () => {
      pushRoute("/agents?tab=pending");
    });

    expect(latestFullPath).toBe("/agents?tab=pending");
    expect(navRenders).toBe(3);
    expect(serviceRenders).toBe(1);
    expect(optionalServiceRenders).toBe(1);
    expect(serviceRefs).toHaveLength(1);
    expect(serviceRefs[0]!.surface).toEqual({ surface: "popup", isCompact: true });
  });
});
