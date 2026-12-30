import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops";
import {
  AccountMenu,
  AddressPill,
  PlatformAdapterProvider,
  WalletContext,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletContextValue,
} from "@turq/wallet-ui";

const TEST_C_ADDRESS = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const mockAdapter = {
  navigation: {
    pathname: "/",
    searchParams: new URLSearchParams(),
    fullPath: "/",
    params: {},
    push: vi.fn(),
    replace: vi.fn(),
    Link: ({ href, children, ...rest }: PlatformLinkProps) =>
      createElement("a", { href, ...rest }, children),
    approvalHref: (id: string) => `/approve/${id}`,
    pairingHref: (id: string) => `/pair/${id}`,
  },
  surface: { surface: "web", isCompact: false },
  assets: {
    resolveAssetUrl: (path: string) => path,
    Image: ({ alt, ...rest }: PlatformImageProps) => createElement("img", { alt, ...rest }),
  },
  services: { stroops },
} as unknown as PlatformAdapter;

const mockWallet = {
  surface: "web",
  isCompact: false,
  identity: { c_address: TEST_C_ADDRESS },
  accountInfo: { is_frozen: false },
  openReceiveModal: vi.fn(),
  openFreezeModal: vi.fn(),
  startTour: vi.fn(),
  lock: vi.fn(),
  announceNotice: vi.fn(),
} as unknown as WalletContextValue;

function renderWithWallet(node: ReactNode): string {
  return renderToStaticMarkup(
    createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      createElement(WalletContext, { value: mockWallet }, node),
    ),
  );
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
}

/**
 * Extracts text from a rendered HTML fragment while respecting `aria-hidden="true"`
 * and optionally excluding Tailwind `sr-only` nodes.
 */
function extractText(html: string, options: { includeSrOnly: boolean }): string {
  const tokenRegex = /(<\/?[a-zA-Z0-9-]+(?:\s+[^<>]*)?\/?>)|([^<]+)/g;
  const hiddenStack: boolean[] = [];
  const srOnlyStack: boolean[] = [];
  const chunks: string[] = [];

  for (const match of html.matchAll(tokenRegex)) {
    const [, tag, text] = match;
    if (tag) {
      const isClosing = tag.startsWith("</");
      const isSelfClosing = tag.endsWith("/>");
      if (isClosing) {
        hiddenStack.pop();
        srOnlyStack.pop();
      } else if (!isSelfClosing) {
        const isAriaHidden = /\baria-hidden="true"/.test(tag);
        const isSrOnly = /\bclass="[^"]*\bsr-only\b[^"]*"/.test(tag);
        hiddenStack.push(isAriaHidden);
        srOnlyStack.push(isSrOnly);
      }
      continue;
    }

    if (text) {
      const inHidden = hiddenStack.some(Boolean);
      const inSrOnly = srOnlyStack.some(Boolean);
      if (!inHidden && (options.includeSrOnly || !inSrOnly)) {
        chunks.push(decodeHtmlEntities(text));
      }
    }
  }

  return normalizeWhitespace(chunks.join(""));
}

function inspectButton(markup: string): {
  ariaLabel: string | null;
  title: string | null;
  accessibleName: string;
  visibleLabel: string;
} {
  const buttonMatch = markup.match(/<button\b([^>]*)>([\s\S]*?)<\/button>/);
  if (!buttonMatch) {
    throw new Error(`Expected a <button> in markup: ${markup}`);
  }
  const attrs = buttonMatch[1] ?? "";
  const innerHtml = buttonMatch[2] ?? "";
  const ariaLabelMatch = attrs.match(/\baria-label="([^"]*)"/);
  const titleMatch = attrs.match(/\btitle="([^"]*)"/);
  const ariaLabel = ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
  const title = titleMatch?.[1] !== undefined ? decodeHtmlEntities(titleMatch[1]) : null;
  const visibleLabel = extractText(innerHtml, { includeSrOnly: false });
  const accessibleName = ariaLabel ?? extractText(innerHtml, { includeSrOnly: true });

  return { ariaLabel, title, accessibleName, visibleLabel };
}

describe("WCAG 2.5.3 Label in Name for web AddressPill and AccountMenu", () => {
  it("computes AddressPill accessible name containing the visible truncated address and copy action", () => {
    const markup = renderWithWallet(
      createElement(AddressPill, {
        address: TEST_C_ADDRESS,
        labelPrefix: "Wallet address",
      }),
    );

    const expectedVisible = stroops.truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.title).toBe(TEST_C_ADDRESS);
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Wallet address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
  });

  it("uses default Address prefix when labelPrefix is omitted on AddressPill", () => {
    const markup = renderWithWallet(
      createElement(AddressPill, { address: TEST_C_ADDRESS }),
    );

    const expectedVisible = stroops.truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
  });

  it("hides decorative avatar initials and includes truncated address and Account menu in AccountMenu trigger", () => {
    const markup = renderWithWallet(createElement(AccountMenu));
    const expectedVisible = stroops.truncateStrKey(TEST_C_ADDRESS, 4, 4);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Account menu`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
    expect(markup).not.toContain('aria-haspopup="menu"');
    expect(markup).toContain('aria-controls="');
    expect(markup).toContain('aria-expanded="false"');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("exposes Label in Name compliant accessible names for open AccountMenu Explorer link and Copy/Copied button", async () => {
    vi.useFakeTimers();

    class FakeEvent {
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

    class FakeNode {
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

    class FakeText extends FakeNode {
      nodeValue: string;
      constructor(text: string, ownerDocument: FakeDocument) {
        super(3, "#text", ownerDocument);
        this.nodeValue = String(text);
      }
      override get textContent(): string {
        return this.nodeValue;
      }
      override set textContent(val: string) {
        this.nodeValue = String(val);
      }
    }

    class FakeElement extends FakeNode {
      tagName: string;
      attributes = new Map<string, string>();
      style: Record<string, string> = {};
      className = "";
      id = "";
      type = "";
      href = "";
      classList = {
        contains: () => false,
        add: () => {},
        remove: () => {},
      };
      constructor(tagName: string, ownerDocument: FakeDocument) {
        super(1, tagName.toUpperCase(), ownerDocument);
        this.tagName = tagName.toUpperCase();
      }
      setAttribute(name: string, value: string) {
        this.attributes.set(name, String(value));
        if (name === "class") this.className = String(value);
        if (name === "id") this.id = String(value);
        if (name === "type") this.type = String(value);
        if (name === "href") this.href = String(value);
      }
      removeAttribute(name: string) {
        this.attributes.delete(name);
      }
      getAttribute(name: string): string | null {
        if (name === "class") return this.attributes.get("class") ?? (this.className || null);
        return this.attributes.get(name) ?? null;
      }
      focus() {}
      click() {
        this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
      }
    }

    class FakeDocument extends FakeNode {
      documentElement: FakeElement;
      body: FakeElement;
      activeElement: FakeElement | null = null;
      defaultView: unknown = null;
      constructor() {
        super(9, "#document", null as unknown as FakeDocument);
        this.ownerDocument = this;
        this.documentElement = new FakeElement("html", this);
        this.body = new FakeElement("body", this);
        this.appendChild(this.documentElement);
        this.documentElement.appendChild(this.body);
      }
      createElement(tag: string) {
        return new FakeElement(tag, this);
      }
      createElementNS(_ns: string, tag: string) {
        return new FakeElement(tag, this);
      }
      createTextNode(text: string) {
        return new FakeText(text, this);
      }
      createComment(text: string) {
        return new FakeNode(8, `#comment:${text}`, this);
      }
    }

    const doc = new FakeDocument();
    const windowListeners = new Map<string, Set<EventListener>>();
    const fakeWindow = {
      document: doc,
      Event: FakeEvent,
      HTMLElement: FakeElement,
      HTMLIFrameElement: class FakeIFrameElement {},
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
    };
    doc.defaultView = fakeWindow;

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const container = doc.createElement("div");
    doc.body.appendChild(container);

    function findElement(root: FakeNode, predicate: (el: FakeElement) => boolean): FakeElement | null {
      if (root instanceof FakeElement && predicate(root)) return root;
      for (const child of root.childNodes) {
        const found = findElement(child, predicate);
        if (found) return found;
      }
      return null;
    }

    function extractNodeText(node: FakeNode, includeSrOnly: boolean): string {
      if (node instanceof FakeText) return node.nodeValue;
      if (node instanceof FakeElement) {
        if (node.getAttribute("aria-hidden") === "true") return "";
        const cls = node.getAttribute("class") ?? "";
        if (!includeSrOnly && /\bsr-only\b/.test(cls)) return "";
      }
      return node.childNodes.map((child) => extractNodeText(child, includeSrOnly)).join("");
    }

    function inspectElement(el: FakeElement) {
      const ariaLabel = el.getAttribute("aria-label");
      const visibleLabel = normalizeWhitespace(extractNodeText(el, false));
      const accessibleName = ariaLabel ?? normalizeWhitespace(extractNodeText(el, true));
      return { ariaLabel, visibleLabel, accessibleName };
    }

    let root: Root | null = null;
    try {
      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(
            PlatformAdapterProvider,
            { adapter: mockAdapter },
            createElement(WalletContext, { value: mockWallet }, createElement(AccountMenu)),
          ),
        );
      });

      const trigger = findElement(
        container,
        (el) => el.getAttribute("data-testid") === "account-menu-trigger",
      );
      expect(trigger).not.toBeNull();

      await act(async () => {
        trigger?.click();
      });

      const dropdown = findElement(
        container,
        (el) => el.getAttribute("data-testid") === "account-menu-dropdown",
      );
      expect(dropdown).not.toBeNull();

      const explorerLink = findElement(
        dropdown!,
        (el) => el.tagName === "A" && (el.getAttribute("href") ?? "").includes("stellar.expert"),
      );
      expect(explorerLink).not.toBeNull();
      const explorerInfo = inspectElement(explorerLink!);
      expect(explorerInfo.ariaLabel).toBeNull();
      expect(explorerInfo.visibleLabel).toBe("Explorer");
      expect(explorerInfo.accessibleName.startsWith("Explorer")).toBe(true);
      expect(explorerInfo.accessibleName).toContain("StellarExpert");

      const copyButton = findElement(
        dropdown!,
        (el) => el.getAttribute("data-testid") === "account-menu-copy",
      );
      expect(copyButton).not.toBeNull();
      const copyBefore = inspectElement(copyButton!);
      expect(copyBefore.ariaLabel).toBeNull();
      expect(copyBefore.visibleLabel).toBe("Copy");
      expect(copyBefore.accessibleName).toBe(`Copy wallet address ${TEST_C_ADDRESS}`);
      expect(copyBefore.accessibleName.startsWith(copyBefore.visibleLabel)).toBe(true);

      await act(async () => {
        copyButton?.click();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith(TEST_C_ADDRESS);
      const copyAfter = inspectElement(copyButton!);
      expect(copyAfter.ariaLabel).toBeNull();
      expect(copyAfter.visibleLabel).toBe("Copied");
      expect(copyAfter.accessibleName).toBe(`Copied wallet address ${TEST_C_ADDRESS}`);
      expect(copyAfter.accessibleName.startsWith(copyAfter.visibleLabel)).toBe(true);
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      vi.clearAllTimers();
    }
  });
});
