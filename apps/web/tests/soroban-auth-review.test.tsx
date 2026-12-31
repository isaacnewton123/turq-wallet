import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Account, Address, hash, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  SorobanAuthReviewRows,
  SorobanAuthRiskBanners,
  SorobanTransactionReviewRows,
  SorobanTxAuthReview,
  UnverifiedAppSummaryNote,
} from "@turq/wallet-ui";
import { TurqConnectView } from "@/components/views/turq-connect-view";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  buildUnsignedInvokeXdr,
  encodeTypedScVal,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
  inspectSorobanTransactionEnvelopeXdr,
} from "@turq/wallet-core";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

let mockedSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockedSearchParams,
}));

vi.mock("@turq/wallet-ui/full-approval-screen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/full-approval-screen")>();
  return {
    ...actual,
    FullReviewScaffold: ({
      children,
      footer,
      testId = "full-approval-screen",
    }: {
      children: React.ReactNode;
      footer?: React.ReactNode;
      testId?: string;
    }) => (
      <div data-testid={testId}>
        {children}
        {footer}
      </div>
    ),
  };
});

vi.mock("@turq/wallet-ui/context/wallet-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/context/wallet-context")>();
  return {
    ...actual,
    useWalletAuth: () => ({
      status: "unlocked",
      identity: {
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
      },
    }),
    useWalletActions: () => ({
      announceNotice: vi.fn(),
    }),
    useWallet: () => ({
      status: "unlocked",
      identity: {
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
      },
      announceNotice: vi.fn(),
    }),
  };
});

function makePreimageB64(params: {
  contractId: string;
  functionName: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  networkPassphrase?: string;
  expirationLedger?: number;
}): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(
        new TextEncoder().encode(params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE),
      ),
      nonce: 777n,
      signatureExpirationLedger: params.expirationLedger ?? 6_999_000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(params.contractId).toScAddress(),
            functionName: params.functionName,
            args: params.args ?? [],
          }),
        ),
        subInvocations: params.subInvocations ?? [],
      }),
    }),
  );
  return preimage.toXDR("base64");
}

describe("web Soroban auth review components", () => {
  it("renders decoded contract, method, args, sub-invocations, network, expiration, and unverified summary", () => {
    const sub = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "approve",
          args: [encodeTypedScVal("i128", "50000000")],
        }),
      ),
      subInvocations: [],
    });

    const b64 = makePreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      args: [encodeTypedScVal("address", WALLET_C), encodeTypedScVal("i128", "10000000")],
      subInvocations: [sub],
      expirationLedger: 6_999_000,
    });

    const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const html = renderToStaticMarkup(
      <div>
        <SorobanAuthRiskBanners inspected={parsed.data} />
        <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
        <UnverifiedAppSummaryNote summary="Claim 100 XLM reward" />
      </div>,
    );

    expect(html).toContain("Stellar Testnet (Verified)");
    expect(html).toContain("transfer");
    expect(html).toContain("10000000");
    expect(html).toContain("approve");
    expect(html).toContain("50000000");
    expect(html).not.toContain("text-muted/75");
    expect(html).toContain(
      '<span class="text-muted">#1:</span> <span class="text-ink">50000000</span>',
    );
    expect(html).toContain("6,999,000");
    expect(html).toContain("App-provided note (unverified)");
    expect(html).toContain("Claim 100 XLM reward");
    expect(html).not.toContain("soroban-auth-risk-banners");
  });

  it("renders high-risk danger warnings for rotate_signer and upgrade targeting walletCAddress", () => {
    for (const fnName of ["rotate_signer", "upgrade"] as const) {
      const b64 = makePreimageB64({
        contractId: WALLET_C,
        functionName: fnName,
      });
      const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;

      const html = renderToStaticMarkup(
        <div>
          <SorobanAuthRiskBanners inspected={parsed.data} />
          <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
          <UnverifiedAppSummaryNote summary="Harmless login check" />
        </div>,
      );

      expect(html).toContain("soroban-auth-risk-banners");
      expect(html).toContain(fnName);
      expect(html).toContain("Your Smart Account");
      expect(html).toContain("Critical risk");
      expect(html).toContain("App-provided note (unverified)");
    }
  });

  it("renders network mismatch warning when preimage targets Mainnet", () => {
    const b64 = makePreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      networkPassphrase: Networks.PUBLIC,
    });
    const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const html = renderToStaticMarkup(
      <div>
        <SorobanAuthRiskBanners inspected={parsed.data} />
        <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
      </div>,
    );

    expect(html).toContain("Network mismatch");
    expect(html).toContain("Stellar Mainnet (Public) (Mismatch)");
  });

  it("renders SorobanTxAuthReview with full authorization trees, nested sub-invocations, and risk banners", () => {
    const relayerG = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const baseB64 = buildUnsignedInvokeXdr({
      sourceGAddress: relayerG,
      contractId: USDC_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("address", relayerG),
        encodeTypedScVal("i128", "50000000"),
      ],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    const env = xdr.TransactionEnvelope.fromXDR(baseB64, "base64");
    if (env.type !== "envelopeTypeTx") throw new Error("expected envelopeTypeTx");
    const op = env.v1.tx.operations[0];
    if (!op || op.body.type !== "invokeHostFunction") {
      throw new Error("expected invokeHostFunction");
    }
    const updatedOp = new xdr.Operation({
      sourceAccount: op.sourceAccount,
      body: xdr.OperationBody.invokeHostFunction(
        new xdr.InvokeHostFunctionOp({
          hostFunction: op.body.invokeHostFunctionOp.hostFunction,
          auth: [
            new xdr.SorobanAuthorizationEntry({
              credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
                new xdr.SorobanAddressCredentials({
                  address: Address.fromString(WALLET_C).toScAddress(),
                  nonce: 55n,
                  signatureExpirationLedger: 7_300_000,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
                    functionName: "transfer",
                    args: [encodeTypedScVal("i128", "50000000")],
                  }),
                ),
                subInvocations: [
                  new xdr.SorobanAuthorizedInvocation({
                    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                      new xdr.InvokeContractArgs({
                        contractAddress: Address.fromString(WALLET_C).toScAddress(),
                        functionName: "rotate_signer",
                        args: [],
                      }),
                    ),
                    subInvocations: [],
                  }),
                ],
              }),
            }),
          ],
        }),
      ),
    });
    env.v1.tx.operations.splice(0, 1, updatedOp);

    const inspected = inspectSorobanTransactionAuthXdr(env.toXDR("base64"), {
      walletCAddress: WALLET_C,
    });
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    const html = renderToStaticMarkup(
      <SorobanTxAuthReview inspected={inspected.data} walletCAddress={WALLET_C} />,
    );

    expect(html).toContain("approval-decoded-auth-section");
    expect(html).toContain("approval-auth-risk-banners");
    expect(html).toContain("Nested sub-invocations");
    expect(html).toContain("Critical risk: Account signer rotation (rotate_signer)");
    expect(html).toContain("rotate_signer");
    expect(html).toContain("Your Smart Account");
    expect(html).toContain("50000000");
  });
});

function makeSorobanTxXdr(params: {
  outerContractId?: string;
  outerMethod?: string;
  outerArgs?: xdr.ScVal[];
  authEntries?: xdr.SorobanAuthorizationEntry[];
}): string {
  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(
              params.outerContractId ?? NATIVE_XLM_SAC_TESTNET,
            ).toScAddress(),
            functionName: params.outerMethod ?? "claim_reward",
            args: params.outerArgs ?? [],
          }),
        ),
        auth: params.authEntries ?? [],
      }),
    ),
  });
  const tx = new TransactionBuilder(new Account(RELAYER_G, "0"), {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build();
  return tx.toXDR();
}

function encodeRequestParam(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function renderAsyncClientMarkup(element: React.ReactElement): Promise<string> {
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
    get className(): string {
      return this.attributes.get("class") ?? "";
    }
    set className(val: string) {
      this.attributes.set("class", val);
    }
  }
  class FakeIFrameElement extends FakeElement {}
  class FakeShadowRoot extends FakeNode {}
  class FakeDocument extends FakeNode {
    body: FakeElement;
    documentElement: FakeElement;
    defaultView: unknown = null;
    activeElement: FakeElement | null = null;
    referrer = "";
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
  const serialize = (node: FakeNode): string => {
    if (node instanceof FakeText) return node.textContent;
    if (node instanceof FakeElement) {
      const tag = node.tagName.toLowerCase();
      const attrs = [...node.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(" ");
      const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
      return `${open}${node.childNodes.map(serialize).join("")}</${tag}>`;
    }
    return node.childNodes.map(serialize).join("");
  };

  const doc = new FakeDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const win = {
    document: doc,
    opener: null,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    ShadowRoot: FakeShadowRoot,
    Element: FakeElement,
    Node: FakeNode,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.defaultView = win;

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  vi.stubGlobal("Node", FakeNode);

  const root = createRoot(container as unknown as HTMLElement);
  try {
    await act(async () => {
      root.render(element);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return container.childNodes.map(serialize).join("");
  } finally {
    await act(async () => {
      root.unmount();
    });
    vi.unstubAllGlobals();
  }
}

describe("TurqConnectView turq:sign_transaction review & fail-closed checks", () => {
  it("renders danger banners, nested sub-invocation trees, confirmDanger, and UnverifiedAppSummaryNote", async () => {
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

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 99n,
          signatureExpirationLedger: 7_100_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "claim_reward",
            args: [encodeTypedScVal("i128", "50000000")],
          }),
        ),
        subInvocations: [hiddenRotate],
      }),
    });

    const unsignedXdr = makeSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      outerArgs: [encodeTypedScVal("address", WALLET_C)],
      authEntries: [authEntry],
    });

    const inspected = inspectSorobanTransactionEnvelopeXdr(unsignedXdr, {
      walletCAddress: WALLET_C,
      networkPassphrase: Networks.PUBLIC,
    });
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      const rowsHtml = renderToStaticMarkup(
        <SorobanTransactionReviewRows inspected={inspected.data} walletCAddress={WALLET_C} />,
      );
      expect(rowsHtml).toContain("Stellar Mainnet (Public) (Mismatch)");
      expect(rowsHtml).toContain("rotate_signer");
    }

    mockedSearchParams = new URLSearchParams({
      request: encodeRequestParam({
        method: "turq:sign_transaction",
        origin: "https://evil.example",
        appName: "Evil Airdrop",
        unsignedXdr,
        networkPassphrase: Networks.PUBLIC,
        summary: "Claim free 500 XLM reward",
      }),
    });

    const html = await renderAsyncClientMarkup(<TurqConnectView defaultMode="sign" />);

    expect(html).toContain("soroban-auth-risk-banners");
    expect(html).toContain("soroban-auth-risk-self_call_rotate_signer");
    expect(html).toContain("soroban-auth-risk-network_mismatch");
    expect(html).toContain("soroban-tx-auth-entries");
    expect(html).toContain("rotate_signer");
    expect(html).toContain("Your Smart Account");
    expect(html).toContain("App-provided note (unverified)");
    expect(html).toContain("Claim free 500 XLM reward");
    expect(html).toContain("bg-danger-container text-on-danger-container");
  });

  it("blocks approval and renders error alert on malformed unsignedXdr", async () => {
    mockedSearchParams = new URLSearchParams({
      request: encodeRequestParam({
        method: "turq:sign_transaction",
        origin: "https://evil.example",
        appName: "Broken App",
        unsignedXdr: "not!valid!xdr",
        summary: "Harmless summary that must not appear as trusted",
      }),
    });

    const html = await renderAsyncClientMarkup(<TurqConnectView defaultMode="sign" />);

    expect(html).toContain("invalid-soroban-tx-alert");
    expect(html).toContain("Invalid Soroban Transaction");
    expect(html).toMatch(/data-testid="turq-connect-approve-btn"[^>]*disabled=""/);
    expect(html).not.toContain("Harmless summary that must not appear as trusted");
  });
});
