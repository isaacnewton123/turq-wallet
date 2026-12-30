import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateQrMatrix, generateQrSvg } from "@turq/wallet-core/qr";
import * as stroops from "@turq/wallet-core/stroops";
import {
  AgentsView,
  ExploreView,
  PlatformAdapterProvider,
  ReceiveModal,
  SendSignView,
  SettingsView,
  ThemeToggle,
  WalletContext,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletContextValue,
} from "@turq/wallet-ui";

const TEST_C_ADDRESS = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) => {
      if (typeof document !== "undefined") {
        return getSnapshot();
      }
      return actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    },
  };
});

const mockAdapter = {
  navigation: {
    pathname: "/settings",
    searchParams: new URLSearchParams(),
    fullPath: "/settings",
    params: {},
    push: vi.fn(),
    replace: vi.fn(),
    Link: ({ href, children, ...rest }: PlatformLinkProps) =>
      React.createElement("a", { href, ...rest }, children),
    approvalHref: (id: string) => `/approve?id=${id}`,
    pairingHref: (id: string) => `/agent/pair?id=${id}`,
  },
  surface: { surface: "tab", isCompact: false },
  assets: {
    resolveAssetUrl: (p: string) => p,
    Image: ({ alt, ...rest }: PlatformImageProps) => React.createElement("img", { alt, ...rest }),
  },
  services: {
    qr: { generateQrMatrix, generateQrSvg },
    stroops,
    api: {
      listDapps: vi.fn().mockResolvedValue([]),
      listTokens: vi.fn().mockResolvedValue([]),
    },
    agentPrompt: {
      buildOneLineAgentPrompt: () => "connect turq",
    },
    cryptoWorker: {
      signAdminProof: vi.fn().mockResolvedValue({}),
    },
    formatActionableError: (err: unknown) => String(err),
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getWebAppUrl: () => "http://127.0.0.1:3000",
    },
  },
} as unknown as PlatformAdapter;

const mockWallet = {
  surface: "tab",
  isCompact: false,
  identity: {
    c_address: TEST_C_ADDRESS,
    public_key_sha256_hex: "ab".repeat(32),
    public_key_hex: "cd".repeat(1952),
  },
  accountInfo: { is_frozen: false, max_per_tx_stroops: null },
  balances: [],
  approvals: [],
  autoLockMinutes: 15,
  wasmVersion: "0.1.0",
  factoryContractId: "CFACTORYTEST",
  relayerGAddress: "GRELAYERTEST",
  receiveModalOpen: true,
  closeReceiveModal: vi.fn(),
  setAutoLockMinutes: vi.fn(),
  lock: vi.fn(),
  wipeVault: vi.fn(),
  openFreezeModal: vi.fn(),
  requestTxApproval: vi.fn(),
  refreshEndpoints: vi.fn(),
  refreshHealth: vi.fn(),
  refreshWalletState: vi.fn(),
  startTour: vi.fn(),
  announceNotice: vi.fn(),
} as unknown as WalletContextValue;

function renderWithWallet(element: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      React.createElement(WalletContext, { value: mockWallet }, element),
    ),
  );
}

describe("extension accessibility semantics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks generated QR SVG with aria-hidden="true"', async () => {
    const svg = await generateQrSvg(TEST_C_ADDRESS);
    expect(svg).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(svg).toContain("</svg>");
    await expect(generateQrSvg("   ")).rejects.toThrow();
  });

  it("exposes stable label and aria-pressed state on ThemeToggle across system, dark, and light color-scheme states", () => {
    const stubColorScheme = (metaContent: string, prefersDark: boolean) => {
      vi.stubGlobal("window", {
        matchMedia: () => ({
          matches: prefersDark,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });
      vi.stubGlobal("document", {
        querySelector: (selector: string) =>
          selector === 'meta[name="color-scheme"]'
            ? { getAttribute: (name: string) => (name === "content" ? metaContent : null) }
            : null,
      });
    };

    // System mode with OS dark preference
    stubColorScheme("light dark", true);
    const systemDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemDarkHtml).toContain('aria-label="Dark mode"');
    expect(systemDarkHtml).toContain('aria-pressed="true"');
    expect(systemDarkHtml).toContain('title="Switch to light mode"');

    // System mode with OS light preference
    stubColorScheme("light dark", false);
    const systemLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemLightHtml).toContain('aria-label="Dark mode"');
    expect(systemLightHtml).toContain('aria-pressed="false"');
    expect(systemLightHtml).toContain('title="Switch to dark mode"');

    // Explicit dark override even when OS is light
    stubColorScheme("dark", false);
    const pinnedDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedDarkHtml).toContain('aria-pressed="true"');
    expect(pinnedDarkHtml).toContain('title="Switch to light mode"');

    // Explicit light override even when OS is dark
    stubColorScheme("light", true);
    const pinnedLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedLightHtml).toContain('aria-pressed="false"');
    expect(pinnedLightHtml).toContain('title="Switch to dark mode"');
  });

  it("keeps Generating QR fallback unmasked before QR SVG finishes loading", () => {
    const html = renderWithWallet(React.createElement(ReceiveModal));
    expect(html).toContain("Generating QR…");
    expect(html).not.toContain('data-testid="receive-qr-svg"');
  });

  it("uses sequential h1/h2 headings, 3-state appearance selector, and native details/summary disclosure for the full public key in SettingsView", () => {
    const html = renderWithWallet(React.createElement(SettingsView));

    const headingLevels = [...html.matchAll(/<(h[1-6])\b/g)].map((m) => m[1]);
    expect(headingLevels[0]).toBe("h1");
    expect(headingLevels.slice(1).every((tag) => tag === "h2")).toBe(true);
    expect(html).toMatch(/<h2[^>]*>Emergency pause<\/h2>/);
    expect(html).not.toContain("<h3");

    expect(html).toContain("System (Currently light)");
    expect(html).toContain('data-testid="theme-option-system"');
    expect(html).toContain('data-testid="theme-option-light"');
    expect(html).toContain('data-testid="theme-option-dark"');

    expect(html).not.toContain('aria-controls="full-public-key-hex"');
    expect(html).toMatch(
      /<details\b[^>]*><summary\b[^>]*class="[^"]*touch-target-24[^"]*"[^>]*>[\s\S]*View full 1,952-byte public key hex[\s\S]*<\/summary><pre id="full-public-key-hex"/,
    );
    expect(html).toContain("cd".repeat(1952));
  });

  it("renders native search landmarks and type=search inputs in SendSignView and ExploreView", () => {
    const sendHtml = renderWithWallet(React.createElement(SendSignView));
    expect(sendHtml).toMatch(/<search\b[^>]*>/);
    expect(sendHtml).toMatch(/<input\b[^>]*id="send-token-search"[^>]*type="search"/);

    const exploreHtml = renderWithWallet(React.createElement(ExploreView));
    expect(exploreHtml).toMatch(/<search\b[^>]*aria-label="Search and open dApp site"/);
    expect(exploreHtml).not.toMatch(/<section\b[^>]*aria-label="Search and open dApp site"/);
    expect(exploreHtml).toMatch(/<input\b[^>]*id="dapp-search-input"[^>]*type="search"/);
  });

  it("renders a native progress element with accessible label for agent daily budget in AgentsView", async () => {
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
      nodeValue: string;
      constructor(value: string, ownerDocument: FakeDocument) {
        super(3, "#text", ownerDocument);
        this.nodeValue = value;
      }
      get data() {
        return this.nodeValue;
      }
      set data(val: string) {
        this.nodeValue = String(val);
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
      getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
      }
      removeAttribute(name: string) {
        this.attributes.delete(name);
      }
      findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
        const matches: FakeElement[] = [];
        const walk = (node: FakeNode) => {
          if (node instanceof FakeElement && predicate(node)) matches.push(node);
          for (const child of node.childNodes) walk(child);
        };
        walk(this);
        return matches;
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
      createElement(tagName: string) {
        return new FakeElement(tagName, this);
      }
      createElementNS(_ns: string, tagName: string) {
        return new FakeElement(tagName, this);
      }
      createTextNode(text: string) {
        return new FakeText(text, this);
      }
      createComment(text: string) {
        const node = new FakeText(text, this);
        node.nodeType = 8;
        node.nodeName = "#comment";
        return node;
      }
    }

    const win: Record<string, unknown> = {
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeElement,
      Node: FakeNode,
      Element: FakeElement,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const doc = new FakeDocument(win);
    win.document = doc;
    const container = doc.createElement("div");
    doc.body.appendChild(container);

    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    const agentsAdapter = {
      ...mockAdapter,
      navigation: {
        ...mockAdapter.navigation,
        pathname: "/agents",
        searchParams: new URLSearchParams("tab=connected"),
        fullPath: "/agents?tab=connected",
      },
      services: {
        ...mockAdapter.services,
        api: {
          ...mockAdapter.services.api,
          listTokens: vi.fn().mockResolvedValue([
            {
              token_id: "tok_1",
              label: "Claude Desktop",
              scopes: ["read:balances"],
              per_tx_limit_stroops: "250000000",
              daily_limit_stroops: "1000000000",
              daily_spent_or_pending_stroops: "350000000",
              expires_at: "2027-01-01T00:00:00Z",
              revoked_at: null,
            },
          ]),
        },
      },
    } as unknown as PlatformAdapter;

    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(
            PlatformAdapterProvider,
            { adapter: agentsAdapter },
            React.createElement(
              WalletContext,
              { value: mockWallet },
              React.createElement(AgentsView),
            ),
          ),
        );
      });

      const progressBars = container.findAll((el) => el.tagName === "PROGRESS");
      expect(progressBars).toHaveLength(1);
      expect(progressBars[0]!.getAttribute("value")).toBe("35");
      expect(progressBars[0]!.getAttribute("max")).toBe("100");
      expect(progressBars[0]!.getAttribute("aria-label")).toBe("Claude Desktop daily budget used");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
