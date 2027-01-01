/**
 * Shared minimal Node DOM shim for React 19 component tests running in Vitest's
 * `node` environment across `@turq/wallet-ui`, `apps/web`, `apps/extension`,
 * and `apps/pulse`.
 *
 * Intentionally avoids importing `vitest`, `react`, or `react-dom` so it stays
 * compatible across packages using different Vitest / React patch versions.
 */

export interface FakeEventInit {
  bubbles?: boolean;
  cancelable?: boolean;
}

export type FakeEventListener = (ev: FakeEvent) => void;

export class FakeEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;

  constructor(type: string, init?: FakeEventInit) {
    this.type = type;
    this.bubbles = init?.bubbles ?? true;
    this.cancelable = init?.cancelable ?? true;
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
  protected listeners = new Map<string, Set<FakeEventListener>>();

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

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) {
      child.parentNode = null;
    }
    this.childNodes = [];
    if (val) {
      this.appendChild(this.ownerDocument.createTextNode(val));
    }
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

  addEventListener(type: string, listener: FakeEventListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: FakeEventListener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: FakeEvent): boolean {
    if (!event.target) {
      event.target = this;
    }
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
}

export class FakeText extends FakeNode {
  private _value: string;

  constructor(value: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this._value = String(value);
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
  style: Record<string, string> = {};
  focused = false;
  open = false;
  isModal = false;
  popoverOpen = false;
  tabIndex = -1;
  hidden = false;
  private _value = "";
  private _checked = false;

  classList = {
    contains: (cls: string): boolean => this.getClassTokens().includes(cls),
    add: (...cls: string[]) => {
      const tokens = this.getClassTokens();
      for (const c of cls) {
        if (c && !tokens.includes(c)) {
          tokens.push(c);
        }
      }
      this.className = tokens.join(" ");
    },
    remove: (...cls: string[]) => {
      const removeSet = new Set(cls);
      this.className = this.getClassTokens()
        .filter((item) => !removeSet.has(item))
        .join(" ");
    },
    toggle: (cls: string, force?: boolean): boolean => {
      const has = this.classList.contains(cls);
      const next = force ?? !has;
      if (next) {
        this.classList.add(cls);
      } else {
        this.classList.remove(cls);
      }
      return next;
    },
  };

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  private getClassTokens(): string[] {
    return this.className.split(/\s+/).filter(Boolean);
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(val: string) {
    this.attributes.set("id", String(val));
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    if (val) {
      this.attributes.set("class", String(val));
    } else {
      this.attributes.delete("class");
    }
  }

  get type(): string {
    return this.attributes.get("type") ?? "";
  }

  set type(val: string) {
    this.attributes.set("type", String(val));
  }

  get name(): string {
    return this.attributes.get("name") ?? "";
  }

  set name(val: string) {
    this.attributes.set("name", String(val));
  }

  get href(): string {
    return this.attributes.get("href") ?? "";
  }

  set href(val: string) {
    this.attributes.set("href", String(val));
  }

  get value(): string {
    return this._value;
  }

  set value(val: string) {
    this._value = String(val);
  }

  get checked(): boolean {
    return this._checked;
  }

  set checked(val: boolean) {
    this._checked = Boolean(val);
  }

  get disabled(): boolean {
    return this.attributes.has("disabled");
  }

  set disabled(val: boolean) {
    if (val) {
      this.attributes.set("disabled", "");
    } else {
      this.attributes.delete("disabled");
    }
  }

  setAttribute(name: string, value: string) {
    const key = name.toLowerCase();
    const str = String(value);
    this.attributes.set(key, str);
    if (key === "value") {
      this._value = str;
    }
    if (key === "tabindex") {
      const parsed = Number.parseInt(str, 10);
      if (!Number.isNaN(parsed)) {
        this.tabIndex = parsed;
      }
    }
  }

  removeAttribute(name: string) {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "tabindex") {
      this.tabIndex = -1;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  focus() {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  blur() {
    this.focused = false;
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  scrollIntoView() {}

  click() {
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
  }

  showModal() {
    this.open = true;
    this.isModal = true;
    this.ownerDocument.activeElement = this;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.isModal = false;
    // Match HTML Living Standard: dialog.close() queues an async task to fire `close`.
    queueMicrotask(() => {
      this.dispatchEvent(new FakeEvent("close", { bubbles: false, cancelable: false }));
    });
  }

  showPopover() {
    this.popoverOpen = true;
  }

  hidePopover() {
    this.popoverOpen = false;
  }

  matches(selector: string): boolean {
    if (selector === ":popover-open") {
      return this.popoverOpen;
    }
    return false;
  }

  closest(_selector: string): FakeElement | null {
    void _selector;
    return null;
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  querySelector(_selector: string): FakeElement | null {
    void _selector;
    return null;
  }

  querySelectorAll(_selector: string): unknown[] {
    void _selector;
    return [];
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    return findElements(this, predicate);
  }
}

export class FakeIFrameElement extends FakeElement {}

export class FakeShadowRoot extends FakeNode {}

export interface FakeDocumentOptions {
  querySelectorAll?: (selector: string) => unknown[];
}

export class FakeDocument extends FakeNode {
  documentElement: FakeElement;
  head: FakeElement;
  body: FakeElement;
  defaultView: Record<string, unknown> | null = null;
  activeElement: FakeElement | null = null;
  visibilityState: DocumentVisibilityState = "visible";
  referrer = "";
  private customQuerySelectorAll?: (selector: string) => unknown[];

  constructor(win?: Record<string, unknown>, options?: FakeDocumentOptions) {
    super(9, "#document", null as unknown as FakeDocument);
    this.ownerDocument = this;
    this.defaultView = win ?? null;
    this.customQuerySelectorAll = options?.querySelectorAll;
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

  querySelector(selector: string): unknown {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): unknown[] {
    if (this.customQuerySelectorAll) {
      return this.customQuerySelectorAll(selector);
    }
    return [];
  }
}

export function findElements(
  root: FakeNode,
  predicate: (el: FakeElement) => boolean,
): FakeElement[] {
  const results: FakeElement[] = [];
  const walk = (node: FakeNode) => {
    if (node instanceof FakeElement && predicate(node)) {
      results.push(node);
    }
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  walk(root);
  return results;
}

export function findElement(
  root: FakeNode,
  predicate: (el: FakeElement) => boolean,
): FakeElement | null {
  return findElements(root, predicate)[0] ?? null;
}

export function findByTestId(root: FakeNode, testId: string): FakeElement | null {
  return findElement(root, (el) => el.getAttribute("data-testid") === testId);
}

export function findParentForm(el: FakeNode | null): FakeElement | null {
  let cur = el;
  while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
    cur = cur.parentNode;
  }
  return cur instanceof FakeElement ? cur : null;
}

export function getReactProps<T = Record<string, unknown>>(el: FakeNode | null): T {
  if (!el) {
    throw new Error("getReactProps: element is null");
  }
  const reactPropsKey = Object.keys(el).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) {
    throw new Error("getReactProps: missing __reactProps$ handler on element");
  }
  return (el as unknown as Record<string, T>)[reactPropsKey]!;
}

export function setInputValue(input: FakeElement | null, nextValue: string): void {
  if (!input) {
    throw new Error("setInputValue: input element is null");
  }
  input.value = nextValue;
  const props = getReactProps<{ onChange?: (e: { target: { value: string } }) => void }>(input);
  props.onChange?.({ target: { value: nextValue } });
}

export function blurInput(input: FakeElement | null): void {
  if (!input) {
    throw new Error("blurInput: input element is null");
  }
  input.blur();
  const props = getReactProps<{ onBlur?: (e: { target: { value: string } }) => void }>(input);
  props.onBlur?.({ target: { value: input.value } });
}

export function setCheckboxChecked(checkbox: FakeElement | null, checked: boolean): void {
  if (!checkbox) {
    throw new Error("setCheckboxChecked: checkbox element is null");
  }
  checkbox.checked = checked;
  const props = getReactProps<{ onChange?: (e: { target: { checked: boolean } }) => void }>(
    checkbox,
  );
  props.onChange?.({ target: { checked } });
}

export function toggleCheckbox(checkbox: FakeElement | null): void {
  if (!checkbox) {
    throw new Error("toggleCheckbox: checkbox element is null");
  }
  setCheckboxChecked(checkbox, !checkbox.checked);
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function serializeFakeNode(node: FakeNode): string {
  if (node instanceof FakeText) {
    return node.textContent;
  }
  if (node instanceof FakeElement) {
    const tag = node.tagName.toLowerCase();
    const attrs = [...node.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(" ");
    const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
    return `${open}${node.childNodes.map(serializeFakeNode).join("")}</${tag}>`;
  }
  return node.childNodes.map(serializeFakeNode).join("");
}

export interface FakeDomOptions {
  windowOverrides?: Record<string, unknown>;
  querySelectorAll?: (selector: string) => unknown[];
}

export interface FakeDomEnv {
  win: Record<string, unknown>;
  doc: FakeDocument;
  container: FakeElement;
  cleanup: () => void;
}

const GLOBAL_KEYS = [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLIFrameElement",
  "ShadowRoot",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

export function setupFakeDom(options?: FakeDomOptions): FakeDomEnv {
  const win: Record<string, unknown> = {
    Event: FakeEvent,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLFormElement: FakeElement,
    ShadowRoot: FakeShadowRoot,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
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
    ...(options?.windowOverrides ?? {}),
  };

  const doc = new FakeDocument(win, {
    querySelectorAll: options?.querySelectorAll,
  });
  win.document = doc;

  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const g = globalThis as Record<string, unknown>;
  const previous = new Map<string, { existed: boolean; value: unknown }>();
  for (const key of GLOBAL_KEYS) {
    previous.set(key, {
      existed: Object.prototype.hasOwnProperty.call(g, key),
      value: g[key],
    });
  }

  g.window = win;
  g.document = doc;
  g.Node = FakeNode;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLIFrameElement = FakeIFrameElement;
  g.ShadowRoot = FakeShadowRoot;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const [key, entry] of previous) {
      if (entry.existed) {
        g[key] = entry.value;
      } else {
        delete g[key];
      }
    }
  };

  return {
    win,
    doc,
    container,
    cleanup,
  };
}
