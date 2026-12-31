import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";

export class FakeEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    this.cancelable = Boolean(init?.cancelable);
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopPropagation() {}
}

export class FakeNode {
  nodeType: number;
  nodeName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument;
  private listeners = new Map<string, Set<(ev: FakeEvent) => void>>();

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
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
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
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  contains(node: FakeNode | null): boolean {
    let cur: FakeNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, listener: (ev: FakeEvent) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: FakeEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: FakeEvent): boolean {
    if (!event.target) event.target = this;
    let cur: FakeNode | null = event.target;
    while (cur) {
      event.currentTarget = cur;
      for (const listener of [...(cur.listeners.get(event.type) ?? [])]) {
        listener(event);
      }
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) {
      child.parentNode = null;
    }
    this.childNodes = [];
    if (val) {
      this.appendChild(new FakeText(val, this.ownerDocument));
    }
  }
}

export class FakeText extends FakeNode {
  private _value: string;

  constructor(text: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this._value = String(text);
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

  override get textContent(): string {
    return this._value;
  }

  override set textContent(val: string) {
    this._value = String(val);
  }
}

export class FakeElement extends FakeNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  private styleProps = new Map<string, string>();
  style: Record<string, unknown>;
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  className = "";
  id = "";
  tabIndex = -1;
  hidden = false;
  private classes = new Set<string>();

  classList = {
    contains: (cls: string) => this.classes.has(cls),
    add: (...cls: string[]) => {
      for (const c of cls) this.classes.add(c);
    },
    remove: (...cls: string[]) => {
      for (const c of cls) this.classes.delete(c);
    },
    toggle: (cls: string, force?: boolean) => {
      const next = force ?? !this.classes.has(cls);
      if (next) this.classes.add(cls);
      else this.classes.delete(cls);
      return next;
    },
  };

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.style = {
      getPropertyValue: (prop: string) => this.styleProps.get(prop) ?? "",
      setProperty: (prop: string, val: string) => {
        this.styleProps.set(prop, val);
      },
      removeProperty: (prop: string) => {
        const prev = this.styleProps.get(prop) ?? "";
        this.styleProps.delete(prop);
        return prev;
      },
    };
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
    if (name === "disabled") this.disabled = true;
    if (name === "type") this.type = str;
    if (name === "value") this.value = str;
    if (name === "href") this.href = str;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
    if (name === "disabled") this.disabled = false;
  }

  getAttribute(name: string): string | null {
    if (name === "class") {
      return this.attributes.get("class") ?? (this.className || null);
    }
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  scrollIntoView() {}

  click() {
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeNode) => {
      if (node instanceof FakeElement && predicate(node)) {
        out.push(node);
      }
      for (const child of node.childNodes) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  findFirst(predicate: (el: FakeElement) => boolean): FakeElement | null {
    if (predicate(this)) return this;
    for (const child of this.childNodes) {
      if (child instanceof FakeElement) {
        const found = child.findFirst(predicate);
        if (found) return found;
      }
    }
    return null;
  }
}

export class FakeDocument extends FakeNode {
  documentElement: FakeElement;
  body: FakeElement;
  head: FakeElement;
  defaultView: Record<string, unknown>;
  activeElement: FakeElement | null = null;
  visibilityState: DocumentVisibilityState = "visible";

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

  getElementById(id: string): FakeElement | null {
    return this.body.findAll((el) => el.id === id)[0] ?? null;
  }
}

export interface TestDomEnv {
  doc: FakeDocument;
  win: Record<string, unknown>;
  container: FakeElement;
  root: Root;
  cleanup: () => Promise<void>;
}

export function setupFakeDom(options?: { navigator?: Record<string, unknown> }): TestDomEnv {
  class FakeIFrameElement extends FakeElement {}
  class FakeShadowRoot extends FakeNode {}

  const windowListeners = new Map<string, Set<EventListener>>();

  const win: Record<string, unknown> = {
    Event: FakeEvent,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLFormElement: FakeElement,
    ShadowRoot: FakeShadowRoot,
    Node: FakeNode,
    Element: FakeElement,
    addEventListener(type: string, listener: EventListener) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      windowListeners.get(type)?.delete(listener);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  };

  const doc = new FakeDocument(win);
  win.document = doc;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("Node", FakeNode);
  if (options?.navigator) {
    vi.stubGlobal("navigator", options.navigator);
  }

  const root = createRoot(container as unknown as Element);

  return {
    doc,
    win,
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}
