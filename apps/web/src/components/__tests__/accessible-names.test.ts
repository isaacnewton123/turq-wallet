import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AccountMenu,
  AddressPill,
  AgentsView,
  ExploreView,
  PlatformAdapterProvider,
  TokenDetailSheet,
  WalletContext,
  type ApprovalRecord,
  type BalanceEntry,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletActivityItem,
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
  services: {
    stroops,
    agentPrompt: {
      buildOneLineAgentPrompt: () => "Connect to Turq Wallet",
    },
    runtime: {
      getWebAppUrl: () => "http://127.0.0.1:3000",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
    },
  },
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
  const ariaLabel =
    ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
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
    const markup = renderWithWallet(createElement(AddressPill, { address: TEST_C_ADDRESS }));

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

    function findElement(
      root: FakeNode,
      predicate: (el: FakeElement) => boolean,
    ): FakeElement | null {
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

interface InspectedLink {
  href: string | null;
  ariaLabel: string | null;
  accessibleName: string;
  visibleLabel: string;
}

function inspectLinks(markup: string): InspectedLink[] {
  const links: InspectedLink[] = [];
  for (const match of markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = match[1] ?? "";
    const innerHtml = match[2] ?? "";
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/);
    const ariaLabelMatch = attrs.match(/\baria-label="([^"]*)"/);
    const href = hrefMatch?.[1] !== undefined ? decodeHtmlEntities(hrefMatch[1]) : null;
    const ariaLabel =
      ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
    const visibleLabel = extractText(innerHtml, { includeSrOnly: false });
    const accessibleName = ariaLabel ?? extractText(innerHtml, { includeSrOnly: true });
    links.push({ href, ariaLabel, accessibleName, visibleLabel });
  }
  return links;
}

function renderWithCustomWallet(
  node: ReactNode,
  walletOverrides: Partial<WalletContextValue> = {},
): string {
  return renderToStaticMarkup(
    createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      createElement(
        WalletContext,
        { value: { ...mockWallet, ...walletOverrides } as WalletContextValue },
        node,
      ),
    ),
  );
}

describe("WCAG 2.4.4 / 2.5.3 semantic lists and accessible link context for web views", () => {
  it("renders TokenDetailSheet recent activity as a semantic list with unique receipt link labels", () => {
    const token: BalanceEntry = {
      asset: "XLM",
      sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "50000000",
      display: "5 XLM",
    };
    const activity: WalletActivityItem[] = [
      {
        id: "act-1",
        kind: "transfer",
        summary: "Sent 10 XLM to Alice",
        status: "APPROVED_SETTLED",
        direction: "out",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "100000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: "a".repeat(64),
        ledger: 100,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "act-2",
        kind: "transfer",
        summary: "Received 25 XLM from Bob",
        status: "APPROVED_SETTLED",
        direction: "in",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "250000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: "b".repeat(64),
        ledger: 101,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-02T00:00:00Z",
      },
    ];

    const markup = renderWithCustomWallet(
      createElement(TokenDetailSheet, { token, onClose: vi.fn() }),
      { activity },
    );

    const listMatch = markup.match(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/);
    expect(listMatch).not.toBeNull();
    const listAttrs = listMatch?.[1] ?? "";
    const listInner = listMatch?.[2] ?? "";
    expect(listAttrs).toMatch(/\blist-none\b/);
    expect(listAttrs).toMatch(/\bm-0\b/);
    expect(listAttrs).toMatch(/\bp-0\b/);

    const listItems = [...listInner.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)];
    expect(listItems).toHaveLength(2);

    const receiptLinks = inspectLinks(listInner);
    expect(receiptLinks.map((l) => l.accessibleName)).toEqual([
      "Open transaction receipt for Sent 10 XLM to Alice",
      "Open transaction receipt for Received 25 XLM from Bob",
    ]);
    expect(new Set(receiptLinks.map((l) => l.accessibleName)).size).toBe(2);
  });

  it("renders AgentsView Past requests as a semantic list with distinct, WCAG 2.5.3-compliant Receipt links", () => {
    const approvals: ApprovalRecord[] = [
      {
        approval_id: "apr_1",
        c_address: TEST_C_ADDRESS,
        token_id: "tok_1",
        kind: "transfer",
        status: "APPROVED_SETTLED",
        asset_or_contract: stroops.NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        recipient: "CDEST1",
        amount_stroops: "50000000",
        args_json: {},
        unsigned_xdr: "",
        risk_flags: [],
        summary: "Transfer 5 XLM to Alice",
        tx_hash: "c".repeat(64),
        error_message: null,
        expires_at: "2026-01-02T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:01:00Z",
      },
      {
        approval_id: "apr_2",
        c_address: TEST_C_ADDRESS,
        token_id: "tok_1",
        kind: "contract_call",
        status: "APPROVED_SETTLED",
        asset_or_contract: stroops.USDC_SAC_TESTNET,
        method: "deposit",
        recipient: "CDEST2",
        amount_stroops: "120000000",
        args_json: {},
        unsigned_xdr: "",
        risk_flags: [],
        summary: "Deposit 12 USDC to TurqPulse",
        tx_hash: "d".repeat(64),
        error_message: null,
        expires_at: "2026-01-04T00:00:00Z",
        created_at: "2026-01-03T00:00:00Z",
        updated_at: "2026-01-03T00:01:00Z",
      },
    ];

    const markup = renderWithCustomWallet(createElement(AgentsView), {
      approvals,
      refreshWalletState: vi.fn(),
    });

    const pastSectionMatch = markup.match(/Past requests<\/h2>([\s\S]*?)<\/section>/);
    expect(pastSectionMatch).not.toBeNull();
    const pastSection = pastSectionMatch?.[1] ?? "";

    const listMatch = pastSection.match(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/);
    expect(listMatch).not.toBeNull();
    expect(listMatch?.[1]).toMatch(/\blist-none\b/);
    expect(listMatch?.[1]).toMatch(/\bm-0\b/);
    expect(listMatch?.[1]).toMatch(/\bp-0\b/);

    expect(pastSection).toContain('<li data-testid="history-approval-apr_1"');
    expect(pastSection).toContain('<li data-testid="history-approval-apr_2"');

    const links = inspectLinks(pastSection);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.ariaLabel).toBeNull();
      expect(link.visibleLabel).toBe("Receipt");
      expect(link.accessibleName.startsWith(link.visibleLabel)).toBe(true);
    }
    expect(links.map((l) => l.accessibleName)).toEqual([
      "Receipt for Transfer 5 XLM to Alice",
      "Receipt for Deposit 12 USDC to TurqPulse",
    ]);
  });

  it("gives ExploreView TurqPulse featured card links destination context while preserving Label in Name", () => {
    const markup = renderWithCustomWallet(createElement(ExploreView), {
      pulseContractId: "CPULSETEST123",
    });

    const cardMatch = markup.match(
      /<section\b[^>]*data-testid="turq-pulse-featured-card"[^>]*>([\s\S]*?)<\/section>/,
    );
    expect(cardMatch).not.toBeNull();
    const links = inspectLinks(cardMatch?.[1] ?? "");
    expect(links).toHaveLength(2);

    const [contractLink, openLink] = links;
    expect(contractLink).toBeDefined();
    expect(openLink).toBeDefined();
    expect(contractLink?.ariaLabel).toBeNull();
    expect(contractLink?.visibleLabel).toBe("Contract");
    expect(contractLink?.accessibleName).toBe("Contract for TurqPulse on StellarExpert");
    expect(contractLink?.accessibleName.startsWith(contractLink.visibleLabel)).toBe(true);

    expect(openLink?.ariaLabel).toBeNull();
    expect(openLink?.visibleLabel).toBe("Open");
    expect(openLink?.accessibleName).toBe("Open TurqPulse");
    expect(openLink?.accessibleName.startsWith(openLink.visibleLabel)).toBe(true);
  });

  it("renders PortfolioView activity rows as a semantic list with sr-only Receipt context", () => {
    const source = readFileSync(
      path.resolve(
        process.cwd(),
        "../../packages/wallet-ui/src/components/views/portfolio-view.tsx",
      ),
      "utf8",
    );

    const listBlockMatch = source.match(/<ul\s+className="([^"]*)"\s*>([\s\S]*?)<\/ul>/);
    expect(listBlockMatch).not.toBeNull();
    const ulClasses = listBlockMatch?.[1] ?? "";
    const ulBody = listBlockMatch?.[2] ?? "";

    expect(ulClasses).toMatch(/\blist-none\b/);
    expect(ulClasses).toMatch(/\bm-0\b/);
    expect(ulClasses).toMatch(/\bp-0\b/);
    expect(ulBody).toContain("<li");
    expect(ulBody).toContain('data-testid="activity-row"');

    const anchorMatch = ulBody.match(/<a\b([\s\S]*?)>([\s\S]*?)<\/a>/);
    expect(anchorMatch).not.toBeNull();
    expect(anchorMatch?.[1]).not.toContain("aria-label=");
    expect(anchorMatch?.[1]).toContain('rel="noopener noreferrer"');
    const anchorBody = anchorMatch?.[2] ?? "";
    expect(anchorBody).toContain("Receipt");
    expect(anchorBody).toContain('<span className="sr-only"> for {row.summary}</span>');
    expect(anchorBody.indexOf("Receipt")).toBeLessThan(
      anchorBody.indexOf('<span className="sr-only"> for {row.summary}</span>'),
    );
  });

  it("appends StellarExpert sr-only context to the AuditView truncated account link", () => {
    const source = readFileSync(
      path.resolve(process.cwd(), "../../packages/wallet-ui/src/components/views/audit-view.tsx"),
      "utf8",
    );

    const anchorMatch = source.match(
      /<a\b[^>]*stellarExpertAccountUrl\(report\.g_address\)([\s\S]*?)<\/a>/,
    );
    expect(anchorMatch).not.toBeNull();
    const anchor = anchorMatch?.[0] ?? "";
    expect(anchor).not.toContain("aria-label=");
    expect(anchor).toContain('rel="noopener noreferrer"');
    expect(anchor).toContain(
      "<span>{services.stroops.truncateStrKey(report.g_address, 6, 6)}</span>",
    );
    expect(anchor).toContain('<span className="sr-only"> on StellarExpert</span>');
    expect(anchor.indexOf("truncateStrKey(report.g_address, 6, 6)")).toBeLessThan(
      anchor.indexOf('<span className="sr-only"> on StellarExpert</span>'),
    );
  });
});
