import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stellarXdrImportSpy = vi.fn();

vi.mock("@turq/wallet-core/stellar-xdr", () => {
  stellarXdrImportSpy();
  throw new Error("@turq/wallet-core/stellar-xdr must not be imported for non-Soroban requests");
});

import {
  executeDappApproval,
  useDappRequestInspection,
  type DappApprovalRequest,
} from "../dapp-approval-review";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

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

describe("dapp-approval-review zero-SDK fallback for non-Soroban flows", () => {
  let root: Root | null = null;

  beforeEach(() => {
    stellarXdrImportSpy.mockReset();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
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

  it("completes turq:connect and turq:sign_message without dynamically importing stellar-xdr", async () => {
    const identity = { c_address: WALLET_C, public_key_hex: "aa".repeat(32) };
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

    const connectResult = await executeDappApproval({
      request: { method: "turq:connect" },
      identity,
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => String(err),
    });
    expect(connectResult).toEqual({
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
      network: "stellar:testnet",
    });

    const msgResult = await executeDappApproval({
      request: { method: "turq:sign_message", message: "Hello Turq" },
      identity,
      signMessageDomain: "https://pulse.turqwallet.xyz",
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => String(err),
    });
    expect(msgResult).toEqual(signed);
    expect(stellarXdrImportSpy).not.toHaveBeenCalled();
  });

  it("runs useDappRequestInspection for turq:connect and turq:sign_message without importing stellar-xdr", async () => {
    class FakeIFrameElement extends FakeElement {}
    class FakeShadowRoot extends FakeNode {}

    const doc = new FakeDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const win = {
      document: doc,
      HTMLElement: FakeElement,
      HTMLIFrameElement: FakeIFrameElement,
      ShadowRoot: FakeShadowRoot,
      Element: FakeElement,
      Node: FakeNode,
    };
    doc.defaultView = win;

    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
    vi.stubGlobal("ShadowRoot", FakeShadowRoot);
    vi.stubGlobal("Node", FakeNode);

    function InspectionHarness({ request }: { request: DappApprovalRequest }) {
      const inspection = useDappRequestInspection(request, WALLET_C);
      return (
        <button
          type="button"
          data-testid="harness-btn"
          disabled={
            inspection.inspectionLoading ||
            Boolean(inspection.authPreimageError) ||
            Boolean(inspection.txInspectionError)
          }
        >
          {inspection.inspectionLoading ? "loading" : "ready"}
        </button>
      );
    }

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(<InspectionHarness request={{ method: "turq:connect", appName: "TurqPulse" }} />);
    });

    const connectBtn = findByTestId(container, "harness-btn");
    expect(connectBtn).not.toBeNull();
    expect(connectBtn?.disabled).toBe(false);

    await act(async () => {
      root?.render(
        <InspectionHarness
          request={{
            method: "turq:sign_message",
            appName: "TurqPulse",
            message: "Sign in to TurqPulse",
          }}
        />,
      );
    });

    const msgBtn = findByTestId(container, "harness-btn");
    expect(msgBtn).not.toBeNull();
    expect(msgBtn?.disabled).toBe(false);
    expect(stellarXdrImportSpy).not.toHaveBeenCalled();
  });
});
