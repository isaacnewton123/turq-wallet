import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentPairView,
  ExploreView,
  OnboardingStudio,
  PasswordInput,
  PlatformAdapterProvider,
  ReviewInlineGateCard,
  ReviewTwoButtonFooter,
  SendSignView,
  SettingsView,
  UnlockScreen,
  WalletContext,
  createDefaultPlatformServices,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletContextValue,
} from "../../index";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

// Minimal Node DOM shim for interactive React 19 component tests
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

  addEventListener(_type: string, _listener: (ev: FakeEvent) => void) {
    void _type;
    void _listener;
  }
  removeEventListener(_type: string, _listener: (ev: FakeEvent) => void) {
    void _type;
    void _listener;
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
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  style: Record<string, string> = {};
  classList = {
    add: () => {},
    remove: () => {},
    contains: () => false,
  };
  focused = false;
  open = false;
  private _value = "";
  private _checked = false;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(val: string) {
    this.attributes.set("id", val);
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(val: string) {
    this.attributes.set("class", val);
  }

  get type(): string {
    return this.attributes.get("type") ?? "";
  }
  set type(val: string) {
    this.attributes.set("type", val);
  }

  get name(): string {
    return this.attributes.get("name") ?? "";
  }
  set name(val: string) {
    this.attributes.set("name", val);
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
    this.attributes.set(name.toLowerCase(), String(value));
  }

  removeAttribute(name: string) {
    this.attributes.delete(name.toLowerCase());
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

  override addEventListener(type: string, listener: (ev: FakeEvent) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  override removeEventListener(type: string, listener: (ev: FakeEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(ev: FakeEvent): boolean {
    ev.target = this;
    const targets: FakeElement[] = [this];
    let parent = this.parentNode;
    while (ev.bubbles && parent) {
      if (parent instanceof FakeElement) {
        targets.push(parent);
      }
      parent = parent.parentNode;
    }
    for (const current of targets) {
      ev.currentTarget = current;
      const handlers = current.listeners.get(ev.type);
      if (handlers) {
        for (const handler of [...handlers]) {
          handler(ev);
        }
      }
    }
    return !ev.defaultPrevented;
  }
}

class FakeDocument extends FakeNode {
  documentElement: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  defaultView: Record<string, unknown> | null = null;
  listeners = new Map<string, Set<(ev: FakeEvent) => void>>();

  constructor() {
    super(9, "#document", null as unknown as FakeDocument);
    this.ownerDocument = this;
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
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

  override addEventListener(type: string, listener: (ev: FakeEvent) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  override removeEventListener(type: string, listener: (ev: FakeEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }
}

function findElements(root: FakeNode, predicate: (el: FakeElement) => boolean): FakeElement[] {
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

function findElement(root: FakeNode, predicate: (el: FakeElement) => boolean): FakeElement | null {
  return findElements(root, predicate)[0] ?? null;
}

function makeAdapter(overrides?: {
  api?: Partial<PlatformApiClient>;
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  extension?: PlatformAdapter["extension"];
  searchParams?: URLSearchParams;
  params?: Record<string, string | undefined>;
}): PlatformAdapter {
  const services = createDefaultPlatformServices({
    api: {
      listDapps: vi.fn(async () => []),
      getPairingSession: vi.fn(),
      approvePairing: vi.fn(),
      rejectPairing: vi.fn(),
      ...(overrides?.api ?? {}),
    } as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {
      generateMnemonic: vi.fn(
        async () =>
          "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
      ),
      previewIdentity: vi.fn(async () => ({
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
        public_key_sha256_hex: "bb".repeat(32),
      })),
      exportMnemonic: vi.fn(async () => "abandon ".repeat(24).trim()),
      signAdminProof: vi.fn(async () => ({
        signatureHex: "cc".repeat(32),
        timestamp: 1700000000,
      })),
      ...(overrides?.cryptoWorker ?? {}),
    } as unknown as PlatformCryptoWorker,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
      getWebAppUrl: () => "https://app.turqwallet.xyz",
    },
    agentPrompt: {
      buildOneLineAgentPrompt: (origin) => origin,
    },
  });

  const Link = ({ href, children, ...rest }: PlatformLinkProps) =>
    React.createElement("a", { href, ...rest }, children);
  const Image = ({ src, alt, preload, ...rest }: PlatformImageProps) => {
    void preload;
    return React.createElement("img", { src, alt, ...rest });
  };

  return {
    surface: { surface: "web", isCompact: false },
    navigation: {
      pathname: "/",
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      fullPath: "/",
      params: overrides?.params ?? {},
      push: vi.fn(),
      replace: vi.fn(),
      Link,
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    assets: {
      Image,
      resolveAssetUrl: (path: string) => path,
    },
    extension: overrides?.extension,
    services,
  };
}

function makeWalletContext(overrides?: Partial<WalletContextValue>): WalletContextValue {
  return {
    surface: "web",
    isCompact: false,
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    autoLockMinutes: 15,
    wasmVersion: "1.0.0",
    health: null,
    endpoints: null,
    factoryContractId: "CFACTORY",
    pulseContractId: "CPULSE",
    relayerGAddress: "GRELAYER",
    onboardingCompletePending: false,
    accountInfo: {
      c_address: WALLET_C,
      deployed: true,
      is_frozen: false,
      balances: [],
      network: "testnet",
      ml_dsa_public_key_hex: "aa".repeat(32),
      max_per_tx_stroops: null,
    },
    approvals: [],
    pendingCount: 0,
    activity: [],
    modalTarget: null,
    freezeModalOpen: false,
    receiveModalOpen: false,
    tourOpen: false,
    announceNotice: vi.fn(),
    refreshHealth: vi.fn(async () => null),
    refreshWalletState: vi.fn(async () => {}),
    refreshEndpoints: vi.fn(async () => null),
    unlock: vi.fn(async () => {}),
    lock: vi.fn(async () => {}),
    wipeVault: vi.fn(async () => {}),
    setAutoLockMinutes: vi.fn(async () => {}),
    createOrRestoreAndDeploy: vi.fn(async () => ({
      c_address: WALLET_C,
      factory_contract_id: "CFACTORY",
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    })),
    finishOnboarding: vi.fn(),
    startTour: vi.fn(),
    closeTour: vi.fn(),
    openReceiveModal: vi.fn(),
    closeReceiveModal: vi.fn(),
    fundFromFaucet: vi.fn(async () => {}),
    deployCurrentAccount: vi.fn(async () => ({
      c_address: WALLET_C,
      factory_contract_id: "CFACTORY",
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    })),
    requestTxApproval: vi.fn(async () => null),
    closeApprovalModal: vi.fn(),
    completeUserApproval: vi.fn(async () => {}),
    openFreezeModal: vi.fn(),
    closeFreezeModal: vi.fn(),
    ...(overrides ?? {}),
  };
}

describe("Wallet form hardening", () => {
  let doc: FakeDocument;
  let container: FakeElement;
  let root: Root | null = null;
  let origGlobals: Record<string, unknown>;

  beforeEach(() => {
    doc = new FakeDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    origGlobals = {
      document: globalThis.document,
      window: globalThis.window,
      HTMLElement: globalThis.HTMLElement,
      HTMLIFrameElement: globalThis.HTMLIFrameElement,
      Node: globalThis.Node,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    const fakeWindow = {
      document: doc,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeElement,
      Node: FakeNode,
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
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    doc.defaultView = fakeWindow;
    Object.assign(globalThis, {
      document: doc,
      window: fakeWindow,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeElement,
      Node: FakeNode,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    Object.assign(globalThis, origGlobals);
  });

  const mount = (node: React.ReactNode) => {
    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(node);
    });
  };

  it("PasswordInput renders required attributes and keeps static aria-label while toggling aria-pressed", () => {
    mount(
      React.createElement(PasswordInput, {
        id: "test-pw",
        name: "password",
        autoComplete: "current-password",
        minLength: 8,
        enterKeyHint: "go",
        value: "secret123",
        onChange: () => {},
      }),
    );

    const input = findElement(container, (el) => el.tagName === "INPUT");
    const toggle = findElement(container, (el) => el.tagName === "BUTTON");

    expect(input).not.toBeNull();
    expect(toggle).not.toBeNull();
    expect(input?.getAttribute("type")).toBe("password");
    expect(input?.getAttribute("name")).toBe("password");
    expect(input?.getAttribute("autocomplete")).toBe("current-password");
    expect(input?.getAttribute("minlength")).toBe("8");
    expect(input?.getAttribute("enterkeyhint")).toBe("go");
    expect(toggle?.getAttribute("type")).toBe("button");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("text");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("password");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");
  });

  it("PasswordInput keeps a custom showLabel unchanged when toggled", () => {
    mount(
      React.createElement(PasswordInput, {
        id: "test-confirm-pw",
        name: "confirm-password",
        autoComplete: "new-password",
        showLabel: "Show confirm password",
        value: "secret123",
        onChange: () => {},
      }),
    );

    const input = findElement(container, (el) => el.tagName === "INPUT");
    const toggle = findElement(container, (el) => el.tagName === "BUTTON");

    expect(input?.getAttribute("type")).toBe("password");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("text");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("password");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");
  });

  it("UnlockScreen uses PasswordInput, keeps empty submit enabled, and shows inline error with focus routing", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "locked" });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(UnlockScreen),
        ),
      ),
    );

    const input = findElement(container, (el) => el.id === "unlock-passphrase");
    const submitBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    const form = findElement(container, (el) => el.tagName === "FORM");
    const toggleBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Show password",
    );

    expect(input?.getAttribute("name")).toBe("password");
    expect(input?.getAttribute("autocomplete")).toBe("current-password");
    expect(toggleBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("Enter your password to unlock your wallet.");
    expect(input?.focused).toBe(true);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
  });

  it("ReviewInlineGateCard renders PasswordInput and ReviewTwoButtonFooter supports confirmForm", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "locked" });

    const gateHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(ReviewInlineGateCard, { status: "locked" }),
        ),
      ),
    );

    expect(gateHtml).toContain('id="review-unlock-passphrase"');
    expect(gateHtml).toContain('name="password"');
    expect(gateHtml).toContain('autoComplete="current-password"');
    expect(gateHtml).toContain('aria-pressed="false"');
    expect(gateHtml).toContain('aria-label="Show password"');

    const footerWithFormHtml = renderToStaticMarkup(
      React.createElement(ReviewTwoButtonFooter, {
        cancelLabel: "Cancel",
        onCancel: () => {},
        confirmLabel: "Allow",
        confirmForm: "agent-pair-form",
        confirmTestId: "pair-approve-btn",
      }),
    );

    expect(footerWithFormHtml).toContain('type="submit"');
    expect(footerWithFormHtml).toContain('form="agent-pair-form"');

    const footerWithoutFormHtml = renderToStaticMarkup(
      React.createElement(ReviewTwoButtonFooter, {
        cancelLabel: "Cancel",
        onCancel: () => {},
        confirmLabel: "Confirm",
        onConfirm: () => {},
      }),
    );

    expect(footerWithoutFormHtml).not.toContain('type="submit"');
  });

  it("OnboardingStudio renders persistent 8-char password helper text and wraps Step 3 in a semantic form", async () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    // Step 1 -> Step 2 (Create password)
    const createBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const pwInput = findElement(container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(container, (el) => el.id === "onboard-password-confirm");
    expect(pwInput?.getAttribute("name")).toBe("new-password");
    expect(pwInput?.getAttribute("autocomplete")).toBe("new-password");
    expect(pwInput?.getAttribute("minlength")).toBe("8");
    expect(pwInput?.getAttribute("placeholder")).not.toContain("8 characters");

    const describedBy = pwInput?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const hintEl = findElement(container, (el) => el.id === describedBy);
    expect(hintEl?.textContent).toContain("8 characters");

    expect(confirmInput?.getAttribute("name")).toBe("confirm-password");
    expect(confirmInput?.getAttribute("autocomplete")).toBe("new-password");
    expect(confirmInput?.getAttribute("minlength")).toBe("8");

    const toggles = findElements(
      container,
      (el) =>
        el.tagName === "BUTTON" &&
        el.hasAttribute("aria-pressed") &&
        Boolean(el.getAttribute("aria-label")?.toLowerCase().includes("password")),
    );
    expect(toggles.length).toBe(2);
  });

  it("OnboardingStudio Step 3 submits via form and validates backup checkbox", async () => {
    const adapter = makeAdapter({
      extension: {
        onboardingDraft: {
          read: vi.fn(async () => ({
            step: 3 as const,
            flow: "create" as const,
            generatedMnemonic:
              "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
            restorePhrase: "",
            backedUp: false,
          })),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
      },
    });
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = findElement(container, (el) => el.tagName === "FORM");
    const checkbox = findElement(container, (el) => el.id === "confirm-mnemonic-backup");
    const submitBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-final-create-btn",
    );

    expect(form).not.toBeNull();
    expect(checkbox?.hasAttribute("required")).toBe(true);
    expect(submitBtn?.getAttribute("type")).toBe("submit");

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("24-word recovery phrase");
    expect(checkbox?.focused).toBe(true);
  });

  it("SettingsView wraps spending limit in a form, uses PasswordInput for reveal, and sets URL hints", () => {
    const requestTxApproval = vi.fn(async () => null);
    const adapter = makeAdapter({
      extension: {
        endpoints: {
          defaults: {
            prodApiUrl: "https://api.turqwallet.xyz",
            localApiUrl: "http://127.0.0.1:4000",
            testnetRpcUrl: "https://soroban-testnet.stellar.org",
          },
          load: vi.fn(async () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          })),
          getCached: () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          }),
          save: vi.fn(async (v) => ({
            apiUrl: v.apiUrl ?? "https://api.turqwallet.xyz",
            rpcUrl: v.rpcUrl ?? "https://soroban-testnet.stellar.org",
            webAppUrl: v.webAppUrl ?? "https://app.turqwallet.xyz",
          })),
          subscribeChanged: () => () => {},
        },
      },
    });
    const wallet = makeWalletContext({ requestTxApproval });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    // Spending limit form
    const maxPerTxInput = findElement(container, (el) => el.id === "max-pertx-input");
    let spendingForm: FakeNode | null = maxPerTxInput;
    while (
      spendingForm &&
      !(spendingForm instanceof FakeElement && spendingForm.tagName === "FORM")
    ) {
      spendingForm = spendingForm.parentNode;
    }
    expect(spendingForm).not.toBeNull();
    const setLimitBtn = findElement(
      spendingForm!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Set limit"),
    );
    const removeLimitBtn = findElement(
      spendingForm!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove limit"),
    );
    expect(setLimitBtn?.getAttribute("type")).toBe("submit");
    expect(removeLimitBtn?.getAttribute("type")).toBe("button");

    // Reveal recovery phrase password input
    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    expect(revealInput?.getAttribute("name")).toBe("current-password");
    expect(revealInput?.getAttribute("autocomplete")).toBe("current-password");

    // Endpoint URL inputs
    const apiUrl = findElement(container, (el) => el.id === "settings-api-url");
    const rpcUrl = findElement(container, (el) => el.id === "settings-rpc-url");
    expect(apiUrl?.getAttribute("name")).toBe("apiUrl");
    expect(apiUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(apiUrl?.getAttribute("spellcheck")).toBe("false");
    expect(apiUrl?.getAttribute("enterkeyhint")).toBe("next");
    expect(rpcUrl?.getAttribute("name")).toBe("rpcUrl");
    expect(rpcUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(rpcUrl?.getAttribute("spellcheck")).toBe("false");
    expect(rpcUrl?.getAttribute("enterkeyhint")).toBe("done");
  });

  const setInputValue = (input: FakeElement, nextValue: string) => {
    input.value = nextValue;
    const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
    )[reactPropsKey!]?.onChange;
    onChange?.({ target: { value: nextValue } });
  };

  const findParentForm = (el: FakeNode | null): FakeElement | null => {
    let cur = el;
    while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
      cur = cur.parentNode;
    }
    return cur instanceof FakeElement ? cur : null;
  };

  it("SettingsView renders a visible label and inline errors with focus routing for recovery-phrase reveal", async () => {
    const exportMnemonic = vi.fn(async () => {
      throw new Error("Incorrect password.");
    });
    const announceNotice = vi.fn();
    const adapter = makeAdapter({ cryptoWorker: { exportMnemonic } });
    const wallet = makeWalletContext({ announceNotice });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    const revealLabel = findElement(
      container,
      (el) => el.tagName === "LABEL" && el.getAttribute("for") === "reveal-passphrase",
    );
    const revealForm = findParentForm(revealInput);

    expect(revealInput).not.toBeNull();
    expect(revealLabel).not.toBeNull();
    expect(revealLabel?.className).not.toContain("sr-only");
    expect(revealLabel?.textContent.trim()).toBe("Wallet password");
    expect(revealForm?.hasAttribute("novalidate")).toBe(true);
    expect(revealInput?.getAttribute("aria-invalid")).toBe("false");

    // Empty submit sets inline error, ARIA attributes, and focus
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(exportMnemonic).not.toHaveBeenCalled();
    expect(revealInput?.getAttribute("aria-invalid")).toBe("true");
    expect(revealInput?.getAttribute("aria-describedby")).toBe("reveal-passphrase-error");
    expect(
      findElement(container, (el) => el.id === "reveal-passphrase-error")?.textContent,
    ).toContain("Enter your password");
    expect(revealInput?.focused).toBe(true);

    // Typing clears the inline error
    revealInput!.focused = false;
    act(() => {
      setInputValue(revealInput!, "wrong-password");
    });

    expect(revealInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).toBeNull();

    // Failed decryption shows inline error and routes focus without toast
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(exportMnemonic).toHaveBeenCalledWith("wrong-password");
    expect(revealInput?.getAttribute("aria-invalid")).toBe("true");
    expect(revealInput?.getAttribute("aria-describedby")).toBe("reveal-passphrase-error");
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")?.textContent).toBe(
      "Incorrect password.",
    );
    expect(revealInput?.focused).toBe(true);
    expect(announceNotice).not.toHaveBeenCalled();
  });

  it("SettingsView validates network endpoints inline, clears on preset, routes RPC errors, and isolates sibling form errors", async () => {
    const saveEndpoints = vi.fn(
      async (v: { apiUrl?: string; rpcUrl?: string; webAppUrl?: string }) => ({
        apiUrl: v.apiUrl ?? "https://api.turqwallet.xyz",
        rpcUrl: v.rpcUrl ?? "https://soroban-testnet.stellar.org",
        webAppUrl: v.webAppUrl ?? "https://app.turqwallet.xyz",
      }),
    );
    const refreshHealth = vi.fn(async () => null);
    const adapter = makeAdapter({
      extension: {
        endpoints: {
          defaults: {
            prodApiUrl: "https://api.turqwallet.xyz",
            localApiUrl: "http://127.0.0.1:4000",
            testnetRpcUrl: "https://soroban-testnet.stellar.org",
          },
          load: vi.fn(async () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          })),
          getCached: () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          }),
          save: saveEndpoints,
          subscribeChanged: () => () => {},
        },
      },
    });
    const wallet = makeWalletContext({ refreshHealth });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const apiInput = findElement(container, (el) => el.id === "settings-api-url");
    const rpcInput = findElement(container, (el) => el.id === "settings-rpc-url");
    const endpointsForm = findParentForm(apiInput);
    const revealForm = findParentForm(
      findElement(container, (el) => el.id === "reveal-passphrase"),
    );

    expect(endpointsForm?.hasAttribute("novalidate")).toBe(true);

    // Invalid protocol + empty RPC URL fail client-side validation with focus on first invalid input
    act(() => {
      setInputValue(apiInput!, "ftp://invalid.example");
      setInputValue(rpcInput!, "");
    });
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(saveEndpoints).not.toHaveBeenCalled();
    expect(apiInput?.getAttribute("aria-invalid")).toBe("true");
    expect(apiInput?.getAttribute("aria-describedby")).toBe("settings-api-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-api-url-error")?.textContent,
    ).toContain("http:// or https://");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("true");
    expect(rpcInput?.getAttribute("aria-describedby")).toBe("settings-rpc-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-rpc-url-error")?.textContent,
    ).toContain("Soroban RPC URL");
    expect(apiInput?.focused).toBe(true);
    expect(rpcInput?.focused).toBe(false);

    // Sibling form validation does not clear endpoint errors
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).not.toBeNull();
    expect(findElement(container, (el) => el.id === "settings-api-url-error")).not.toBeNull();
    expect(findElement(container, (el) => el.id === "settings-rpc-url-error")).not.toBeNull();

    // Clicking a preset button clears endpoint errors without clearing reveal-passphrase error
    const testnetPresetBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("api.turqwallet.xyz"),
    );
    act(() => {
      testnetPresetBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(apiInput?.getAttribute("aria-invalid")).toBe("false");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findElement(container, (el) => el.id === "settings-api-url-error")).toBeNull();
    expect(findElement(container, (el) => el.id === "settings-rpc-url-error")).toBeNull();
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).not.toBeNull();

    // RPC-specific save error attaches to rpcUrl and focuses #settings-rpc-url
    apiInput!.focused = false;
    rpcInput!.focused = false;
    saveEndpoints.mockRejectedValueOnce(new Error("Soroban RPC URL is unreachable"));
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(apiInput?.getAttribute("aria-invalid")).toBe("false");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("true");
    expect(rpcInput?.getAttribute("aria-describedby")).toBe("settings-rpc-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-rpc-url-error")?.textContent,
    ).toContain("Soroban RPC URL is unreachable");
    expect(rpcInput?.focused).toBe(true);

    // General health-check error falls back to apiUrl and focuses #settings-api-url
    apiInput!.focused = false;
    rpcInput!.focused = false;
    refreshHealth.mockRejectedValueOnce(new Error("Connection refused"));
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(rpcInput?.getAttribute("aria-invalid")).toBe("false");
    expect(apiInput?.getAttribute("aria-invalid")).toBe("true");
    expect(apiInput?.getAttribute("aria-describedby")).toBe("settings-api-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-api-url-error")?.textContent,
    ).toContain("Connection refused");
    expect(apiInput?.focused).toBe(true);
  });

  it("AgentPairView wraps pending controls in form#agent-pair-form and connects footer confirmForm", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_123",
      user_code: "ABCD-1234",
      client_name: "Claude Desktop",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };
    const approvePairing = vi.fn(async () => ({
      pairing: { ...pairingSession, status: "APPROVED" as const },
      token: {
        token_id: "tok_1",
        label: "Claude Desktop",
        c_address: WALLET_C,
        scopes: pairingSession.requested_scopes,
        per_tx_limit_stroops: "250000000",
        daily_limit_stroops: "1000000000",
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: [],
        allowed_contracts: [],
        expires_at: "2027-01-01T00:00:00Z",
        created_at: "2026-12-30T00:00:00Z",
        revoked_at: null,
      },
    }));

    const adapter = makeAdapter({
      params: { pairingId: "pair_123" },
      api: {
        getPairingSession: vi.fn(async () => pairingSession),
        approvePairing,
      },
    });
    const wallet = makeWalletContext();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = findElement(
      container,
      (el) => el.tagName === "FORM" && el.id === "agent-pair-form",
    );
    const approveBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pair-approve-btn",
    );
    const labelInput = findElement(container, (el) => el.id === "pair-label-input");
    const perTxInput = findElement(container, (el) => el.id === "pair-pertx-input");
    const dailyInput = findElement(container, (el) => el.id === "pair-daily-input");

    expect(form).not.toBeNull();
    expect(approveBtn?.getAttribute("type")).toBe("submit");
    expect(approveBtn?.getAttribute("form")).toBe("agent-pair-form");

    expect(labelInput?.getAttribute("name")).toBe("label");
    expect(labelInput?.getAttribute("autocapitalize")).toBe("none");
    expect(labelInput?.getAttribute("spellcheck")).toBe("false");
    expect(labelInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(perTxInput?.getAttribute("name")).toBe("perTxXlm");
    expect(perTxInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(dailyInput?.getAttribute("name")).toBe("dailyXlm");
    expect(dailyInput?.getAttribute("enterkeyhint")).toBe("done");

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(approvePairing).toHaveBeenCalledTimes(1);
  });

  it("ExploreView enables empty submit with inline validation and focus routing, plus search input hints", async () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(ExploreView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
    });

    const input = findElement(container, (el) => el.id === "dapp-search-input");
    const submitBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    const form = findElement(container, (el) => el.tagName === "FORM");

    expect(input?.getAttribute("name")).toBe("query");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("enterkeyhint")).toBe("search");
    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("Enter an app name or website URL");
    expect(input?.focused).toBe(true);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
  });

  it("SendSignView sets name, autoCapitalize, spellCheck, and enterKeyHint on search and address inputs", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    const selectHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    expect(selectHtml).toContain('id="send-token-search"');
    expect(selectHtml).toContain('name="tokenSearch"');
    expect(selectHtml).toContain('autoCapitalize="none"');
    expect(selectHtml).toContain('enterKeyHint="search"');

    const adapterWithAsset = makeAdapter({
      searchParams: new URLSearchParams(`asset=${WALLET_C}`),
    });
    const formHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: adapterWithAsset },
        React.createElement(
          WalletContext.Provider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    expect(formHtml).toContain('id="custom-sac-input"');
    expect(formHtml).toContain('name="customAssetSac"');
    expect(formHtml).toContain('id="transfer-recipient"');
    expect(formHtml).toContain('name="recipient"');
    expect(formHtml).toContain('autoCapitalize="none"');
    expect(formHtml).toContain('enterKeyHint="next"');
    expect(formHtml).toContain('id="transfer-memo"');
    expect(formHtml).toContain('enterKeyHint="done"');
  });

  it("base.css defines :user-invalid danger borders and coarse-pointer 1rem input font floor without raw :invalid", async () => {
    const fsModule = "node:fs";
    const fs = (await import(/* @vite-ignore */ fsModule)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const css = fs.readFileSync(new URL("../../styles/base.css", import.meta.url), "utf8");

    expect(css).toContain("input:user-invalid");
    expect(css).toContain("border-color: var(--error)");
    expect(css).not.toMatch(/(?<!user-):invalid\b/);
    expect(css).toContain("@media (pointer: coarse)");
    expect(css).toContain("font-size: max(1rem, 1em)");
  });
});
