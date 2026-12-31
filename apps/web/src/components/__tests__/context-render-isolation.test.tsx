import React, { act, memo, Profiler, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountInfoResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  HealthResponse,
  PublicWalletIdentity,
  ToastMessage,
  VaultStatusSnapshot,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  AgentsView,
  AuditView,
  ExploreView,
  PlatformAdapterProvider,
  PortfolioView,
  WalletContext,
  WalletProvider,
  WalletShell,
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  useWalletActions,
  useWalletAuth,
  useWalletData,
  useWalletUi,
  type PlatformAdapter,
  type PlatformLinkProps,
  type PlatformServicesContextValue,
  type WalletActionsContextValue,
  type WalletContextValue,
} from "@turq/wallet-ui";
import {
  createSseRefreshScheduler,
  createWalletDataRefresher,
} from "@turq/wallet-core/wallet-refresh";
import { TurqConnectView } from "@/components/views/turq-connect-view";

let mockPathname = "/";
let mockSearchParams = new URLSearchParams();
let mockParams: Record<string, string> = {};
const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
};

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useParams: () => mockParams,
  useRouter: () => mockRouter,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: { alt: string; [key: string]: unknown }) =>
    React.createElement("img", { alt, ...props }),
}));

vi.mock("@/lib/crypto/worker-client", () => ({
  cryptoWorker: {
    onAutoLock: () => () => {},
    getStatus: async () => ({
      status: "no_vault",
      identity: null,
      autoLockMinutes: 15,
      wasmVersion: "0.1.0",
    }),
  },
}));

vi.mock("@/lib/api-client", () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
  formatActionableError: (err: unknown) => String(err),
  turqApi: {
    getHealth: async () => ({
      status: "ok",
      network: "testnet",
      rpc_healthy: true,
      protocol_version: 22,
      latest_ledger: 100,
      relayer_address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      relayer_balance_stroops: "1000000000",
      factory_contract_id: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY",
      pulse_contract_id: null,
    }),
  },
}));

import { WebPlatformProvider } from "@/components/web-platform-provider";

const TEST_C_ADDR = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TEST_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY";
const TEST_PK_HEX = "aa".repeat(64);

// Minimal DOM shim so React 19 createRoot + act() run real effects in Vitest's node environment.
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

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) {
      child.parentNode = null;
    }
    this.childNodes = [];
    if (val) this.appendChild(new FakeText(val, this.ownerDocument));
  }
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
  className = "";
  id = "";
  tabIndex = -1;
  hidden = false;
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
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  focus() {}
  blur() {}
  scrollIntoView() {}
}

class FakeDocument extends FakeNode {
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
}

interface TestDomEnv {
  root: Root;
  cleanup: () => Promise<void>;
}

function setupFakeDom(): TestDomEnv {
  const win: Record<string, unknown> = {
    Event: FakeEvent,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLFormElement: FakeElement,
    Node: FakeNode,
    Element: FakeElement,
    addEventListener: () => {},
    removeEventListener: () => {},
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
    location: { origin: "http://localhost:3000" },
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

  const root = createRoot(container as unknown as Element);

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

function makeIdentity(cAddress = TEST_C_ADDR): PublicWalletIdentity {
  return {
    c_address: cAddress,
    public_key_hex: TEST_PK_HEX,
    public_key_sha256_hex: "bb".repeat(32),
    deploy_salt_hex: "cc".repeat(32),
    factory_contract_id: TEST_FACTORY,
  };
}

function makeAccountInfo(overrides: Partial<AccountInfoResponse> = {}): AccountInfoResponse {
  return {
    c_address: TEST_C_ADDR,
    network: "testnet",
    deployed: true,
    is_frozen: false,
    ml_dsa_public_key_hex: TEST_PK_HEX,
    max_per_tx_stroops: null,
    balances: [],
    ...overrides,
  };
}

function makeApproval(id: string): ApprovalRecord {
  return {
    approval_id: id,
    c_address: TEST_C_ADDR,
    token_id: "tok_1",
    kind: "transfer",
    status: "PENDING_APPROVAL",
    asset_or_contract: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    method: "transfer",
    recipient: null,
    amount_stroops: "10000000",
    args_json: null,
    unsigned_xdr: "",
    risk_flags: [],
    summary: `Approve ${id}`,
    tx_hash: null,
    error_message: null,
    expires_at: "2026-01-02T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function makeSseEvent(id: string, summary: string): ApprovalSseEvent {
  return {
    approval_id: id,
    c_address: TEST_C_ADDR,
    status: "PENDING_APPROVAL",
    summary,
    tx_hash: null,
    risk_flags: [],
    timestamp: "2026-01-01T00:00:00Z",
  };
}

function createHarnessAdapter() {
  let accountData = makeAccountInfo();
  let approvalsData: ApprovalRecord[] = [];
  let activityData: WalletActivityItem[] = [];
  let emitSseEvent: ((ev: ApprovalSseEvent) => void) | null = null;

  const health: HealthResponse = {
    status: "ok",
    network: "testnet",
    rpc_healthy: true,
    protocol_version: 22,
    latest_ledger: 100,
    relayer_address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    relayer_balance_stroops: "1000000000",
    factory_contract_id: TEST_FACTORY,
    pulse_contract_id: null,
  };

  const snapshot: VaultStatusSnapshot = {
    status: "unlocked",
    identity: makeIdentity(),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  };

  const services: PlatformAdapter["services"] = {
    api: {
      getHealth: vi.fn(async () => health),
      getAccount: vi.fn(async () => accountData),
      listApprovals: vi.fn(async () => approvalsData),
      listAccountActivity: vi.fn(async () => activityData),
      listDapps: vi.fn(async () => []),
      listTokens: vi.fn(async () => []),
      subscribeApprovalStream: vi.fn((_c, _sign, onEvent) => {
        emitSseEvent = onEvent;
        return () => {
          emitSseEvent = null;
        };
      }),
    } as unknown as PlatformAdapter["services"]["api"],
    formatActionableError: (err: unknown) => String(err),
    isApiError: ((err: unknown) =>
      Boolean(
        err && typeof err === "object" && "status" in err,
      )) as PlatformAdapter["services"]["isApiError"],
    cryptoWorker: {
      onAutoLock: vi.fn(() => () => {}),
      getStatus: vi.fn(async () => snapshot),
      signAdminProof: vi.fn(async () => ({
        "x-turq-admin-c-address": TEST_C_ADDR,
        "x-turq-admin-timestamp": "1",
        "x-turq-admin-nonce": "nonce",
        "x-turq-admin-signature": "sig",
      })),
      unlockVault: vi.fn(async () => snapshot),
      lockVault: vi.fn(async () => ({ ...snapshot, status: "locked" as const })),
      wipeVault: vi.fn(async () => ({ ...snapshot, status: "no_vault" as const, identity: null })),
      setAutoLockMinutes: vi.fn(async (m: number) => ({ ...snapshot, autoLockMinutes: m })),
    } as unknown as PlatformAdapter["services"]["cryptoWorker"],
    loadStellarXdr: vi.fn(),
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getWebAppUrl: () => "http://localhost:3000",
    },
    qr: {
      generateQrMatrix: vi.fn(async () => ({ size: 1, margin: 2, rows: [[true]] })),
      generateQrSvg: vi.fn(async () => "<svg />"),
    },
    agentPrompt: { buildOneLineAgentPrompt: () => "prompt" },
    stroops: {
      STELLAR_TESTNET_PASSPHRASE: "Test SDF Network ; September 2015",
      NATIVE_XLM_SAC_TESTNET: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      formatAddressPillLabel: (a: string) => a,
      formatAddressPillActionText: () => "Copy",
      ACCOUNT_MENU_SR_LABEL: "Account menu",
      formatAccountMenuLabel: (a: string) => a,
      truncateStrKey: (a: string) => a,
      stellarExpertContractUrl: (a: string) => a,
      stellarLabTxUrl: (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`,
      orderedWalletBalances: (balances: AccountInfoResponse["balances"]) => balances,
      formatStroopsToUnits7: (stroops: string) => stroops,
      formatFriendlyAmount: (stroops: string) => stroops,
      friendlyAssetMeta: (_sac: string, asset: string) => ({
        symbol: asset,
        name: asset,
        badge: asset,
      }),
      friendlyRiskMeta: (flag: string) => ({ title: flag, description: flag }),
    } as unknown as PlatformAdapter["services"]["stroops"],
    toastQueue: {
      enqueueToast: (
        queue: ToastMessage[],
        next: Omit<ToastMessage, "durationMs"> & { durationMs?: number },
      ) => [...queue, { ...next, durationMs: next.durationMs ?? 4000 }],
      removeToast: (queue: ToastMessage[], id: string) => queue.filter((t) => t.id !== id),
    },
    walletRefresh: {
      createWalletDataRefresher,
      createSseRefreshScheduler: (opts) => createSseRefreshScheduler({ ...opts, debounceMs: 0 }),
    },
  };

  const surface: PlatformAdapter["surface"] = { surface: "web", isCompact: false };
  const assets: PlatformAdapter["assets"] = {
    resolveAssetUrl: (p) => p,
    Image: ({ alt }) => React.createElement("img", { alt }),
  };

  function makeAdapter(pathname: string, search = ""): PlatformAdapter {
    const searchParams = new URLSearchParams(search);
    return {
      navigation: {
        pathname,
        searchParams,
        fullPath: search ? `${pathname}?${search}` : pathname,
        params: {},
        push: vi.fn(),
        replace: vi.fn(),
        Link: ({ href, children, ...props }: PlatformLinkProps) =>
          React.createElement("a", { href, ...props }, children),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface,
      assets,
      services,
    };
  }

  return {
    makeAdapter,
    setNextData(next: {
      account?: AccountInfoResponse;
      approvals?: ApprovalRecord[];
      activity?: WalletActivityItem[];
    }) {
      if (next.account) accountData = next.account;
      if (next.approvals) approvalsData = next.approvals;
      if (next.activity) activityData = next.activity;
    },
    triggerSse(ev: ApprovalSseEvent) {
      emitSseEvent?.(ev);
    },
  };
}

describe("Platform and Wallet context render isolation", () => {
  let env: TestDomEnv;

  beforeEach(() => {
    mockPathname = "/";
    mockSearchParams = new URLSearchParams();
    mockParams = {};
    env = setupFakeDom();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("keeps PlatformServicesContext stable across WebPlatformProvider route changes without re-rendering service-only consumers or WalletProvider", async () => {
    const serviceRefs: PlatformServicesContextValue[] = [];
    let serviceOnlyRenders = 0;
    let optionalServiceRenders = 0;
    let navRenders = 0;
    let walletProviderCommits = 0;
    let latestPathname = "";

    const ServiceOnlyConsumer = memo(function ServiceOnlyConsumer() {
      const ctx = usePlatformServices();
      serviceRefs.push(ctx);
      serviceOnlyRenders += 1;
      return React.createElement("span", null, ctx.surface.surface);
    });

    const OptionalServiceConsumer = memo(function OptionalServiceConsumer() {
      const ctx = useOptionalPlatformServices();
      optionalServiceRenders += 1;
      return React.createElement("span", null, String(ctx?.surface.isCompact ?? false));
    });

    const NavConsumer = memo(function NavConsumer() {
      const nav = usePlatformNavigation();
      navRenders += 1;
      latestPathname = nav.fullPath;
      return React.createElement("span", null, nav.fullPath);
    });

    // Stable children element passed into WebPlatformProvider (mirrors Next.js layout).
    const stableTree = React.createElement(
      React.Fragment,
      null,
      React.createElement(
        Profiler,
        {
          id: "wallet-provider",
          onRender: () => {
            walletProviderCommits += 1;
          },
        },
        React.createElement(WalletProvider, null, React.createElement(ServiceOnlyConsumer)),
      ),
      React.createElement(OptionalServiceConsumer),
      React.createElement(NavConsumer),
    );

    let triggerRouteRender!: () => void;
    function RouteHost() {
      const [, setTick] = useState(0);
      triggerRouteRender = () => setTick((t) => t + 1);
      return React.createElement(WebPlatformProvider, null, stableTree);
    }

    await act(async () => {
      env.root.render(React.createElement(RouteHost));
      await Promise.resolve();
    });

    const initialWalletCommits = walletProviderCommits;
    const initialServiceRenders = serviceOnlyRenders;
    const initialOptionalRenders = optionalServiceRenders;
    const initialNavRenders = navRenders;

    // Simulate navigating across routes and query strings.
    await act(async () => {
      mockPathname = "/send";
      mockSearchParams = new URLSearchParams("asset=XLM");
      triggerRouteRender();
    });

    await act(async () => {
      mockPathname = "/explore";
      mockSearchParams = new URLSearchParams("q=pulse");
      triggerRouteRender();
    });

    expect(latestPathname).toBe("/explore?q=pulse");
    expect(navRenders).toBe(initialNavRenders + 2);
    expect(serviceOnlyRenders).toBe(initialServiceRenders);
    expect(optionalServiceRenders).toBe(initialOptionalRenders);
    expect(walletProviderCommits).toBe(initialWalletCommits);
    expect(serviceRefs.length).toBeGreaterThan(0);
    for (const ref of serviceRefs) {
      expect(ref).toBe(serviceRefs[0]);
    }
  });

  it("isolates modal toggles from data/auth/action consumers and keeps WalletActionsContext referentially stable", async () => {
    const harness = createHarnessAdapter();
    let authRenders = 0;
    let dataRenders = 0;
    let uiRenders = 0;
    let actionsRenders = 0;
    let latestActions: WalletActionsContextValue | null = null;
    const seenActionsRefs: WalletActionsContextValue[] = [];
    let latestPendingCount = 0;
    let latestReceiveOpen = false;

    const AuthConsumer = memo(function AuthConsumer() {
      const auth = useWalletAuth();
      authRenders += 1;
      return React.createElement("span", null, auth.status);
    });

    const DataConsumer = memo(function DataConsumer() {
      const data = useWalletData();
      dataRenders += 1;
      latestPendingCount = data.pendingCount;
      return React.createElement("span", null, String(data.pendingCount));
    });

    const UiConsumer = memo(function UiConsumer() {
      const ui = useWalletUi();
      uiRenders += 1;
      latestReceiveOpen = ui.receiveModalOpen;
      return React.createElement("span", null, String(ui.receiveModalOpen));
    });

    const ActionsConsumer = memo(function ActionsConsumer() {
      const actions = useWalletActions();
      actionsRenders += 1;
      latestActions = actions;
      seenActionsRefs.push(actions);
      return React.createElement("span", null, "actions");
    });

    await act(async () => {
      env.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.makeAdapter("/") },
          React.createElement(
            WalletProvider,
            null,
            React.createElement(AuthConsumer),
            React.createElement(DataConsumer),
            React.createElement(UiConsumer),
            React.createElement(ActionsConsumer),
          ),
        ),
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const baseAuth = authRenders;
    const baseData = dataRenders;
    const baseUi = uiRenders;
    const baseActions = actionsRenders;
    const initialActionsRef = latestActions!;

    // 1. Toggle receive, freeze, and tour modals -> only UiConsumer should re-render.
    await act(async () => {
      initialActionsRef.openReceiveModal();
    });
    expect(latestReceiveOpen).toBe(true);

    await act(async () => {
      initialActionsRef.closeReceiveModal();
    });
    expect(latestReceiveOpen).toBe(false);

    await act(async () => {
      initialActionsRef.openFreezeModal();
    });
    await act(async () => {
      initialActionsRef.closeFreezeModal();
    });

    expect(uiRenders).toBe(baseUi + 4);
    expect(dataRenders).toBe(baseData);
    expect(authRenders).toBe(baseAuth);
    expect(actionsRenders).toBe(baseActions);

    // 2. Trigger SSE data update -> only DataConsumer should re-render.
    const uiBeforeSse = uiRenders;
    harness.setNextData({
      account: makeAccountInfo({ is_frozen: true }),
      approvals: [makeApproval("apr_1"), makeApproval("apr_2")],
    });
    await act(async () => {
      harness.triggerSse(makeSseEvent("apr_1", "Transfer 1 XLM"));
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(latestPendingCount).toBe(2);
    expect(dataRenders).toBeGreaterThan(baseData);
    expect(uiRenders).toBe(uiBeforeSse);
    expect(authRenders).toBe(baseAuth);
    expect(actionsRenders).toBe(baseActions);

    // Actions context identity never changed.
    expect(seenActionsRefs.length).toBeGreaterThan(0);
    for (const ref of seenActionsRefs) {
      expect(ref).toBe(initialActionsRef);
    }
  });

  it("prevents WalletShell layout and children from re-rendering on modal toggles and pending-count updates", async () => {
    const harness = createHarnessAdapter();
    let shellChildRenders = 0;
    let receiveModalRenders = 0;
    let latestActions: WalletActionsContextValue | null = null;

    const ShellChild = memo(function ShellChild() {
      shellChildRenders += 1;
      latestActions = useWalletActions();
      return React.createElement("div", null, "WORKSPACE");
    });

    const MockReceiveModal = () => {
      receiveModalRenders += 1;
      return React.createElement("div", null, "RECEIVE_MODAL");
    };

    const MockNoop = () => null;

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={harness.makeAdapter("/")}>
          <WalletProvider>
            <WalletShell
              components={{
                FullPauseApprovalView: MockNoop,
                FullTxApprovalView: MockNoop,
                OnboardingStudio: MockNoop,
                ReceiveModal: MockReceiveModal,
                WalletTour: MockNoop,
              }}
            >
              <ShellChild />
            </WalletShell>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const childRendersBefore = shellChildRenders;

    // Toggle receive modal open/closed -> ReceiveModal mounts, ShellChild stays idle.
    await act(async () => {
      latestActions!.openReceiveModal();
    });
    expect(receiveModalRenders).toBe(1);
    expect(shellChildRenders).toBe(childRendersBefore);

    await act(async () => {
      latestActions!.closeReceiveModal();
    });
    expect(shellChildRenders).toBe(childRendersBefore);

    // Push pending approvals via SSE -> badge/banner update, ShellChild stays idle.
    harness.setNextData({
      approvals: [makeApproval("apr_pending_1")],
    });
    await act(async () => {
      harness.triggerSse(makeSseEvent("apr_pending_1", "Swap"));
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(shellChildRenders).toBe(childRendersBefore);
  });

  it("falls back to bare WalletContext for all four domain hooks when rendered without WalletProvider", async () => {
    const openReceiveModal = vi.fn();
    const mockLegacy = {
      surface: "web",
      isCompact: false,
      status: "unlocked",
      identity: makeIdentity(),
      pendingCount: 3,
      receiveModalOpen: true,
      openReceiveModal,
    } as unknown as WalletContextValue;

    let observed = "";
    function BareConsumer() {
      const auth = useWalletAuth();
      const data = useWalletData();
      const ui = useWalletUi();
      const actions = useWalletActions();
      observed = `${auth.status}:${data.pendingCount}:${ui.receiveModalOpen}:${actions.openReceiveModal === openReceiveModal}`;
      return React.createElement("span", null, observed);
    }

    await act(async () => {
      env.root.render(
        React.createElement(
          WalletContext.Provider,
          { value: mockLegacy },
          React.createElement(BareConsumer),
        ),
      );
    });

    expect(observed).toBe("unlocked:3:true:true");
  });

  it("keeps migrated PortfolioView and AgentsView idle on modal toggles", async () => {
    const harness = createHarnessAdapter();
    let portfolioCommits = 0;
    let agentsCommits = 0;
    let latestActions: WalletActionsContextValue | null = null;

    const ActionsGrabber = memo(function ActionsGrabber() {
      latestActions = useWalletActions();
      return null;
    });

    const MemoPortfolio = memo(PortfolioView);
    const MemoAgents = memo(AgentsView);

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={harness.makeAdapter("/")}>
          <WalletProvider>
            <ActionsGrabber />
            <Profiler
              id="portfolio-view"
              onRender={() => {
                portfolioCommits += 1;
              }}
            >
              <MemoPortfolio />
            </Profiler>
            <Profiler
              id="agents-view"
              onRender={() => {
                agentsCommits += 1;
              }}
            >
              <MemoAgents />
            </Profiler>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const basePortfolioCommits = portfolioCommits;
    const baseAgentsCommits = agentsCommits;
    expect(basePortfolioCommits).toBeGreaterThan(0);
    expect(baseAgentsCommits).toBeGreaterThan(0);

    await act(async () => {
      latestActions!.openReceiveModal();
    });
    await act(async () => {
      latestActions!.closeReceiveModal();
    });
    await act(async () => {
      latestActions!.openFreezeModal();
    });
    await act(async () => {
      latestActions!.closeFreezeModal();
    });
    await act(async () => {
      latestActions!.startTour();
    });
    await act(async () => {
      latestActions!.closeTour();
    });

    expect(portfolioCommits).toBe(basePortfolioCommits);
    expect(agentsCommits).toBe(baseAgentsCommits);
  });

  it("keeps migrated ExploreView, AuditView, and TurqConnectView idle on modal toggles and unrelated SSE data updates", async () => {
    const harness = createHarnessAdapter();
    let exploreCommits = 0;
    let auditCommits = 0;
    let connectCommits = 0;
    let latestActions: WalletActionsContextValue | null = null;
    let latestPendingCount = 0;

    const ActionsGrabber = memo(function ActionsGrabber() {
      latestActions = useWalletActions();
      return null;
    });

    const DataObserver = memo(function DataObserver() {
      latestPendingCount = useWalletData().pendingCount;
      return null;
    });

    const MemoExplore = memo(ExploreView);
    const MemoAudit = memo(AuditView);
    const MemoTurqConnect = memo(TurqConnectView);

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={harness.makeAdapter("/explore")}>
          <WalletProvider>
            <ActionsGrabber />
            <DataObserver />
            <Profiler
              id="explore-view"
              onRender={() => {
                exploreCommits += 1;
              }}
            >
              <MemoExplore />
            </Profiler>
            <Profiler
              id="audit-view"
              onRender={() => {
                auditCommits += 1;
              }}
            >
              <MemoAudit />
            </Profiler>
            <Profiler
              id="turq-connect-view"
              onRender={() => {
                connectCommits += 1;
              }}
            >
              <MemoTurqConnect defaultMode="connect" />
            </Profiler>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const baseExploreCommits = exploreCommits;
    const baseAuditCommits = auditCommits;
    const baseConnectCommits = connectCommits;
    expect(baseExploreCommits).toBeGreaterThan(0);
    expect(baseAuditCommits).toBeGreaterThan(0);
    expect(baseConnectCommits).toBeGreaterThan(0);

    // 1. Toggle modals -> all three views stay completely idle.
    await act(async () => {
      latestActions!.openReceiveModal();
    });
    await act(async () => {
      latestActions!.closeReceiveModal();
    });
    await act(async () => {
      latestActions!.openFreezeModal();
    });
    await act(async () => {
      latestActions!.closeFreezeModal();
    });

    expect(exploreCommits).toBe(baseExploreCommits);
    expect(auditCommits).toBe(baseAuditCommits);
    expect(connectCommits).toBe(baseConnectCommits);

    // 2. Push SSE approval & account update -> WalletDataContext updates,
    //    but ExploreView, AuditView, and TurqConnectView stay completely idle.
    harness.setNextData({
      account: makeAccountInfo({ is_frozen: true }),
      approvals: [makeApproval("apr_iso_1"), makeApproval("apr_iso_2")],
    });
    await act(async () => {
      harness.triggerSse(makeSseEvent("apr_iso_1", "Transfer 5 XLM"));
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(latestPendingCount).toBe(2);
    expect(exploreCommits).toBe(baseExploreCommits);
    expect(auditCommits).toBe(baseAuditCommits);
    expect(connectCommits).toBe(baseConnectCommits);
  });
});
