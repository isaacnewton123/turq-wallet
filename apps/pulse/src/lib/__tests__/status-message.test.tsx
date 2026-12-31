import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusMessage } from "@turq/wallet-ui/primitives";
import { setupFakeDom } from "@turq/wallet-ui/testing/dom-shim";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const PULSE_CONTRACT = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2KM";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockBuildSimulatedCallXdr = vi.fn<() => Promise<string>>();
const mockSubmitSponsoredTx = vi.fn<() => Promise<{ txHash: string; explorerUrl?: string }>>();
const mockFetchAllBalances = vi.fn(async () => ({
  walletXlmStroops: 50_000_000n,
  walletUsdcStroops: 0n,
  vaultXlmStroops: 0n,
  vaultUsdcStroops: 0n,
}));
const mockSignPulseTransaction = vi.fn<() => Promise<{ signedXdr: string }>>();
const mockConnectWallet = vi.fn(async () => ({
  cAddress: WALLET_C,
  publicKeyHex: "aa".repeat(32),
}));

vi.mock("../pulse-health", () => ({
  fetchPulseHealth: vi.fn(async () => ({
    pulseContractId: PULSE_CONTRACT,
    relayerAddress: RELAYER_G,
  })),
}));

vi.mock("../pulse-chain", () => ({
  fetchAllBalances: () => mockFetchAllBalances(),
  buildVaultArgs: () => [],
  buildSimulatedCallXdr: () => mockBuildSimulatedCallXdr(),
  submitSponsoredTx: () => mockSubmitSponsoredTx(),
}));

vi.mock("../turq-wallet-client", () => ({
  isExtensionInstalled: () => false,
  waitForExtensionProvider: vi.fn(async () => false),
  connectWallet: () => mockConnectWallet(),
  signPulseTransaction: () => mockSignPulseTransaction(),
}));

import App from "../../App";

describe("TurqPulse persistent StatusMessage for txStep", () => {
  let dom: ReturnType<typeof setupFakeDom>;
  let root: Root | null = null;

  beforeEach(() => {
    mockBuildSimulatedCallXdr.mockReset();
    mockSubmitSponsoredTx.mockReset();
    mockSignPulseTransaction.mockReset();
    mockConnectWallet.mockClear();
    mockFetchAllBalances.mockClear();
    dom = setupFakeDom();
    root = createRoot(dom.container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.restoreAllMocks();
  });

  it("imports StatusMessage from @turq/wallet-ui/primitives and keeps txStep live region persistently mounted across transaction steps", async () => {
    expect(typeof StatusMessage).toBe("function");

    const buildDeferred = createDeferred<string>();
    const signDeferred = createDeferred<{ signedXdr: string }>();
    const submitDeferred = createDeferred<{ txHash: string }>();

    mockBuildSimulatedCallXdr.mockImplementation(() => buildDeferred.promise);
    mockSignPulseTransaction.mockImplementation(() => signDeferred.promise);
    mockSubmitSponsoredTx.mockImplementation(() => submitDeferred.promise);

    await act(async () => {
      root!.render(<App />);
    });

    // Live region exists in the DOM before any transaction step begins.
    const txStatusNodes = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-tx-step-status",
    );
    expect(txStatusNodes).toHaveLength(1);
    const liveNode = txStatusNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    // Connect web wallet so we can submit a deposit.
    const webConnectBtn = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    const connectPropsKey = Object.keys(webConnectBtn).find((key) =>
      key.startsWith("__reactProps$"),
    )!;
    await act(async () => {
      (webConnectBtn as unknown as Record<string, { onClick: () => void }>)[
        connectPropsKey
      ]!.onClick();
    });

    // Enter amount "1" and submit form.
    const amountInput = dom.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    const inputPropsKey = Object.keys(amountInput).find((key) => key.startsWith("__reactProps$"))!;
    await act(async () => {
      (
        amountInput as unknown as Record<
          string,
          { onChange: (e: { target: { value: string } }) => void }
        >
      )[inputPropsKey]!.onChange({ target: { value: "1" } });
    });

    const form = dom.container.findAll((el) => el.tagName === "FORM")[0]!;
    const formPropsKey = Object.keys(form).find((key) => key.startsWith("__reactProps$"))!;
    await act(async () => {
      (
        form as unknown as Record<string, { onSubmit: (e: { preventDefault: () => void }) => void }>
      )[formPropsKey]!.onSubmit({ preventDefault: () => {} });
    });

    // Step 1: Preparing transaction on Stellar Testnet…
    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status")[0],
    ).toBe(liveNode);
    expect(liveNode.textContent).toBe("Preparing transaction on Stellar Testnet…");
    expect(liveNode.className).not.toBe("sr-only");
    const spinner = liveNode.findAll((el) => el.tagName === "SVG")[0];
    expect(spinner?.getAttribute("aria-hidden")).toBe("true");

    // Step 2: Approve and sign in the Turq Web Wallet window…
    await act(async () => {
      buildDeferred.resolve("UNSIGNED_XDR");
      await buildDeferred.promise;
    });
    expect(liveNode.textContent).toBe("Approve and sign in the Turq Web Wallet window…");

    // Step 3: Submitting to Stellar Testnet…
    await act(async () => {
      signDeferred.resolve({ signedXdr: "SIGNED_XDR" });
      await signDeferred.promise;
    });
    expect(liveNode.textContent).toBe("Submitting to Stellar Testnet…");

    // Completed: clears back to sr-only empty state on the exact same DOM node.
    await act(async () => {
      submitDeferred.resolve({ txHash: "a".repeat(64) });
      await submitDeferred.promise;
    });
    expect(
      dom.container.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status")[0],
    ).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });
});
