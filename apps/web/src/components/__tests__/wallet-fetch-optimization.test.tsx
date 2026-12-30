import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApproveDetailView,
  PlatformAdapterProvider,
  SettingsView,
  WalletContext,
  WalletProvider,
  useWallet,
  type PlatformAdapter,
  type PlatformLinkProps,
  type RuntimeEndpointConfig,
  type WalletContextValue,
  type WalletSurface,
} from "@turq/wallet-ui";
import type {
  AccountInfoResponse,
  ApprovalItemResponse,
  ApprovalRecord,
  DeployAccountResponse,
  HealthResponse,
  PublicWalletIdentity,
  ToastMessage,
  VaultStatusSnapshot,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  createSseRefreshScheduler,
  createWalletDataRefresher,
} from "@turq/wallet-core/wallet-refresh";

const TEST_C_OLD = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const TEST_C_NEW = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TEST_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY";
const TEST_PK_HEX = "aa".repeat(64);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
  value = "";
  checked = false;
  disabled = false;
  type = "";
  className = "";
  id = "";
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
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name === "disabled") this.disabled = true;
    if (name === "type") this.type = String(value);
    if (name === "value") this.value = String(value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  focus() {}
  blur() {}
  scrollIntoView() {}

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

  getElementById(id: string): FakeElement | null {
    return this.body.findAll((el) => el.id === id)[0] ?? null;
  }
}

interface TestDomEnv {
  doc: FakeDocument;
  container: FakeElement;
  root: Root;
  cleanup: () => Promise<void>;
}

function setupFakeDom(): TestDomEnv {
  class FakeIFrameElement extends FakeElement {}
  class FakeShadowRoot extends FakeNode {}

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

  const root = createRoot(container as unknown as Element);

  return {
    doc,
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}

function makeIdentity(cAddress: string, factoryId = TEST_FACTORY): PublicWalletIdentity {
  return {
    c_address: cAddress,
    public_key_hex: TEST_PK_HEX,
    public_key_sha256_hex: "bb".repeat(32),
    deploy_salt_hex: "cc".repeat(32),
    factory_contract_id: factoryId,
  };
}

function makeHealth(protocolVersion = 30): HealthResponse {
  return {
    status: "ok",
    network: "testnet",
    protocol_version: protocolVersion,
    rpc_healthy: true,
    latest_ledger: 1000,
    relayer_address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    relayer_balance_stroops: "10000000000",
    factory_contract_id: TEST_FACTORY,
    pulse_contract_id: null,
  };
}

function makeAccount(cAddress: string, deployed = true): AccountInfoResponse {
  return {
    c_address: cAddress,
    network: "testnet",
    deployed,
    is_frozen: false,
    ml_dsa_public_key_hex: TEST_PK_HEX,
    max_per_tx_stroops: null,
    balances: [],
  };
}

function makeApproval(
  id: string,
  status: ApprovalRecord["status"],
  updatedAt: string,
  cAddress = TEST_C_OLD,
): ApprovalRecord {
  return {
    approval_id: id,
    c_address: cAddress,
    token_id: "tok_1",
    kind: "transfer",
    status,
    asset_or_contract: "CXLM",
    method: "transfer",
    recipient: "CRECIPIENT",
    amount_stroops: "10000000",
    args_json: [],
    unsigned_xdr: "AAAA",
    risk_flags: [],
    summary: `Transfer ${id}`,
    tx_hash: status === "APPROVED_SETTLED" ? "tx_hash_123" : null,
    error_message: null,
    created_at: "2026-01-01T00:00:00Z",
    expires_at: "2026-01-01T01:00:00Z",
    updated_at: updatedAt,
  };
}

function makeApprovalItem(
  id: string,
  status: ApprovalRecord["status"],
  updatedAt: string,
  cAddress = TEST_C_OLD,
): ApprovalItemResponse {
  return {
    ...makeApproval(id, status, updatedAt, cAddress),
    network_passphrase: "Test SDF Network ; September 2015",
    ml_dsa_pk_hex: TEST_PK_HEX,
  };
}

function createHarnessAdapter(options?: {
  surface?: WalletSurface;
  initialStatus?: VaultStatusSnapshot;
  withEndpoints?: boolean;
  initialApiUrl?: string;
  emitSubscribeOnSave?: "sync" | "after" | "none";
  approvalId?: string;
}) {
  const surface = options?.surface ?? "web";
  const initialApiUrl = options?.initialApiUrl ?? "https://api.turqwallet.xyz";
  const emitSubscribeOnSave = options?.emitSubscribeOnSave ?? "sync";
  const initialSnapshot: VaultStatusSnapshot = options?.initialStatus ?? {
    status: "unlocked",
    identity: makeIdentity(TEST_C_OLD),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  };

  let storedEndpoints: RuntimeEndpointConfig = {
    apiUrl: initialApiUrl,
    rpcUrl: "https://soroban-testnet.stellar.org",
    webAppUrl: "https://app.turqwallet.xyz",
  };
  const endpointListeners = new Set<(next: RuntimeEndpointConfig) => void>();

  const toastsRecorded: Array<{ kind: string; text: string }> = [];

  const getHealth = vi.fn(async (baseUrl?: string) => {
    void baseUrl;
    return makeHealth(30);
  });
  const getAccount = vi.fn(async (cAddress: string, signal?: AbortSignal) => {
    void signal;
    return makeAccount(cAddress, true);
  });
  const listApprovals = vi.fn(
    async (
      cAddress: string,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
      status?: string,
      signal?: AbortSignal,
    ): Promise<ApprovalRecord[]> => {
      void status;
      void signal;
      await signAdmin("GET", `/api/v1/approvals/${cAddress}`, "");
      return [];
    },
  );
  const listAccountActivity = vi.fn(
    async (
      cAddress: string,
      limit?: number,
      signal?: AbortSignal,
    ): Promise<WalletActivityItem[]> => {
      void cAddress;
      void limit;
      void signal;
      return [];
    },
  );
  const deployAccount = vi.fn(async (pkHex: string): Promise<DeployAccountResponse> => {
    void pkHex;
    return {
      c_address: TEST_C_OLD,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_deploy",
    };
  });
  const getApprovalItem = vi.fn(
    async (
      approvalId: string,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
    ): Promise<ApprovalItemResponse> => {
      await signAdmin("GET", `/api/v1/approvals/item/${approvalId}`, "");
      return makeApprovalItem(approvalId, "PENDING_APPROVAL", "2026-01-01T00:00:00Z");
    },
  );
  const submitApproval = vi.fn(async (approvalId: string, signedTxXdr: string) => {
    void signedTxXdr;
    return {
      approval: makeApproval(approvalId, "APPROVED_SETTLED", "2026-01-01T00:05:00Z"),
      stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_hash_123",
    };
  });
  const rejectApproval = vi.fn(
    async (
      approvalId: string,
      reason: string | undefined,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
    ) => {
      await signAdmin("POST", `/api/v1/approvals/${approvalId}/reject`, JSON.stringify({ reason }));
      return makeApproval(approvalId, "REJECTED", "2026-01-01T00:05:00Z");
    },
  );
  const subscribeApprovalStream = vi.fn(
    (cAddress: string, signAdmin: (m: string, p: string, b: string) => Promise<unknown>) => {
      void signAdmin("GET", `/api/v1/approvals/${cAddress}/stream`, "");
      return () => {};
    },
  );

  const signAdminProof = vi.fn(async () => ({
    address: TEST_C_OLD,
    timestamp: 1_700_000_000,
    nonce: "nonce_1",
    signatureHex: "cc".repeat(32),
  }));
  const signSorobanAuth = vi.fn(async () => "dd".repeat(32));
  const createOrImportVault = vi.fn(async (): Promise<VaultStatusSnapshot> => ({
    status: "unlocked",
    identity: makeIdentity(TEST_C_NEW),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  }));
  const rebindFactory = vi.fn(async (): Promise<VaultStatusSnapshot> => ({
    status: "unlocked",
    identity: makeIdentity(TEST_C_NEW),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  }));

  const endpointsAdapter = options?.withEndpoints
    ? {
        load: vi.fn(async () => ({ ...storedEndpoints })),
        save: vi.fn(async (next: Partial<RuntimeEndpointConfig>) => {
          storedEndpoints = {
            apiUrl: (next.apiUrl ?? storedEndpoints.apiUrl).trim().replace(/\/+$/, ""),
            rpcUrl: (next.rpcUrl ?? storedEndpoints.rpcUrl).trim().replace(/\/+$/, ""),
            webAppUrl: (next.webAppUrl ?? storedEndpoints.webAppUrl).trim().replace(/\/+$/, ""),
          };
          if (emitSubscribeOnSave === "sync") {
            for (const listener of [...endpointListeners]) {
              listener({ ...storedEndpoints });
            }
          } else if (emitSubscribeOnSave === "after") {
            setTimeout(() => {
              for (const listener of [...endpointListeners]) {
                listener({ ...storedEndpoints });
              }
            }, 0);
          }
          return { ...storedEndpoints };
        }),
        getCached: vi.fn(() => ({ ...storedEndpoints })),
        subscribeChanged: vi.fn((listener: (next: RuntimeEndpointConfig) => void) => {
          endpointListeners.add(listener);
          return () => {
            endpointListeners.delete(listener);
          };
        }),
        defaults: {
          prodApiUrl: "https://api.turqwallet.xyz",
          localApiUrl: "http://127.0.0.1:4000",
          testnetRpcUrl: "https://soroban-testnet.stellar.org",
        },
      }
    : undefined;

  const adapter: PlatformAdapter = {
    navigation: {
      pathname: options?.approvalId ? `/approve/${options.approvalId}` : "/",
      searchParams: new URLSearchParams(),
      fullPath: options?.approvalId ? `/approve/${options.approvalId}` : "/",
      params: options?.approvalId ? { approvalId: options.approvalId } : {},
      push: vi.fn(),
      replace: vi.fn(),
      Link: ({ href, children, ...props }: PlatformLinkProps) =>
        React.createElement("a", { href, ...props }, children),
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    surface: { surface, isCompact: surface !== "web" },
    assets: {
      resolveAssetUrl: (p: string) => p,
      Image: ({ alt }: { alt: string }) => React.createElement("img", { alt }),
    },
    extension: endpointsAdapter ? { endpoints: endpointsAdapter } : undefined,
    services: {
      api: {
        getHealth,
        deployAccount,
        fundAccount: vi.fn(),
        getAccount,
        listAccountActivity,
        sponsorTx: vi.fn(),
        auditClassicAccount: vi.fn(),
        listDapps: vi.fn(),
        listTokens: vi.fn(),
        createScopedToken: vi.fn(),
        revokeToken: vi.fn(),
        listApprovals,
        getApprovalItem,
        submitApproval,
        rejectApproval,
        freezeWallet: vi.fn(),
        getPairingSession: vi.fn(),
        approvePairing: vi.fn(),
        rejectPairing: vi.fn(),
        subscribeApprovalStream,
      },
      formatActionableError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
      isApiError: (err: unknown): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: {
        onAutoLock: vi.fn(() => () => {}),
        getStatus: vi.fn(async () => initialSnapshot),
        generateMnemonic: vi.fn(),
        previewIdentity: vi.fn(),
        createOrImportVault,
        unlockVault: vi.fn(),
        lockVault: vi.fn(),
        setAutoLockMinutes: vi.fn(),
        rebindFactory,
        exportMnemonic: vi.fn(),
        wipeVault: vi.fn(),
        signSorobanAuth,
        signOffchainMessage: vi.fn(),
        signAdminProof,
      },
      loadStellarXdr: vi.fn(async () => ({
        deriveBootstrapFactoryId: () => TEST_FACTORY,
        encodeTypedScVal: vi.fn(),
        runRecordingSimulation: vi.fn(),
        signAndEnforceEnvelope: vi.fn(async () => ({
          recordingTxXdr: "REC",
          enforcingTxXdr: "ENF",
          minResourceFeeStroops: "100",
          latestLedger: 100,
          expirationLedger: 200,
          returnValue: null,
        })),
        resolveExpirationLedger: vi.fn(async () => 200),
        buildClassicMigrationXdrAndCli: vi.fn(),
        inspectSorobanTransactionAuthXdr: vi.fn(() => ({
          ok: true as const,
          data: {
            networkPassphrase: "Test SDF Network ; September 2015",
            networkLabel: "Stellar Testnet (Verified)",
            networkMatchesExpected: true,
            outerContractId: "CXLM",
            outerMethod: "transfer",
            outerArgs: [],
            entries: [],
            risks: {
              isHighRisk: false,
              warnings: [],
            },
          },
        })),
      })) as unknown as PlatformAdapter["services"]["loadStellarXdr"],
      runtime: {
        getStellarRpcUrl: () => storedEndpoints.rpcUrl,
        getTurqApiBaseUrl: () => storedEndpoints.apiUrl,
        getWebAppUrl: () => storedEndpoints.webAppUrl,
      },
      qr: {
        generateQrMatrix: vi.fn(async () => ({ size: 1, margin: 2, rows: [[true]] })),
        generateQrSvg: vi.fn(async () => "<svg/>"),
      },
      agentPrompt: { buildOneLineAgentPrompt: vi.fn(() => "") },
      stroops: {
        NATIVE_XLM_SAC_TESTNET: "CXLM",
        USDC_ISSUER_TESTNET: "GUSDC",
        STELLAR_TESTNET_PASSPHRASE: "Test SDF Network ; September 2015",
        STELLAR_LAB_TESTNET_IMPORT_URL: "https://lab.stellar.org",
        parseUnits7ToStroops: vi.fn(() => 10_000_000n),
        formatStroopsToUnits7: (s: string | bigint) => String(s),
        formatFriendlyAmount: (s: string | bigint) => String(s),
        friendlyAssetMeta: () => ({ symbol: "XLM", name: "Stellar Lumens" }),
        friendlyApprovalStatus: (s: ApprovalRecord["status"]) => s,
        friendlyRiskMeta: (f: string) => ({ title: f, description: f }),
        orderedWalletBalances: (b) => b,
        truncateStrKey: (s: string) => s,
        ACCOUNT_MENU_SR_LABEL: "Account",
        formatAddressPillLabel: (s: string) => s,
        formatAddressPillActionText: () => "Copy",
        formatAccountMenuLabel: (s: string) => s,
        isValidCAddress: () => true,
        isValidGAddress: () => true,
        isValidRecipientAddress: () => true,
        stellarLabTxUrl: (h: string) => `https://stellar.expert/${h}`,
        stellarExpertTxUrl: (h: string) => `https://stellar.expert/${h}`,
        stellarExpertContractUrl: (c: string) => `https://stellar.expert/${c}`,
        stellarExpertAccountUrl: (g: string) => `https://stellar.expert/${g}`,
      },
      toastQueue: {
        enqueueToast: (queue: ToastMessage[], next) => {
          toastsRecorded.push({ kind: next.kind, text: next.text });
          return [...queue, { ...next, durationMs: next.durationMs ?? 4000 }];
        },
        removeToast: (queue: ToastMessage[], id: string) => queue.filter((t) => t.id !== id),
      },
      walletRefresh: {
        createWalletDataRefresher,
        createSseRefreshScheduler,
      },
    },
  };

  return {
    adapter,
    mocks: {
      getHealth,
      getAccount,
      listApprovals,
      listAccountActivity,
      deployAccount,
      getApprovalItem,
      submitApproval,
      rejectApproval,
      subscribeApprovalStream,
      signAdminProof,
      signSorobanAuth,
      createOrImportVault,
      rebindFactory,
      endpointsAdapter,
    },
    toastsRecorded,
    emitCrossTabEndpoints(next: RuntimeEndpointConfig) {
      storedEndpoints = { ...next };
      for (const listener of [...endpointListeners]) {
        listener({ ...next });
      }
    },
  };
}

let env: TestDomEnv | null = null;

beforeEach(() => {
  env = setupFakeDom();
});

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("wallet UI fetch parallelization and deduplication (web)", () => {
  it("runs refreshHealth and refreshWalletData concurrently in refreshWalletState when unlocked", async () => {
    const harness = createHarnessAdapter();
    let latestWallet: WalletContextValue | null = null;
    function Capture() {
      latestWallet = useWallet();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.signAdminProof.mockClear();

    const callOrder: string[] = [];
    const healthDeferred = createDeferred<HealthResponse>();
    const accountDeferred = createDeferred<AccountInfoResponse>();
    const approvalsDeferred = createDeferred<ApprovalRecord[]>();
    const activityDeferred = createDeferred<WalletActivityItem[]>();

    harness.mocks.getHealth.mockImplementation(() => {
      callOrder.push("getHealth:start");
      return healthDeferred.promise;
    });
    harness.mocks.getAccount.mockImplementation(() => {
      callOrder.push("getAccount:start");
      return accountDeferred.promise;
    });
    harness.mocks.listApprovals.mockImplementation(async (cAddress, signAdmin) => {
      callOrder.push("listApprovals:start");
      await signAdmin("GET", `/api/v1/approvals/${cAddress}`, "");
      return approvalsDeferred.promise;
    });
    harness.mocks.listAccountActivity.mockImplementation(() => {
      callOrder.push("listAccountActivity:start");
      return activityDeferred.promise;
    });

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latestWallet!.refreshWalletState();
      await Promise.resolve();
    });

    // All 4 independent network calls start before getHealth resolves
    expect(callOrder).toEqual([
      "getHealth:start",
      "getAccount:start",
      "listApprovals:start",
      "listAccountActivity:start",
    ]);

    healthDeferred.resolve(makeHealth(30));
    accountDeferred.resolve(makeAccount(TEST_C_OLD, true));
    approvalsDeferred.resolve([]);
    activityDeferred.resolve([]);

    await act(async () => {
      await refreshPromise;
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);
  });

  it("keeps sequential refreshHealth and error toast when identity is absent", async () => {
    const harness = createHarnessAdapter({
      initialStatus: {
        status: "locked",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    let latestWallet: WalletContextValue | null = null;
    function Capture() {
      latestWallet = useWallet();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;
    harness.mocks.getHealth.mockRejectedValueOnce(new Error("Offline"));

    await act(async () => {
      await latestWallet!.refreshWalletState();
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(0);
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "error",
        text: "Unable to reach turq-server. Check that the backend is running on port 4000.",
      },
    ]);
  });

  it("issues a single post-deploy refreshWalletData wave in createOrRestoreAndDeploy and deployCurrentAccount", async () => {
    const harness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_1",
    });

    const seenSignals: AbortSignal[] = [];
    harness.mocks.getAccount.mockImplementation(async (cAddress, signal) => {
      if (signal) seenSignals.push(signal);
      return makeAccount(cAddress, true);
    });

    let latestWallet: WalletContextValue | null = null;
    function Capture() {
      latestWallet = useWallet();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.signAdminProof.mockClear();

    await act(async () => {
      await latestWallet!.createOrRestoreAndDeploy({
        mnemonicPhrase: "test ".repeat(24).trim(),
        passphrase: "strong-passphrase",
      });
    });

    // Only the activeCAddress effect runs refreshWalletData (1 wave, 0 aborts)
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
    expect(seenSignals.filter((s) => s.aborted)).toHaveLength(0);

    // Re-deploying the same unlocked c_address still refreshes explicitly so accountInfo.deployed updates
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: true,
      tx_hash: "tx_2",
    });

    await act(async () => {
      await latestWallet!.deployCurrentAccount();
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);

    // Re-deploying to a new c_address lets the activeCAddress effect own the single refresh wave
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_OLD,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_3",
    });
    harness.mocks.rebindFactory.mockResolvedValueOnce({
      status: "unlocked",
      identity: makeIdentity(TEST_C_OLD),
      autoLockMinutes: 15,
      wasmVersion: "0.1.0",
    });

    await act(async () => {
      await latestWallet!.deployCurrentAccount();
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledWith(TEST_C_OLD, expect.any(AbortSignal));
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
  });

  it("still refreshes explicitly after createOrRestoreAndDeploy on confirm surface", async () => {
    const harness = createHarnessAdapter({
      surface: "confirm",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_confirm",
    });

    let latestWallet: WalletContextValue | null = null;
    function Capture() {
      latestWallet = useWallet();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    await act(async () => {
      await latestWallet!.createOrRestoreAndDeploy({
        mnemonicPhrase: "test ".repeat(24).trim(),
        passphrase: "strong-passphrase",
      });
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
  });

  it("triggers 0 getApprovalItem or signAdminProof calls on unrelated approvals updates and local mutations", async () => {
    const harness = createHarnessAdapter({ approvalId: "apr_1" });
    const initialApproval = makeApproval("apr_1", "PENDING_APPROVAL", "2026-01-01T00:00:00Z");
    const refreshWalletState = vi.fn(async () => {});
    const announceNotice = vi.fn();

    let setExternalApprovals!: React.Dispatch<React.SetStateAction<ApprovalRecord[]>>;
    function HarnessWrapper() {
      const [approvals, setApprovals] = React.useState<ApprovalRecord[]>([initialApproval]);
      setExternalApprovals = setApprovals;
      const walletValue = React.useMemo(
        () =>
          ({
            status: "unlocked",
            identity: makeIdentity(TEST_C_OLD),
            approvals,
            refreshWalletState,
            announceNotice,
          }) as unknown as WalletContextValue,
        [approvals],
      );
      return React.createElement(
        PlatformAdapterProvider,
        { adapter: harness.adapter },
        React.createElement(
          WalletContext.Provider,
          { value: walletValue },
          React.createElement(ApproveDetailView),
        ),
      );
    }

    await act(async () => {
      env!.root.render(React.createElement(HarnessWrapper));
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    // Unrelated approval added / new array reference with unchanged apr_1 status & updated_at -> 0 refetches
    await act(async () => {
      setExternalApprovals([
        { ...initialApproval },
        makeApproval("apr_other", "PENDING_APPROVAL", "2026-01-01T00:01:00Z"),
      ]);
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    // Local reject followed by approvals updating to the same status/updated_at -> 0 redundant getApprovalItem calls
    refreshWalletState.mockImplementationOnce(async () => {
      setExternalApprovals([
        makeApproval("apr_1", "REJECTED", "2026-01-01T00:05:00Z"),
        makeApproval("apr_other", "PENDING_APPROVAL", "2026-01-01T00:01:00Z"),
      ]);
    });

    const declineBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Decline",
    )[0];
    expect(declineBtn).toBeDefined();

    await act(async () => {
      declineBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.rejectApproval).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    // 1 for initial getApprovalItem + 1 for rejectApproval POST (0 for redundant refetch)
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(2);

    // Genuine remote status/updated_at change DOES refetch
    await act(async () => {
      setExternalApprovals([makeApproval("apr_1", "CANCELLED_BY_FREEZE", "2026-01-01T00:09:00Z")]);
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(2);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(3);
  });

  it("skips redundant getApprovalItem refetch after local handleApproveAndSign", async () => {
    const harness = createHarnessAdapter({ approvalId: "apr_approve_1" });
    const initialApproval = makeApproval(
      "apr_approve_1",
      "PENDING_APPROVAL",
      "2026-01-01T00:00:00Z",
    );
    const refreshWalletState = vi.fn(async () => {});
    const announceNotice = vi.fn();

    let setExternalApprovals!: React.Dispatch<React.SetStateAction<ApprovalRecord[]>>;
    function HarnessWrapper() {
      const [approvals, setApprovals] = React.useState<ApprovalRecord[]>([initialApproval]);
      setExternalApprovals = setApprovals;
      const walletValue = React.useMemo(
        () =>
          ({
            status: "unlocked",
            identity: makeIdentity(TEST_C_OLD),
            approvals,
            refreshWalletState,
            announceNotice,
          }) as unknown as WalletContextValue,
        [approvals],
      );
      return React.createElement(
        PlatformAdapterProvider,
        { adapter: harness.adapter },
        React.createElement(
          WalletContext.Provider,
          { value: walletValue },
          React.createElement(ApproveDetailView),
        ),
      );
    }

    await act(async () => {
      env!.root.render(React.createElement(HarnessWrapper));
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    refreshWalletState.mockImplementationOnce(async () => {
      setExternalApprovals([
        makeApproval("apr_approve_1", "APPROVED_SETTLED", "2026-01-01T00:05:00Z"),
      ]);
    });

    const approveBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "approve-detail-sign-btn",
    )[0];
    expect(approveBtn).toBeDefined();

    await act(async () => {
      approveBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.submitApproval).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);
  });

  it("sends exactly 1 /api/v1/health call on handleSaveEndpoints and preserves cross-tab subscribeChanged refreshes", async () => {
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
      emitSubscribeOnSave: "sync",
    });

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(SettingsView)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;

    // Click the Local (127.0.0.1:4000) preset button, then submit the endpoints form
    const localPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("127.0.0.1:4000"),
    )[0];
    expect(localPresetBtn).toBeDefined();

    await act(async () => {
      localPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    const endpointForm = env!.container.findAll(
      (el) =>
        el.tagName === "FORM" && el.findAll((child) => child.id === "settings-api-url").length > 0,
    )[0];
    expect(endpointForm).toBeDefined();

    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("http://127.0.0.1:4000");
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "success",
        text: "Connected to http://127.0.0.1:4000 (Protocol 30).",
      },
    ]);

    // Error case: still 1 health check and preserves error toast
    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;
    harness.mocks.getHealth.mockRejectedValueOnce(new Error("Connection refused"));

    const prodPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("api.turqwallet.xyz"),
    )[0];
    expect(prodPresetBtn).toBeDefined();

    await act(async () => {
      prodPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "error",
        text: "Endpoint check failed: Connection refused",
      },
    ]);

    // Cross-tab endpoint update still refreshes health once
    harness.mocks.getHealth.mockClear();
    harness.mocks.getHealth.mockResolvedValueOnce(makeHealth(31));

    await act(async () => {
      harness.emitCrossTabEndpoints({
        apiUrl: "https://staging.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("https://staging.turqwallet.xyz");
  });
});
