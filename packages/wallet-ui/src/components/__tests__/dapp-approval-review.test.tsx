import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, Address, hash, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  USDC_SAC_TESTNET,
} from "@turq/wallet-core/stroops-format";
import {
  DappApprovalReview,
  PlatformAdapterProvider,
  WalletContext,
  createDefaultPlatformServices,
  executeDappApproval,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformStellarXdr,
  type WalletContextValue,
} from "../../index";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function makePreimageB64(
  contractId: string,
  functionName: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)),
      nonce: 42n,
      signatureExpirationLedger: 7_000_000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contractId).toScAddress(),
            functionName,
            args: [],
          }),
        ),
        subInvocations,
      }),
    }),
  );
  return preimage.toXDR("base64");
}

function makePaddedAuthPreimageB64(): string {
  const benignSubs = Array.from({ length: 255 }, () => {
    return new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "transfer",
          args: [],
        }),
      ),
      subInvocations: [],
    });
  });
  const hiddenRotate = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(WALLET_C).toScAddress(),
        functionName: "rotate_signer",
        args: [],
      }),
    ),
    subInvocations: [],
  });
  return makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer", [...benignSubs, hiddenRotate]);
}

function makePaddedMultiEntryTxB64(): string {
  const authEntries = Array.from({ length: 256 }, (_, idx) => {
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: BigInt(idx + 1),
          signatureExpirationLedger: 7_000_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    });
  });
  authEntries.push(
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 257n,
          signatureExpirationLedger: 7_000_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(WALLET_C).toScAddress(),
            functionName: "rotate_signer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    }),
  );

  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "claim_reward",
            args: [],
          }),
        ),
        auth: authEntries,
      }),
    ),
  });

  const account = new Account(RELAYER_G, "0");
  return new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build()
    .toXDR();
}

describe("createDefaultPlatformServices", () => {
  it("pre-wires stroops, toastQueue, walletRefresh, qr, and loadStellarXdr from @turq/wallet-core", () => {
    const services = createDefaultPlatformServices({
      api: {} as PlatformApiClient,
      formatActionableError: (err) => String(err),
      isApiError: (err): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: {} as PlatformCryptoWorker,
      runtime: {
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
        getWebAppUrl: () => "https://app.turqwallet.xyz",
      },
      agentPrompt: {
        buildOneLineAgentPrompt: (origin) => origin,
      },
    });

    expect(services.stroops.isValidCAddress(NATIVE_XLM_SAC_TESTNET)).toBe(true);
    expect(services.stroops.isValidGAddress(USDC_ISSUER_TESTNET)).toBe(true);
    expect(services.stroops.isValidRecipientAddress("invalid")).toBe(false);
    expect(typeof services.loadStellarXdr).toBe("function");
    expect(typeof services.qr.generateQrMatrix).toBe("function");
    expect(typeof services.qr.generateQrSvg).toBe("function");
    expect(typeof services.toastQueue.enqueueToast).toBe("function");
    expect(typeof services.walletRefresh.createWalletDataRefresher).toBe("function");
    expect(typeof services.walletRefresh.createSseRefreshScheduler).toBe("function");
  });
});

describe("executeDappApproval", () => {
  const identity = {
    c_address: WALLET_C,
    public_key_hex: "aa".repeat(32),
  };

  it("handles turq:connect and returns wallet identity payload", async () => {
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(),
    };
    const result = await executeDappApproval({
      request: { method: "turq:connect" },
      identity,
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    });

    expect(result).toEqual({
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
      network: "stellar:testnet",
    });
  });

  it("forwards resolved signMessageDomain to cryptoWorker.signOffchainMessage", async () => {
    const signed = {
      signatureHex: "bb".repeat(32),
      digestHex: "cc".repeat(32),
      timestamp: 1700000000,
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
      context: "turq:message:v1" as const,
      domain: "https://pulse.turqwallet.xyz",
      message: "Hello Turq",
    };
    const cryptoWorker = {
      signOffchainMessage: vi.fn(async () => signed),
      signSorobanAuth: vi.fn(),
    };

    const result = await executeDappApproval({
      request: { method: "turq:sign_message", message: "Hello Turq" },
      identity,
      signMessageDomain: () => "https://pulse.turqwallet.xyz",
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    });

    expect(cryptoWorker.signOffchainMessage).toHaveBeenCalledWith(
      "https://pulse.turqwallet.xyz",
      "Hello Turq",
    );
    expect(result).toEqual(signed);
  });

  it("signs valid turq:sign_auth_entry preimages and rejects malformed XDR", async () => {
    const preimageXdr = makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer");
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(async () => "dd".repeat(32)),
    };

    const result = (await executeDappApproval({
      request: { method: "turq:sign_auth_entry", preimageXdr },
      identity,
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    })) as { cAddress: string; payloadHex: string; signatureHex: string };

    expect(result.cAddress).toBe(WALLET_C);
    expect(result.payloadHex).toHaveLength(64);
    expect(result.signatureHex).toBe("dd".repeat(32));

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_auth_entry", preimageXdr: "not-valid-xdr" },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow();
  });

  it("refuses to sign truncated risk-scan payloads for turq:sign_auth_entry and turq:sign_transaction", async () => {
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(async () => "dd".repeat(32)),
    };

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_auth_entry", preimageXdr: makePaddedAuthPreimageB64() },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow(/256-node safety limit/);

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_transaction", unsignedXdr: makePaddedMultiEntryTxB64() },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow(/256-node safety limit/);

    expect(cryptoWorker.signSorobanAuth).not.toHaveBeenCalled();
  });
});

describe("DappApprovalReview", () => {
  it("preserves app-specific data-testid attributes and renders message review", () => {
    const adapter: PlatformAdapter = {
      navigation: {
        pathname: "/confirm",
        searchParams: new URLSearchParams(),
        fullPath: "/confirm",
        params: {},
        push: () => {},
        replace: () => {},
        Link: ({ href, children, ...rest }) => (
          <a href={href} {...rest}>
            {children}
          </a>
        ),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface: {
        surface: "popup",
        isCompact: true,
      },
      assets: {
        resolveAssetUrl: (path) => path,
        Image: ({ src, alt, width, height, className, "data-testid": testId }) => (
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            className={className}
            data-testid={testId}
          />
        ),
      },
      services: createDefaultPlatformServices({
        api: {} as PlatformApiClient,
        formatActionableError: (err) => String(err),
        isApiError: (err): err is { message: string; status: number; code?: string } => {
          void err;
          return false;
        },
        cryptoWorker: {} as PlatformCryptoWorker,
        runtime: {
          getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
          getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
          getWebAppUrl: () => "https://app.turqwallet.xyz",
        },
        agentPrompt: {
          buildOneLineAgentPrompt: (origin) => origin,
        },
      }),
    };

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletContext.Provider
          value={{ announceNotice: () => {} } as unknown as WalletContextValue}
        >
          <DappApprovalReview
            request={{
              method: "turq:sign_message",
              appName: "TurqPulse",
              message: "Sign in to TurqPulse",
            }}
            requestingOrigin="https://pulse.turqwallet.xyz"
            walletCAddress={WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="custom-approve-btn"
            originTestId="custom-origin"
          />
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain('data-testid="custom-approve-btn"');
    expect(html).toContain('data-testid="custom-origin"');
    expect(html).toContain("Sign in to TurqPulse");
    expect(html).toContain("https://pulse.turqwallet.xyz");
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    if (val) this.appendChild(new FakeText(val, this.ownerDocument));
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
  disabled = false;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "disabled") this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
}

class FakeDocument extends FakeNode {
  body: FakeElement;
  documentElement: FakeElement;
  defaultView: unknown = null;
  activeElement: FakeElement | null = null;

  constructor() {
    super(9, "#document", null as unknown as FakeDocument);
    this.ownerDocument = this;
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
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
    return new FakeText(text, this);
  }
}

function findByTestId(node: FakeNode, testId: string): FakeElement | null {
  if (node instanceof FakeElement && node.getAttribute("data-testid") === testId) {
    return node;
  }
  for (const child of node.childNodes) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

function makeTestAdapter(loadStellarXdr: () => Promise<PlatformStellarXdr>): PlatformAdapter {
  return {
    navigation: {
      pathname: "/confirm",
      searchParams: new URLSearchParams(),
      fullPath: "/confirm",
      params: {},
      push: () => {},
      replace: () => {},
      Link: ({ href, children, ...rest }) => (
        <a href={href} {...rest}>
          {children}
        </a>
      ),
      approvalHref: (id) => `/approve/${id}`,
      pairingHref: (id) => `/pair/${id}`,
    },
    surface: {
      surface: "popup",
      isCompact: true,
    },
    assets: {
      resolveAssetUrl: (path) => path,
      Image: ({ src, alt, width, height, className, "data-testid": testId }) => (
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          className={className}
          data-testid={testId}
        />
      ),
    },
    services: createDefaultPlatformServices({
      api: {} as PlatformApiClient,
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      isApiError: (err): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: {} as PlatformCryptoWorker,
      loadStellarXdr,
      runtime: {
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
        getWebAppUrl: () => "https://app.turqwallet.xyz",
      },
      agentPrompt: {
        buildOneLineAgentPrompt: (origin) => origin,
      },
    }),
  };
}

describe("DappApprovalReview lazy Stellar XDR inspection", () => {
  let root: Root | null = null;
  let container: FakeElement;

  beforeEach(() => {
    class FakeIFrameElement extends FakeElement {}
    class FakeShadowRoot extends FakeNode {}

    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    const doc = new FakeDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    const win = {
      document: doc,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeIFrameElement,
      ShadowRoot: FakeShadowRoot,
      Element: FakeElement,
      Node: FakeNode,
      addEventListener: () => {},
      removeEventListener: () => {},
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
    doc.defaultView = win;

    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
    vi.stubGlobal("ShadowRoot", FakeShadowRoot);
    vi.stubGlobal("Node", FakeNode);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderReview = async (
    adapter: PlatformAdapter,
    props: React.ComponentProps<typeof DappApprovalReview>,
  ) => {
    await act(async () => {
      if (!root) {
        root = createRoot(container as unknown as HTMLElement);
      }
      root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletContext.Provider
            value={{ announceNotice: () => {} } as unknown as WalletContextValue}
          >
            <DappApprovalReview {...props} />
          </WalletContext.Provider>
        </PlatformAdapterProvider>,
      );
    });
  };

  it("does not invoke services.loadStellarXdr for turq:connect or turq:sign_message", async () => {
    const loadStellarXdr = vi.fn(async () => realStellarXdr);
    const adapter = makeTestAdapter(loadStellarXdr);

    await renderReview(adapter, {
      request: { method: "turq:connect", appName: "TurqPulse" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).not.toHaveBeenCalled();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);

    await renderReview(adapter, {
      request: { method: "turq:sign_message", appName: "TurqPulse", message: "Hi" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).not.toHaveBeenCalled();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
  });

  it("disables confirm while XDR inspection is loading and enables after inspection resolves", async () => {
    const deferred = createDeferred<PlatformStellarXdr>();
    const loadStellarXdr = vi.fn(() => deferred.promise);
    const adapter = makeTestAdapter(loadStellarXdr);
    const preimageXdr = makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer");

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).toHaveBeenCalledTimes(1);
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);

    await act(async () => {
      deferred.resolve(realStellarXdr);
      await deferred.promise;
    });

    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
    expect(findByTestId(container, "soroban-auth-payload-hex")?.textContent).toHaveLength(64);
  });

  it("keeps confirm disabled and renders error box when XDR is invalid or loader rejects", async () => {
    const loadStellarXdr = vi.fn(async () => realStellarXdr);
    const adapter = makeTestAdapter(loadStellarXdr);

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: "not-valid-xdr" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(findByTestId(container, "invalid-auth-preimage-alert")).not.toBeNull();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);

    const failingAdapter = makeTestAdapter(
      vi.fn(async () => {
        throw new Error("XDR chunk load failed");
      }),
    );

    await renderReview(failingAdapter, {
      request: { method: "turq:sign_transaction", unsignedXdr: "AAAA" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    const txAlert = findByTestId(container, "invalid-soroban-tx-alert");
    expect(txAlert).not.toBeNull();
    expect(txAlert?.textContent).toContain("XDR chunk load failed");
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);
  });

  it("cancels stale async inspection results when the request changes before resolution", async () => {
    const firstDeferred = createDeferred<PlatformStellarXdr>();
    const secondDeferred = createDeferred<PlatformStellarXdr>();
    let callCount = 0;
    const loadStellarXdr = vi.fn(() => {
      callCount += 1;
      return callCount === 1 ? firstDeferred.promise : secondDeferred.promise;
    });
    const adapter = makeTestAdapter(loadStellarXdr);
    const validPreimage = makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer");

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: "bad-xdr" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    // Switch to a valid request before the first inspection finishes.
    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: validPreimage },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    // Resolve the second (current) request first, then resolve the stale first request.
    await act(async () => {
      secondDeferred.resolve(realStellarXdr);
      await secondDeferred.promise;
    });
    await act(async () => {
      firstDeferred.resolve(realStellarXdr);
      await firstDeferred.promise;
    });

    expect(findByTestId(container, "invalid-auth-preimage-alert")).toBeNull();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
    expect(findByTestId(container, "soroban-auth-payload-hex")?.textContent).toHaveLength(64);
  });

  it("renders error alert and disables Approve & Sign for truncated turq:sign_auth_entry and turq:sign_transaction", async () => {
    const adapter = makeTestAdapter(vi.fn(async () => realStellarXdr));

    await renderReview(adapter, {
      request: {
        method: "turq:sign_auth_entry",
        appName: "EvilDapp",
        preimageXdr: makePaddedAuthPreimageB64(),
      },
      requestingOrigin: "https://evil.example",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-auth-btn",
      originTestId: "origin-auth",
    });

    const authAlert = findByTestId(container, "invalid-auth-preimage-alert");
    expect(authAlert).not.toBeNull();
    expect(authAlert?.textContent).toContain("256-node safety limit");
    expect(findByTestId(container, "approve-auth-btn")?.disabled).toBe(true);

    await renderReview(adapter, {
      request: {
        method: "turq:sign_transaction",
        appName: "EvilDapp",
        unsignedXdr: makePaddedMultiEntryTxB64(),
      },
      requestingOrigin: "https://evil.example",
      walletCAddress: WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-tx-btn",
      originTestId: "origin-tx",
    });

    const txAlert = findByTestId(container, "invalid-soroban-tx-alert");
    expect(txAlert).not.toBeNull();
    expect(txAlert?.textContent).toContain("256-node safety limit");
    expect(findByTestId(container, "approve-tx-btn")?.disabled).toBe(true);
  });
});
