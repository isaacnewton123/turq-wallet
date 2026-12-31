import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  PlatformAdapterProvider,
  WalletActionsContext,
  WalletAuthContext,
  WalletDataContext,
  createDefaultPlatformServices,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
} from "../../index";
import type { ApprovalRecord, ScopedTokenSummary } from "../../types";
import { formatActivityDate } from "../views/portfolio-view";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

class FakeEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: FakeElement | null = null;
  currentTarget: FakeElement | null = null;

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
    this.type = type;
    this.bubbles = init?.bubbles ?? true;
    this.cancelable = init?.cancelable ?? true;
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

  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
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

  insertBefore<T extends FakeNode>(child: T, refNode: FakeNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const idx = refNode ? this.childNodes.indexOf(refNode) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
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
}

class FakeText extends FakeNode {
  private _text: string;
  constructor(text: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this._text = text;
  }
  get nodeValue(): string {
    return this._text;
  }
  set nodeValue(v: string) {
    this._text = String(v);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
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
  addEventListener() {}
  removeEventListener() {}
  focus() {}
}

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
  createTextNode(text: string) {
    return new FakeText(text, this);
  }
  addEventListener() {}
  removeEventListener() {}
}

function installDomEnv() {
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const win = {
    document: doc,
    Event: FakeEvent,
    HTMLElement: FakeElement,
    HTMLIFrameElement: class HTMLIFrameElement extends FakeElement {},
    Node: FakeNode,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  doc.defaultView = win;

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    Node: globalThis.Node,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    HTMLElement: FakeElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const root: Root = createRoot(container as unknown as Element);

  return {
    root,
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, prev);
    },
  };
}

function makeApproval(id: string, status: ApprovalRecord["status"]): ApprovalRecord {
  return {
    approval_id: id,
    c_address: WALLET_C,
    token_id: "tok_1",
    kind: "transfer",
    status,
    asset_or_contract: WALLET_C,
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

function makeToken(id: string, revokedAt: string | null = null): ScopedTokenSummary {
  return {
    token_id: id,
    label: `Agent ${id}`,
    c_address: WALLET_C,
    scopes: ["read:balances"],
    per_tx_limit_stroops: "250000000",
    daily_limit_stroops: "1000000000",
    daily_spent_or_pending_stroops: "0",
    allowed_recipients: [],
    allowed_contracts: [],
    expires_at: "2026-12-31T00:00:00Z",
    revoked_at: revokedAt,
    created_at: "2026-01-01T00:00:00Z",
  };
}

describe("hot view memoization", () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await env.cleanup();
  });

  it("reuses a single cached Intl.DateTimeFormat instance across formatActivityDate calls", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");

    const timestamps = [
      "2026-01-01T10:00:00Z",
      "2026-01-02T11:30:00Z",
      "2026-01-03T14:45:00Z",
      "2026-01-04T18:15:00Z",
      "2026-01-05T22:00:00Z",
    ];

    const results = timestamps.map((iso) => formatActivityDate(iso));
    for (const formatted of results) {
      expect(formatted.length).toBeGreaterThan(0);
    }
    expect(formatActivityDate("not-a-date")).toBe("");

    // Constructed lazily at most once across all rows and subsequent calls.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);

    const callsAfterFirstBatch = spy.mock.calls.length;
    for (const iso of timestamps) {
      formatActivityDate(iso);
    }
    expect(spy.mock.calls.length).toBe(callsAfterFirstBatch);
  });

  it("memoizes pendingApprovals, historyApprovals, and activeTokensCount in AgentsView", async () => {
    const initialTokens: ScopedTokenSummary[] = [
      makeToken("tok_active_1", null),
      makeToken("tok_revoked_1", "2026-01-02T00:00:00Z"),
    ];
    const tokensFilterSpy = vi.spyOn(initialTokens, "filter");

    const initialApprovals: ApprovalRecord[] = [
      makeApproval("apr_1", "PENDING_APPROVAL"),
      makeApproval("apr_2", "APPROVED_SETTLED"),
    ];
    const approvalsFilterSpy = vi.spyOn(initialApprovals, "filter");

    const api = {
      listTokens: vi.fn(async () => initialTokens),
    } as unknown as PlatformApiClient;
    const cryptoWorker = {
      signAdminProof: vi.fn(async () => ({
        "x-turq-admin-c-address": WALLET_C,
        "x-turq-admin-timestamp": "1",
        "x-turq-admin-nonce": "nonce",
        "x-turq-admin-signature": "sig",
      })),
    } as unknown as PlatformCryptoWorker;

    const adapter: PlatformAdapter = {
      navigation: {
        pathname: "/agents",
        searchParams: new URLSearchParams(),
        fullPath: "/agents",
        params: {},
        push: vi.fn(),
        replace: vi.fn(),
        Link: ({ href, children, ...props }: PlatformLinkProps) =>
          React.createElement("a", { href, ...props }, children),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface: { surface: "web", isCompact: false },
      assets: {
        resolveAssetUrl: (p) => p,
        Image: ({ alt }: PlatformImageProps) => React.createElement("img", { alt }),
      },
      services: createDefaultPlatformServices({
        api,
        formatActionableError: (err) => String(err),
        isApiError: ((err: unknown) =>
          Boolean(
            err && typeof err === "object" && "status" in err,
          )) as PlatformAdapter["services"]["isApiError"],
        cryptoWorker,
        runtime: {
          getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
          getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
          getWebAppUrl: () => "http://localhost:3000",
        },
        agentPrompt: { buildOneLineAgentPrompt: () => "prompt" },
      }),
    };

    const actionsValue = {
      openFreezeModal: vi.fn(),
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    } as unknown as WalletActionsContextValue;

    const makeAuth = (isCompact: boolean): WalletAuthContextValue =>
      ({
        surface: "web",
        isCompact,
        status: "unlocked",
        identity: {
          c_address: WALLET_C,
          public_key_hex: "aa".repeat(32),
          public_key_sha256_hex: "bb".repeat(32),
          deploy_salt_hex: "cc".repeat(32),
          created_at: "2026-01-01T00:00:00Z",
        },
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
        health: null,
        endpoints: {
          apiUrl: "http://127.0.0.1:4000",
          rpcUrl: "https://rpc.example",
          webAppUrl: "http://localhost:3000",
        },
        factoryContractId: null,
        pulseContractId: null,
        relayerGAddress: null,
        onboardingCompletePending: false,
      }) as WalletAuthContextValue;

    const makeData = (approvals: ApprovalRecord[]): WalletDataContextValue => ({
      accountInfo: null,
      approvals,
      pendingCount: approvals.filter((a) => a.status === "PENDING_APPROVAL").length,
      activity: [],
    });

    const initialData = makeData(initialApprovals);
    approvalsFilterSpy.mockClear();

    const renderWith = async (auth: WalletAuthContextValue, data: WalletDataContextValue) => {
      await act(async () => {
        env.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletAuthContext value={auth}>
              <WalletDataContext value={data}>
                <WalletActionsContext value={actionsValue}>
                  <AgentsView />
                </WalletActionsContext>
              </WalletDataContext>
            </WalletAuthContext>
          </PlatformAdapterProvider>,
        );
        await new Promise((r) => setTimeout(r, 20));
      });
    };

    await renderWith(makeAuth(false), initialData);

    // Initial render filters approvals twice (pending + history) and loaded tokens once.
    expect(approvalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);

    // Re-render AgentsView due to an unrelated auth prop change (isCompact)
    // with the same approvals and tokens references -> zero extra filter calls.
    await renderWith(makeAuth(true), initialData);
    expect(approvalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);

    // Update approvals to a new array -> new approvals array is filtered, tokens stay memoized.
    const nextApprovals: ApprovalRecord[] = [
      ...initialApprovals,
      makeApproval("apr_3", "PENDING_APPROVAL"),
    ];
    const nextApprovalsFilterSpy = vi.spyOn(nextApprovals, "filter");
    const nextData: WalletDataContextValue = {
      accountInfo: null,
      approvals: nextApprovals,
      pendingCount: 2,
      activity: [],
    };

    await renderWith(makeAuth(true), nextData);
    expect(nextApprovalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);
  });
});
