import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops";
import {
  ApproveDetailView,
  ExploreView,
  FullTxApprovalView,
  PlatformAdapterProvider,
  SendSignView,
  StatusMessage,
  WalletContext,
  type ApprovalItemResponse,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletContextValue,
} from "@turq/wallet-ui";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import type { PendingDappApproval } from "@/lib/extension-types";

const mockGetPendingDappRequest = vi.fn<(reqId: string) => Promise<PendingDappApproval | null>>();

vi.mock("@/lib/extension-bridge", () => ({
  getPendingDappRequest: (reqId: string) => mockGetPendingDappRequest(reqId),
  resolvePendingDappRequest: vi.fn(),
}));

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

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    if (val) {
      this.appendChild(this.ownerDocument.createTextNode(val));
    }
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
  override get textContent(): string {
    return this._value;
  }
  override set textContent(val: string) {
    this._value = String(val);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  value = "";
  classList = {
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
    add: (cls: string) => {
      if (!this.classList.contains(cls)) {
        this.className = this.className ? `${this.className} ${cls}` : cls;
      }
    },
    remove: (cls: string) => {
      this.className = this.className
        .split(/\s+/)
        .filter((item) => item && item !== cls)
        .join(" ");
    },
  };

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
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

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const matches: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      if (node instanceof FakeElement && predicate(node)) {
        matches.push(node);
      }
      for (const child of node.childNodes) {
        walk(child);
      }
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

function setupFakeDom(options?: { search?: string }) {
  const win: Record<string, unknown> = {
    Event: FakeEvent,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    Node: FakeNode,
    Element: FakeElement,
    location: { search: options?.search ?? "" },
    addEventListener: () => {},
    removeEventListener: () => {},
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
    container,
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

const TEST_C_ADDRESS = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

function createMockPlatformAdapter(overrides?: {
  searchParams?: URLSearchParams;
  listDapps?: () => Promise<
    Array<{ id: string; name: string; tagline: string; explorer_url: string; app_url?: string }>
  >;
  getApprovalItem?: () => Promise<ApprovalItemResponse>;
  loadStellarXdr?: () => Promise<{
    runRecordingSimulation?: () => Promise<{
      assembledXdrB64: string;
      latestLedger: number;
      expirationLedger: number;
      minResourceFeeStroops: string;
      returnValue: unknown;
    }>;
    inspectSorobanTransactionAuthXdr?: () => { ok: false; error: string };
  }>;
  runRecordingSimulation?: () => Promise<{
    assembledXdrB64: string;
    latestLedger: number;
    expirationLedger: number;
    minResourceFeeStroops: string;
    returnValue: unknown;
  }>;
}): PlatformAdapter {
  return {
    navigation: {
      pathname: "/",
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      fullPath: "/",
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
      Image: ({ alt, preload, ...rest }: PlatformImageProps) => {
        void preload;
        return React.createElement("img", { alt, ...rest });
      },
    },
    services: {
      stroops,
      formatActionableError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
      runtime: {
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
        getWebAppUrl: () => "http://127.0.0.1:3000",
      },
      api: {
        listDapps: overrides?.listDapps ?? (() => new Promise(() => {})),
        getApprovalItem: overrides?.getApprovalItem ?? (() => new Promise(() => {})),
      },
      cryptoWorker: {
        signAdminProof: vi.fn(),
      },
      loadStellarXdr:
        overrides?.loadStellarXdr ??
        (async () => ({
          runRecordingSimulation:
            overrides?.runRecordingSimulation ?? (() => new Promise(() => {})),
        })),
    },
  } as unknown as PlatformAdapter;
}

function createMockWallet(overrides?: Partial<WalletContextValue>): WalletContextValue {
  return {
    surface: "tab",
    isCompact: false,
    identity: {
      c_address: TEST_C_ADDRESS,
      public_key_sha256_hex: "ab".repeat(32),
      public_key_hex: "cd".repeat(1952),
    },
    accountInfo: {
      is_frozen: false,
      max_per_tx_stroops: null,
      balances: [
        {
          asset: "native",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "100000000",
        },
      ],
    },
    approvals: [],
    activity: [],
    relayerGAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    pulseContractId: null,
    modalTarget: null,
    closeApprovalModal: vi.fn(),
    completeUserApproval: vi.fn(),
    requestTxApproval: vi.fn(),
    announceNotice: vi.fn(),
    ...overrides,
  } as unknown as WalletContextValue;
}

describe("StatusMessage", () => {
  let env: ReturnType<typeof setupFakeDom>;

  beforeEach(() => {
    env = setupFakeDom();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await env.cleanup();
  });

  it("keeps the outer role=status live region persistently mounted across empty and populated states", async () => {
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          {null}
        </StatusMessage>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "live-status",
    );
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          Loading apps…
        </StatusMessage>,
      );
    });

    const updatedNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "live-status",
    );
    expect(updatedNodes).toHaveLength(1);
    expect(updatedNodes[0]).toBe(liveNode);
    expect(liveNode.className).toBe("rounded-2xl bg-well p-4 text-xs text-muted");
    expect(liveNode.textContent).toBe("Loading apps…");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="live-status"
          className="rounded-2xl bg-well p-4 text-xs text-muted"
        >
          {"   "}
        </StatusMessage>,
      );
    });

    expect(env.container.findAll((el) => el.getAttribute("data-testid") === "live-status")[0]).toBe(
      liveNode,
    );
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");
  });

  it("debounces rapid updates, clears immediately when empty, and cleans up timers on unmount", async () => {
    vi.useFakeTimers();

    await act(async () => {
      env.root.render(
        <StatusMessage data-testid="debounced-status" debounceMs={300} className="p-4 text-xs">
          {null}
        </StatusMessage>,
      );
    });

    const liveNode = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "debounced-status",
    )[0]!;
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="z"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;z&rdquo;.
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");

    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="zx"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;zx&rdquo;.
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(liveNode.textContent).toBe("");

    // Re-rendering with fresh JSX but the same messageKey must not reset the timer.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="zx"
          className="p-4 text-xs"
        >
          <>
            No tokens matched &ldquo;zx&rdquo;. <code className="font-mono">C…</code>
          </>
        </StatusMessage>,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(liveNode.className).toBe("p-4 text-xs");
    expect(liveNode.textContent).toBe("No tokens matched “zx”. C…");

    // Clearing to empty applies immediately without waiting for debounceMs.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey={null}
          className="p-4 text-xs"
        >
          {null}
        </StatusMessage>,
      );
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    // A new non-empty value after clearing must not flash the stale previous message.
    await act(async () => {
      env.root.render(
        <StatusMessage
          data-testid="debounced-status"
          debounceMs={300}
          messageKey="abc"
          className="p-4 text-xs"
        >
          No tokens matched &ldquo;abc&rdquo;.
        </StatusMessage>,
      );
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    // Unmounting while a timer is pending must clear the timer cleanly.
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      env.root.unmount();
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("announces simulation loading in FullTxApprovalView and clears cleanly when simulation finishes", async () => {
    let resolveSim!: (value: {
      assembledXdrB64: string;
      latestLedger: number;
      expirationLedger: number;
      minResourceFeeStroops: string;
      returnValue: unknown;
    }) => void;

    const adapter = createMockPlatformAdapter({
      runRecordingSimulation: () =>
        new Promise((resolve) => {
          resolveSim = resolve;
        }),
    });

    const wallet = createMockWallet({
      modalTarget: {
        mode: "user",
        originLabel: "Turq Wallet",
        summary: "Send 10 XLM",
        balanceDeltaLabel: "-10 XLM",
        contractId: stroops.NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        args: [],
        resolve: vi.fn(),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext value={wallet}>
            <FullTxApprovalView />
          </WalletContext>
        </PlatformAdapterProvider>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.textContent).toBe("Checking transaction details on Stellar Testnet…");
    expect(liveNode.className).toBe("text-center text-xs text-muted");

    await act(async () => {
      resolveSim({
        assembledXdrB64: "AAAA",
        latestLedger: 100,
        expirationLedger: 200,
        minResourceFeeStroops: "10000",
        returnValue: null,
      });
    });

    const afterNodes = env.container.findAll((el) => el.getAttribute("role") === "status");
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("announces loading and empty states in ExploreView while preserving divide-y list layout", async () => {
    let resolveDapps!: (
      entries: Array<{ id: string; name: string; tagline: string; explorer_url: string }>,
    ) => void;

    const adapter = createMockPlatformAdapter({
      listDapps: () =>
        new Promise((resolve) => {
          resolveDapps = resolve;
        }),
    });
    const wallet = createMockWallet();

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext value={wallet}>
            <ExploreView />
          </WalletContext>
        </PlatformAdapterProvider>,
      );
    });

    const liveNode = env.container.findAll((el) => el.getAttribute("role") === "status")[0]!;
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.textContent).toBe("Loading apps…");
    expect(liveNode.className).toBe("py-4 text-xs text-muted sm:py-5");

    await act(async () => {
      resolveDapps([
        {
          id: "soroswap",
          name: "Soroswap",
          tagline: "DEX on Stellar",
          explorer_url: "https://stellar.expert/explorer/testnet",
        },
      ]);
    });

    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
    const divideContainers = env.container.findAll((el) =>
      el.className.includes("divide-y divide-hairline"),
    );
    expect(divideContainers).toHaveLength(1);
    expect(divideContainers[0]!.findAll((el) => el.getAttribute("role") === "status")).toHaveLength(
      0,
    );

    vi.useFakeTimers();
    const searchInput = env.container.findAll(
      (el) => el.getAttribute("id") === "dapp-search-input",
    )[0]!;
    const reactPropsKey = Object.keys(searchInput).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      searchInput as unknown as Record<
        string,
        { onChange: (e: { target: { value: string } }) => void }
      >
    )[reactPropsKey!]!.onChange;

    await act(async () => {
      onChange({ target: { value: "no-such-dapp" } });
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(env.container.findAll((el) => el.getAttribute("role") === "status")[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("No apps matched your search.");
    expect(liveNode.className).toBe("py-4 text-center text-xs text-muted sm:py-5");
  });

  it("keeps the StatusMessage live region persistently mounted in SendSignView and debounces empty search announcements", async () => {
    vi.useFakeTimers();
    const adapter = createMockPlatformAdapter();
    const wallet = createMockWallet();

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletContext value={wallet}>
          <SendSignView />
        </WalletContext>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain('data-testid="send-step-select"');
    expect(html).toContain('data-testid="send-token-search"');
    expect(html).toContain('data-testid="select-token-custom"');
    expect(html).toMatch(
      /<div[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*class="sr-only"><\/div>/,
    );

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext value={wallet}>
            <SendSignView />
          </WalletContext>
        </PlatformAdapterProvider>,
      );
    });

    const liveNode = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    )[0]!;
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    const searchInput = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "send-token-search",
    )[0]!;
    const reactPropsKey = Object.keys(searchInput).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      searchInput as unknown as Record<
        string,
        { onChange: (e: { target: { value: string } }) => void }
      >
    )[reactPropsKey!]!.onChange;

    await act(async () => {
      onChange({ target: { value: "z" } });
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      onChange({ target: { value: "zzz" } });
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(liveNode.textContent).toBe("");

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(liveNode.className).toBe(
      "rounded-2xl bg-well p-4 text-center text-xs text-muted sm:p-5",
    );
    expect(liveNode.textContent).toContain("No tokens matched “zzz”.");

    await act(async () => {
      onChange({ target: { value: "xlm" } });
    });
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");
  });

  it("keeps the StatusMessage live region persistently mounted across inspectingAuth transitions in ApproveDetailView", async () => {
    let resolveLoadXdr!: (value: {
      inspectSorobanTransactionAuthXdr: () => { ok: false; error: string };
    }) => void;

    const approvalItem: ApprovalItemResponse = {
      approval_id: "apr_1",
      token_id: "tok_1",
      c_address: TEST_C_ADDRESS,
      kind: "transfer",
      asset_or_contract: stroops.NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      recipient: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      amount_stroops: "10000000",
      summary: "Send 1 XLM",
      args_json: {},
      risk_flags: [],
      status: "PENDING_APPROVAL",
      unsigned_xdr: "AAAA",
      ml_dsa_pk_hex: "cd".repeat(1952),
      network_passphrase: stroops.STELLAR_TESTNET_PASSPHRASE,
      tx_hash: null,
      error_message: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      expires_at: "2026-01-02T00:00:00Z",
    };

    const adapter = createMockPlatformAdapter({
      searchParams: new URLSearchParams("id=apr_1"),
      getApprovalItem: () => Promise.resolve(approvalItem),
      loadStellarXdr: () =>
        new Promise((resolve) => {
          resolveLoadXdr = resolve;
        }),
    });
    const wallet = createMockWallet({ status: "unlocked" });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext value={wallet}>
            <ApproveDetailView />
          </WalletContext>
        </PlatformAdapterProvider>,
      );
    });

    const loadingNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-auth-loading",
    );
    expect(loadingNodes).toHaveLength(1);
    const liveNode = loadingNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.textContent).toBe("Decoding transaction authorizations…");
    expect(liveNode.className).toBe(
      "rounded-2xl border border-hairline bg-well p-3.5 text-center text-xs text-muted",
    );

    await act(async () => {
      resolveLoadXdr({
        inspectSorobanTransactionAuthXdr: () => ({
          ok: false,
          error: "Invalid XDR payload.",
        }),
      });
    });

    const afterNodes = env.container.findAll(
      (el) => el.getAttribute("data-testid") === "approval-auth-loading",
    );
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("keeps the StatusMessage live region persistently mounted across effectiveLoading transitions in ConfirmDappView", async () => {
    await env.cleanup();
    env = setupFakeDom({ search: "?reqId=req-1" });

    let resolvePendingRequest!: (value: PendingDappApproval | null) => void;
    mockGetPendingDappRequest.mockReset();
    mockGetPendingDappRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePendingRequest = resolve;
        }),
    );

    const adapter = createMockPlatformAdapter();
    const wallet = createMockWallet({ status: "unlocked" });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext value={wallet}>
            <ConfirmDappView />
          </WalletContext>
        </PlatformAdapterProvider>,
      );
    });

    const statusNodes = env.container.findAll(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.getAttribute("aria-live") === "polite" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(statusNodes).toHaveLength(1);
    const liveNode = statusNodes[0]!;
    expect(liveNode.textContent).toBe("Preparing approval details…");

    await act(async () => {
      resolvePendingRequest({
        reqId: "req-1",
        origin: "https://pulse.turqwallet.xyz",
        method: "turq:sign_message",
        params: {
          appName: "TurqPulse",
          message: "Authenticate session",
        },
        createdAt: "2026-01-01T00:00:00Z",
        expiresAt: Date.now() + 60_000,
      });
    });

    const afterNodes = env.container.findAll((el) => el.getAttribute("role") === "status");
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
    expect(
      env.container.findAll((el) => el.getAttribute("data-testid") === "dapp-confirm-approve-btn"),
    ).toHaveLength(1);
  });
});
