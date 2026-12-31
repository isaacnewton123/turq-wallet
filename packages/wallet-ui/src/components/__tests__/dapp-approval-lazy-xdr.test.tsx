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
import {
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
  type FakeNode,
} from "../../testing/dom-shim";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function findByTestId(node: FakeNode, testId: string): FakeElement | null {
  return findElement(node, (el) => el.getAttribute("data-testid") === testId);
}

describe("dapp-approval-review zero-SDK fallback for non-Soroban flows", () => {
  let root: Root | null = null;
  let dom: FakeDomEnv | null = null;

  beforeEach(() => {
    stellarXdrImportSpy.mockReset();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom?.cleanup();
    dom = null;
    vi.restoreAllMocks();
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
    dom = setupFakeDom();
    const { container } = dom;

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
