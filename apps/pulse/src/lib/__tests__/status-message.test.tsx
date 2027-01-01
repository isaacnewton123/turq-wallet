import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusMessage } from "@turq/wallet-ui/primitives";
import { getWebWalletUrl } from "../constants";
import { createPulseDomMount, type PulseMountEnv } from "./pulse-mount-harness";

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

const mockFetchPulseHealth = vi.fn<
  () => Promise<{ pulseContractId: string; relayerAddress: string }>
>(async () => ({
  pulseContractId: PULSE_CONTRACT,
  relayerAddress: RELAYER_G,
}));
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
  fetchPulseHealth: () => mockFetchPulseHealth(),
}));

vi.mock("../pulse-chain", () => ({
  fetchAllBalances: () => mockFetchAllBalances(),
  buildVaultArgs: () => [],
  buildSimulatedCallXdr: () => mockBuildSimulatedCallXdr(),
  submitSponsoredTx: () => mockSubmitSponsoredTx(),
}));

const mockIsExtensionInstalled = vi.fn(() => false);
const mockWaitForExtensionProvider = vi.fn(async () => false);

vi.mock("../turq-wallet-client", () => ({
  isExtensionInstalled: () => mockIsExtensionInstalled(),
  waitForExtensionProvider: () => mockWaitForExtensionProvider(),
  connectWallet: () => mockConnectWallet(),
  signPulseTransaction: () => mockSignPulseTransaction(),
}));

import App from "../../App";

function getReactProps<T>(el: unknown): T {
  const key = Object.keys(el as Record<string, unknown>).find((k) => k.startsWith("__reactProps$"));
  if (!key) {
    throw new Error("Missing __reactProps$ on element");
  }
  return (el as Record<string, T>)[key]!;
}

describe("TurqPulse persistent StatusMessage live regions", () => {
  let env: PulseMountEnv | null = null;

  beforeEach(() => {
    mockFetchPulseHealth.mockReset();
    mockFetchPulseHealth.mockResolvedValue({
      pulseContractId: PULSE_CONTRACT,
      relayerAddress: RELAYER_G,
    });
    mockBuildSimulatedCallXdr.mockReset();
    mockSubmitSponsoredTx.mockReset();
    mockSignPulseTransaction.mockReset();
    mockConnectWallet.mockReset();
    mockConnectWallet.mockResolvedValue({
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
    });
    mockIsExtensionInstalled.mockReset();
    mockIsExtensionInstalled.mockReturnValue(false);
    mockWaitForExtensionProvider.mockReset();
    mockWaitForExtensionProvider.mockResolvedValue(false);
    mockFetchAllBalances.mockReset();
    mockFetchAllBalances.mockResolvedValue({
      walletXlmStroops: 50_000_000n,
      walletUsdcStroops: 0n,
      vaultXlmStroops: 0n,
      vaultUsdcStroops: 0n,
    });
    env = createPulseDomMount({ includePulseWindowDefaults: false });
  });

  afterEach(async () => {
    await env?.cleanup();
    env = null;
    vi.restoreAllMocks();
  });

  it("imports StatusMessage from @turq/wallet-ui/primitives, announces tx steps and visible completion banner with Dismiss, and clears on dismiss, failure, or disconnect", async () => {
    expect(typeof StatusMessage).toBe("function");

    const buildDeferred = createDeferred<string>();
    const signDeferred = createDeferred<{ signedXdr: string }>();
    const submitDeferred = createDeferred<{ txHash: string }>();

    mockBuildSimulatedCallXdr.mockImplementation(() => buildDeferred.promise);
    mockSignPulseTransaction.mockImplementation(() => signDeferred.promise);
    mockSubmitSponsoredTx.mockImplementation(() => submitDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    // Live region exists in the DOM before any transaction step begins.
    const txStatusNodes = env!.container.findAll(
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
    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    // Enter amount "1" and submit form.
    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    await act(async () => {
      getReactProps<{ onChange: (e: { target: { value: string } }) => void }>(amountInput).onChange(
        { target: { value: "1" } },
      );
    });

    const form = env!.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });

    // Step 1: Preparing transaction on Stellar Testnet…
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status")[0],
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

    // Completed: announces polite completion visibly with a Dismiss control on the exact same DOM node.
    await act(async () => {
      submitDeferred.resolve({ txHash: "a".repeat(64) });
      await submitDeferred.promise;
    });
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status")[0],
    ).toBe(liveNode);
    expect(liveNode.textContent).toContain(
      "Transaction confirmed: Deposit 1.00 XLM into TurqPulse vault.",
    );
    expect(liveNode.textContent).toContain("Dismiss");
    expect(liveNode.className).not.toBe("sr-only");

    // Clicking Dismiss returns the live region to empty sr-only on the same DOM node.
    const completionDismissBtn = liveNode.findAll((el) => el.tagName === "BUTTON")[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(completionDismissBtn).onClick();
    });
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");

    // Submit button is re-enabled after txStep returns to null.
    const submitBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-submit-btn",
    )[0]!;
    expect(submitBtn.disabled).toBe(false);

    // A subsequent failed submission clears the prior completion notice and reports mapped error via pulse-action-error.
    mockBuildSimulatedCallXdr.mockRejectedValueOnce(new Error("Simulation rejected"));
    await act(async () => {
      getReactProps<{ onChange: (e: { target: { value: string } }) => void }>(amountInput).onChange(
        { target: { value: "1" } },
      );
    });
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
    const actionErrorNode = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-error",
    )[0]!;
    expect(actionErrorNode.textContent).toContain(
      "Could not prepare this transaction on Stellar Testnet. Check your balance and try again.",
    );
    const actionErrorDetails = actionErrorNode.findAll((el) => el.tagName === "DETAILS")[0];
    expect(actionErrorDetails).toBeTruthy();
    expect(actionErrorDetails?.getAttribute("open")).toBeNull();
    expect(actionErrorDetails?.textContent).toContain("Simulation rejected");

    // Disconnecting also clears any completion notice back to empty sr-only.
    mockBuildSimulatedCallXdr.mockResolvedValueOnce("UNSIGNED_XDR_2");
    mockSignPulseTransaction.mockResolvedValueOnce({ signedXdr: "SIGNED_XDR_2" });
    mockSubmitSponsoredTx.mockResolvedValueOnce({ txHash: "b".repeat(64) });
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });
    expect(liveNode.textContent).toContain(
      "Transaction confirmed: Deposit 1.00 XLM into TurqPulse vault.",
    );
    expect(liveNode.className).not.toBe("sr-only");

    const disconnectBtn = env!.container.findAll(
      (el) => el.getAttribute("aria-label") === "Disconnect wallet",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(disconnectBtn).onClick();
    });
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status")[0],
    ).toBe(liveNode);
    expect(liveNode.textContent).toBe("");
    expect(liveNode.className).toBe("sr-only");
  });

  it("keeps pulse-health-error persistently mounted as an assertive alert live region with mapped plain message and collapsed technical details", async () => {
    const healthDeferred = createDeferred<{ pulseContractId: string; relayerAddress: string }>();
    mockFetchPulseHealth.mockImplementationOnce(() => healthDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    const healthNodes = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-health-error",
    );
    expect(healthNodes).toHaveLength(1);
    const healthNode = healthNodes[0]!;
    expect(healthNode.getAttribute("role")).toBe("alert");
    expect(healthNode.getAttribute("aria-live")).toBe("assertive");
    expect(healthNode.getAttribute("aria-atomic")).toBe("true");
    expect(healthNode.className).toBe("sr-only");
    expect(healthNode.textContent).toBe("");

    await act(async () => {
      healthDeferred.reject(new Error("Relayer health endpoint offline"));
      try {
        await healthDeferred.promise;
      } catch {
        // Expected rejection
      }
    });

    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-health-error")[0],
    ).toBe(healthNode);
    expect(healthNode.textContent).toContain(
      "Could not connect to the TurqPulse service right now. Please try again in a moment.",
    );
    expect(healthNode.textContent).toContain("Try again");
    const healthDetails = healthNode.findAll((el) => el.tagName === "DETAILS")[0];
    expect(healthDetails).toBeTruthy();
    expect(healthDetails?.getAttribute("open")).toBeNull();
    expect(healthDetails?.textContent).toContain("Relayer health endpoint offline");
    expect(healthNode.className).not.toBe("sr-only");
  });

  it("isolates amountError, actionError, and persistently mounted assertive pulse-balance-error without duplicating banners or falsely invalidating untouched inputs", async () => {
    await act(async () => {
      env!.root.render(<App />);
    });

    const actionErrorNodes = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-error",
    );
    expect(actionErrorNodes).toHaveLength(1);
    const actionErrorNode = actionErrorNodes[0]!;
    expect(actionErrorNode.getAttribute("role")).toBe("alert");
    expect(actionErrorNode.getAttribute("aria-live")).toBe("assertive");
    expect(actionErrorNode.getAttribute("aria-atomic")).toBe("true");
    expect(actionErrorNode.className).toBe("sr-only");
    expect(actionErrorNode.textContent).toBe("");
    // No hidden Dismiss button remains in the DOM when actionError is null.
    expect(actionErrorNode.findAll((el) => el.tagName === "BUTTON")).toHaveLength(0);

    // pulse-balance-error is persistently mounted as an assertive live region.
    const balanceErrorNodes = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-balance-error",
    );
    expect(balanceErrorNodes).toHaveLength(1);
    const balanceErrorNode = balanceErrorNodes[0]!;
    expect(balanceErrorNode.getAttribute("role")).toBe("alert");
    expect(balanceErrorNode.getAttribute("aria-live")).toBe("assertive");
    expect(balanceErrorNode.getAttribute("aria-atomic")).toBe("true");
    expect(balanceErrorNode.className).toBe("sr-only");
    expect(balanceErrorNode.textContent).toBe("");

    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    expect(amountInput.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput.getAttribute("aria-describedby")).toBeNull();

    // Connect wallet.
    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    // Synchronous validation error sets amountError (NOT actionError), wires aria-describedby, and focuses amount input.
    const form = env!.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });

    const amountErrorNode = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-amount-error",
    )[0];
    expect(amountErrorNode).toBeTruthy();
    const amountErrorId = amountErrorNode?.getAttribute("id");
    expect(amountErrorId).toBeTruthy();
    expect(amountInput.getAttribute("aria-invalid")).toBe("true");
    expect(amountInput.getAttribute("aria-describedby")).toBe(amountErrorId);
    expect(document.activeElement).toBe(amountInput);
    expect(actionErrorNode.className).toBe("sr-only");
    expect(actionErrorNode.textContent).toBe("");

    // Switching asset clears amountError.
    const usdcAssetBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-usdc",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(usdcAssetBtn).onClick();
    });
    expect(amountInput.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput.getAttribute("aria-describedby")).toBeNull();
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-amount-error"),
    ).toHaveLength(0);

    // Re-trigger amountError and verify switching mode clears it.
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });
    expect(amountInput.getAttribute("aria-invalid")).toBe("true");
    const withdrawBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-withdraw",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(withdrawBtn).onClick();
    });
    expect(amountInput.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput.getAttribute("aria-describedby")).toBeNull();

    // Switch back to XLM Deposit for balance refresh tests.
    const xlmAssetBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-xlm",
    )[0]!;
    const depositBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-deposit",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(xlmAssetBtn).onClick();
      getReactProps<{ onClick: () => void }>(depositBtn).onClick();
    });

    // Repeated async balance refresh failures announce ONLY via pulse-balance-error,
    // keep pulse-action-error empty, and keep #pulse-vault-amount aria-invalid="false".
    const refreshBtn = env!.container.findAll(
      (el) => el.getAttribute("aria-label") === "Refresh vault balances",
    )[0]!;

    mockFetchAllBalances.mockRejectedValueOnce(new Error("RPC balance timeout"));
    await act(async () => {
      getReactProps<{ onClick: () => void }>(refreshBtn).onClick();
    });
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-balance-error")[0],
    ).toBe(balanceErrorNode);
    expect(balanceErrorNode.textContent).toContain(
      "Loading your balances timed out. Try refreshing again.",
    );
    expect(balanceErrorNode.textContent).toContain("RPC balance timeout");
    expect(balanceErrorNode.textContent).toContain("Try again");
    expect(balanceErrorNode.className).not.toBe("sr-only");
    expect(actionErrorNode.textContent).toBe("");
    expect(actionErrorNode.className).toBe("sr-only");
    expect(amountInput.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput.getAttribute("aria-describedby")).toBeNull();

    const vaultXlmNode = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-vault-balance-xlm",
    )[0]!;
    expect(vaultXlmNode.textContent).toBe("—");

    const secondRefreshDeferred = createDeferred<{
      walletXlmStroops: bigint;
      walletUsdcStroops: bigint;
      vaultXlmStroops: bigint;
      vaultUsdcStroops: bigint;
    }>();
    mockFetchAllBalances.mockImplementationOnce(() => secondRefreshDeferred.promise);

    await act(async () => {
      getReactProps<{ onClick: () => void }>(refreshBtn).onClick();
    });
    // Cleared immediately while the repeated refresh is in flight so identical errors re-announce.
    expect(balanceErrorNode.textContent).toBe("");
    expect(balanceErrorNode.className).toBe("sr-only");
    expect(vaultXlmNode.textContent).toBe("Loading…");

    await act(async () => {
      secondRefreshDeferred.reject(new Error("RPC balance timeout"));
      try {
        await secondRefreshDeferred.promise;
      } catch {
        // Expected rejection
      }
    });
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-balance-error")[0],
    ).toBe(balanceErrorNode);
    expect(balanceErrorNode.textContent).toContain(
      "Loading your balances timed out. Try refreshing again.",
    );
    expect(balanceErrorNode.textContent).toContain("RPC balance timeout");
    expect(balanceErrorNode.className).not.toBe("sr-only");
    expect(actionErrorNode.textContent).toBe("");
    expect(actionErrorNode.className).toBe("sr-only");
    expect(amountInput.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput.getAttribute("aria-describedby")).toBeNull();
  });

  it("shows loading and unavailable placeholders instead of 0.00 or empty-wallet helpers before balances confirm", async () => {
    const balancesDeferred = createDeferred<{
      walletXlmStroops: bigint;
      walletUsdcStroops: bigint;
      vaultXlmStroops: bigint;
      vaultUsdcStroops: bigint;
    }>();
    mockFetchAllBalances.mockImplementationOnce(() => balancesDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    // While initial balance fetch is in flight, show Loading… and never 0.00 or empty-wallet helper.
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-vault-balance-xlm",
      )[0]?.textContent,
    ).toBe("Loading…");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-wallet-balance-xlm",
      )[0]?.textContent,
    ).toBe("Loading…");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-available-balance",
      )[0]?.textContent,
    ).toBe("Loading…");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-zero-balance-helper",
      ),
    ).toHaveLength(0);

    // Resolve with funded balances.
    await act(async () => {
      balancesDeferred.resolve({
        walletXlmStroops: 50_000_000n,
        walletUsdcStroops: 0n,
        vaultXlmStroops: 10_000_000n,
        vaultUsdcStroops: 0n,
      });
      await balancesDeferred.promise;
    });
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-vault-balance-xlm",
      )[0]?.textContent,
    ).toBe("1.00 XLM");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-wallet-balance-xlm",
      )[0]?.textContent,
    ).toBe("5.00 XLM");
  });

  it("shows unavailable placeholders without 0.00 or empty-wallet helper when health check fails", async () => {
    mockFetchPulseHealth.mockRejectedValue(new Error("Service unavailable"));

    await act(async () => {
      env!.root.render(<App />);
    });

    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-vault-balance-xlm",
      )[0]?.textContent,
    ).toBe("—");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-available-balance",
      )[0]?.textContent,
    ).toBe("Unavailable");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-zero-balance-helper",
      ),
    ).toHaveLength(0);
  });

  it("shows USDC-specific empty deposit copy and Withdraw empty-vault helper with Switch to Deposit action", async () => {
    mockFetchAllBalances.mockResolvedValueOnce({
      walletXlmStroops: 50_000_000n,
      walletUsdcStroops: 0n,
      vaultXlmStroops: 0n,
      vaultUsdcStroops: 0n,
    });

    await act(async () => {
      env!.root.render(<App />);
    });

    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    // Switch to USDC in Deposit mode -> USDC-specific copy, no XLM faucet link.
    const usdcBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-usdc",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(usdcBtn).onClick();
    });
    const usdcHelper = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-zero-balance-helper",
    )[0];
    expect(usdcHelper).toBeTruthy();
    expect(usdcHelper?.textContent).toContain("No Testnet USDC in your wallet yet.");
    expect(usdcHelper?.textContent).not.toContain("XLM");

    // Switch to Withdraw mode -> empty-vault helper with Switch to Deposit button.
    const withdrawBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-withdraw",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(withdrawBtn).onClick();
    });
    const emptyVaultHelper = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-zero-balance-helper",
    )[0];
    expect(emptyVaultHelper).toBeTruthy();
    expect(emptyVaultHelper?.textContent).toContain("No USDC in your vault yet.");
    const switchToDepositBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-switch-to-deposit-btn",
    )[0]!;
    expect(switchToDepositBtn).toBeTruthy();

    switchToDepositBtn.focus();
    expect(document.activeElement).toBe(switchToDepositBtn);

    await act(async () => {
      getReactProps<{ onClick: () => void }>(switchToDepositBtn).onClick();
    });
    const depositToggle = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-deposit",
    )[0]!;
    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    expect(depositToggle.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(amountInput);

    // Direct clicks on the Deposit toggle remain unarmed and keep focus on the clicked button.
    await act(async () => {
      getReactProps<{ onClick: () => void }>(withdrawBtn).onClick();
    });
    depositToggle.focus();
    expect(document.activeElement).toBe(depositToggle);
    await act(async () => {
      getReactProps<{ onClick: () => void }>(depositToggle).onClick();
    });
    expect(depositToggle.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(depositToggle);
  });

  it("shows Connecting... on the active connect option and closes the popover with focus restored on connect failure", async () => {
    const connectDeferred = createDeferred<{ cAddress: string; publicKeyHex: string }>();
    mockConnectWallet.mockImplementationOnce(() => connectDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    const connectTrigger = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-btn",
    )[0]!;
    const connectErrorNode = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-error",
    )[0]!;
    expect(connectErrorNode).toBeTruthy();
    expect(connectErrorNode.getAttribute("role")).toBe("alert");
    expect(connectErrorNode.getAttribute("aria-live")).toBe("assertive");
    expect(connectErrorNode.getAttribute("aria-atomic")).toBe("true");
    expect(connectErrorNode.className).toBe("sr-only");

    const popover = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dropdown",
    )[0]!;
    const hidePopoverSpy = vi.fn();
    (
      popover as unknown as {
        hidePopover?: () => void;
        matches?: (selector: string) => boolean;
      }
    ).hidePopover = hidePopoverSpy;
    (
      popover as unknown as {
        matches?: (selector: string) => boolean;
      }
    ).matches = (selector: string) => selector === ":popover-open";

    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    expect(webConnectBtn.textContent).toContain("Connecting...");
    expect(webConnectBtn.disabled).toBe(true);

    await act(async () => {
      connectDeferred.reject(new Error("Request declined in Turq Wallet."));
      try {
        await connectDeferred.promise;
      } catch {
        // Expected rejection
      }
    });

    expect(hidePopoverSpy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(connectTrigger);
    expect(webConnectBtn.textContent).toContain("Open in browser");
    expect(webConnectBtn.disabled).toBe(false);
    expect(connectErrorNode.className).not.toBe("sr-only");
    expect(connectErrorNode.textContent).toContain("Request declined in Turq Wallet.");
    const actionErrorNode = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-error",
    )[0]!;
    expect(actionErrorNode.className).toBe("sr-only");
    expect(actionErrorNode.textContent).toBe("");

    // Dismissing pulse-connect-error returns focus to the header Connect Wallet button.
    const connectDismissBtn = connectErrorNode.findAll((el) => el.tagName === "BUTTON")[0]!;
    expect(connectDismissBtn).toBeTruthy();
    connectDismissBtn.focus();
    expect(document.activeElement).toBe(connectDismissBtn);
    await act(async () => {
      getReactProps<{ onClick: () => void }>(connectDismissBtn).onClick();
    });
    expect(connectErrorNode.className).toBe("sr-only");
    expect(connectErrorNode.textContent).toBe("");
    expect(document.activeElement).toBe(connectTrigger);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("shows separated In vault and In wallet rows, zero-balance Testnet funding link, and collapsed footer technical details", async () => {
    mockFetchPulseHealth.mockResolvedValueOnce({
      pulseContractId: PULSE_CONTRACT,
      relayerAddress: RELAYER_G,
      latestLedger: 6500123,
    } as { pulseContractId: string; relayerAddress: string });
    mockFetchAllBalances.mockResolvedValueOnce({
      walletXlmStroops: 0n,
      walletUsdcStroops: 0n,
      vaultXlmStroops: 25_000_000n,
      vaultUsdcStroops: 0n,
    });

    await act(async () => {
      env!.root.render(<App />);
    });

    // Disconnected state disables amount input and prompts to connect.
    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    expect(amountInput.disabled).toBe(true);
    const disconnectedPrompt = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-disconnected-prompt",
    )[0];
    expect(disconnectedPrompt?.textContent).toContain("Connect Turq Wallet");

    // Technical metadata is collapsed inside footer <details> and absent from primary UI.
    const techDetails = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-technical-details",
    )[0]!;
    expect(techDetails.tagName).toBe("DETAILS");
    expect(techDetails.getAttribute("open")).toBeNull();
    expect(techDetails.textContent).toContain("ML-DSA-65");
    expect(techDetails.textContent).toContain("Protocol 30");
    expect(techDetails.textContent).toContain("#6500123");

    const techDl = techDetails.findAll((el) => el.tagName === "DL")[0];
    expect(techDl).toBeTruthy();
    expect(techDl?.className).toMatch(/\bm-0\b/);
    const techDts = techDetails.findAll((el) => el.tagName === "DT");
    const techDds = techDetails.findAll((el) => el.tagName === "DD");
    expect(techDts.length).toBeGreaterThanOrEqual(4);
    expect(techDds.length).toBeGreaterThanOrEqual(4);
    for (const dd of techDds) {
      expect(dd.className).toMatch(/\bm-0\b/);
    }
    const vaultContractSpan = techDetails.findAll(
      (el) => el.tagName === "SPAN" && el.getAttribute("translate") === "no",
    )[0];
    expect(vaultContractSpan?.textContent).toContain("CBBBB");
    const mldsaDd = techDds.find((el) => el.textContent === "ML-DSA-65");
    expect(mldsaDd?.getAttribute("translate")).toBe("no");
    const protocolDd = techDds.find((el) => el.textContent === "Protocol 30");
    expect(protocolDd?.getAttribute("translate")).toBe("no");

    const mainEl = env!.container.findAll((el) => el.tagName === "MAIN")[0]!;
    expect(mainEl.textContent).not.toContain("Smart Account");
    expect(mainEl.textContent).not.toContain("ML-DSA-65");
    expect(mainEl.textContent).not.toContain("Protocol 30");

    // Connect wallet with 0 XLM wallet balance and 2.50 XLM vault balance.
    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    expect(amountInput.disabled).toBe(false);
    const xlmCard = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-xlm",
    )[0]!;
    expect(xlmCard.textContent).toContain("In vault");
    expect(xlmCard.textContent).toContain("In wallet");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-vault-balance-xlm",
      )[0]?.textContent,
    ).toBe("2.50 XLM");
    expect(
      env!.container.findAll(
        (el) => el.getAttribute("data-testid") === "pulse-wallet-balance-xlm",
      )[0]?.textContent,
    ).toBe("0.00 XLM");

    // Zero-balance helper links directly to Turq Web Wallet.
    const zeroHelper = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-zero-balance-helper",
    )[0];
    expect(zeroHelper).toBeTruthy();
    const fundingLink = zeroHelper?.findAll((el) => el.tagName === "A")[0];
    expect(fundingLink?.getAttribute("href")).toBe(getWebWalletUrl());
  });

  it("recovers focus for pulse-health-error, pulse-tx-step-status, and pulse-balance-error without stealing unrelated focus", async () => {
    await env?.cleanup();

    let envRef: PulseMountEnv | null = null;
    env = createPulseDomMount({
      includePulseWindowDefaults: false,
      querySelectorAll: (selector: string) => {
        if (!envRef) return [];
        const body = envRef.doc.body;
        if (selector === "main h1") {
          const mains = body.findAll((el) => el.tagName === "MAIN" && !el.hidden);
          for (const main of mains) {
            const heading = main.findAll((el) => el.tagName === "H1")[0];
            if (heading) return [heading];
          }
          return [];
        }
        return [];
      },
    });
    envRef = env;

    // 1. Disconnected health error: Try again falls back to main h1 because amount input is disabled.
    mockFetchPulseHealth.mockRejectedValueOnce(new Error("Relayer unreachable"));
    await act(async () => {
      env!.root.render(<App />);
    });

    const mainHeading = env!.container.findAll((el) => el.tagName === "H1")[0]!;
    const healthBanner = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-health-error",
    )[0]!;
    const healthRetryBtn = healthBanner.findAll((el) => el.tagName === "BUTTON")[0]!;
    expect(healthRetryBtn).toBeTruthy();
    healthRetryBtn.focus();
    expect(env!.doc.activeElement).toBe(healthRetryBtn);

    mockFetchPulseHealth.mockResolvedValueOnce({
      pulseContractId: PULSE_CONTRACT,
      relayerAddress: RELAYER_G,
    });
    await act(async () => {
      getReactProps<{ onClick: () => void }>(healthRetryBtn).onClick();
    });
    expect(env!.doc.activeElement).toBe(mainHeading);
    expect(env!.doc.activeElement).not.toBe(env!.doc.body);
    expect(mainHeading.getAttribute("tabindex")).toBe("-1");

    // 2. pulse-balance-error is persistently mounted as an assertive StatusMessage even when empty.
    const balanceErrorBanner = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-balance-error",
    )[0]!;
    expect(balanceErrorBanner).toBeTruthy();
    expect(balanceErrorBanner.getAttribute("role")).toBe("alert");
    expect(balanceErrorBanner.getAttribute("aria-live")).toBe("assertive");
    expect(balanceErrorBanner.getAttribute("aria-atomic")).toBe("true");
    expect(balanceErrorBanner.className).toBe("sr-only");

    // Connect wallet so amount input is enabled.
    const webConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(webConnectBtn).onClick();
    });

    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    const refreshBtn = env!.container.findAll(
      (el) => el.getAttribute("aria-label") === "Refresh vault balances",
    )[0]!;

    // 3. Connected tx completion banner: Dismiss moves focus to #pulse-vault-amount.
    mockBuildSimulatedCallXdr.mockResolvedValueOnce("UNSIGNED_XDR");
    mockSignPulseTransaction.mockResolvedValueOnce({ signedXdr: "SIGNED_XDR" });
    mockSubmitSponsoredTx.mockResolvedValueOnce({ txHash: "c".repeat(64) });
    await act(async () => {
      getReactProps<{ onChange: (e: { target: { value: string } }) => void }>(amountInput).onChange(
        { target: { value: "1" } },
      );
    });
    const form = env!.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });

    const txStatusBanner = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-tx-step-status",
    )[0]!;
    const txDismissBtn = txStatusBanner.findAll((el) => el.tagName === "BUTTON")[0]!;
    expect(txDismissBtn).toBeTruthy();
    txDismissBtn.focus();
    expect(env!.doc.activeElement).toBe(txDismissBtn);

    await act(async () => {
      getReactProps<{ onClick: () => void }>(txDismissBtn).onClick();
    });
    expect(env!.doc.activeElement).toBe(amountInput);
    expect(env!.doc.activeElement).not.toBe(env!.doc.body);

    // 4. pulse-balance-error Try again: moves focus to the active vault asset button (never disabled Refresh or body).
    const usdcAssetBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-usdc",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(usdcAssetBtn).onClick();
    });

    mockFetchAllBalances.mockRejectedValueOnce(new Error("RPC balance error"));
    await act(async () => {
      getReactProps<{ onClick: () => void }>(refreshBtn).onClick();
    });
    expect(balanceErrorBanner.className).not.toBe("sr-only");

    const balanceRetryBtn = balanceErrorBanner.findAll((el) => el.tagName === "BUTTON")[0]!;
    expect(balanceRetryBtn).toBeTruthy();
    balanceRetryBtn.focus();
    expect(env!.doc.activeElement).toBe(balanceRetryBtn);

    const retryDeferred = createDeferred<{
      walletXlmStroops: bigint;
      walletUsdcStroops: bigint;
      vaultXlmStroops: bigint;
      vaultUsdcStroops: bigint;
    }>();
    mockFetchAllBalances.mockImplementationOnce(() => retryDeferred.promise);

    await act(async () => {
      getReactProps<{ onClick: () => void }>(balanceRetryBtn).onClick();
    });
    expect(refreshBtn.disabled).toBe(true);
    expect(env!.doc.activeElement).toBe(usdcAssetBtn);
    expect(env!.doc.activeElement).not.toBe(refreshBtn);
    expect(env!.doc.activeElement).not.toBe(env!.doc.body);

    // 5. Background balance error clearing while focus is on an unrelated control leaves focus untouched.
    await act(async () => {
      retryDeferred.reject(new Error("Still offline"));
      try {
        await retryDeferred.promise;
      } catch {
        // Expected rejection
      }
    });
    expect(balanceErrorBanner.className).not.toBe("sr-only");

    const xlmAssetBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-asset-xlm",
    )[0]!;
    xlmAssetBtn.focus();
    expect(env!.doc.activeElement).toBe(xlmAssetBtn);

    mockFetchAllBalances.mockResolvedValueOnce({
      walletXlmStroops: 50_000_000n,
      walletUsdcStroops: 0n,
      vaultXlmStroops: 0n,
      vaultUsdcStroops: 0n,
    });
    await act(async () => {
      getReactProps<{ onClick: () => void }>(refreshBtn).onClick();
    });
    expect(balanceErrorBanner.className).toBe("sr-only");
    expect(env!.doc.activeElement).toBe(xlmAssetBtn);
  });

  it("opens modal AccessibleDialog from bottom CTA with available wallet first, disables CTAs while busy, and restores focus on close or error", async () => {
    const connectDeferred = createDeferred<{ cAddress: string; publicKeyHex: string }>();
    mockConnectWallet.mockImplementationOnce(() => connectDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    const bottomConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-bottom-connect-btn",
    )[0]!;
    const headerConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-btn",
    )[0]!;
    expect(bottomConnectBtn).toBeTruthy();
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-connect-dialog"),
    ).toHaveLength(0);

    // Focus and activate bottom Connect Turq Wallet CTA.
    bottomConnectBtn.focus();
    expect(env!.doc.activeElement).toBe(bottomConnectBtn);
    await act(async () => {
      getReactProps<{ onClick: () => void }>(bottomConnectBtn).onClick();
    });

    const dialog = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog",
    )[0]!;
    expect(dialog).toBeTruthy();
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog.getAttribute("closedby")).toBe("any");
    expect(dialog.className).toContain("turq-scroll");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const dialogTitle = dialog.findAll((el) => el.id === labelledBy)[0];
    expect(dialogTitle?.tagName).toBe("H1");
    expect(dialogTitle?.textContent.trim()).toBe("Connect Turq Wallet");
    expect(dialog.findAll((el) => el.tagName === "H2")).toHaveLength(0);

    // Turq Web Wallet is listed before Browser Extension when extensionReady is false and receives initial focus.
    const optionButtons = dialog.findAll(
      (el) =>
        el.getAttribute("data-testid") === "pulse-connect-dialog-web-btn" ||
        el.getAttribute("data-testid") === "pulse-connect-dialog-extension-btn",
    );
    expect(optionButtons.map((b) => b.getAttribute("data-testid"))).toEqual([
      "pulse-connect-dialog-web-btn",
      "pulse-connect-dialog-extension-btn",
    ]);
    expect(env!.doc.activeElement).toBe(optionButtons[0]);

    // Closing the modal via the close button restores focus to the bottom CTA.
    const closeBtn = dialog.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog-close",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(closeBtn).onClick();
    });
    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-connect-dialog"),
    ).toHaveLength(0);
    expect(env!.doc.activeElement).toBe(bottomConnectBtn);

    // Reopen and initiate web wallet connect -> dialog becomes non-dismissible and both CTAs show Connecting…
    await act(async () => {
      getReactProps<{ onClick: () => void }>(bottomConnectBtn).onClick();
    });
    const reopenedDialog = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog",
    )[0]!;
    const dialogWebBtn = reopenedDialog.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog-web-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(dialogWebBtn).onClick();
    });

    expect(reopenedDialog.getAttribute("closedby")).toBe("none");
    expect(headerConnectBtn.disabled).toBe(true);
    expect(headerConnectBtn.textContent).toContain("Connecting…");
    expect(bottomConnectBtn.disabled).toBe(true);
    expect(bottomConnectBtn.textContent).toContain("Connecting…");
    expect(dialogWebBtn.disabled).toBe(true);
    expect(dialogWebBtn.textContent).toContain("Connecting…");

    // Rejecting connect closes the dialog, re-enables CTAs, restores focus to bottom CTA, and shows error in vault card.
    await act(async () => {
      connectDeferred.reject(new Error("Request declined in Turq Wallet."));
      try {
        await connectDeferred.promise;
      } catch {
        // Expected rejection
      }
    });

    expect(
      env!.container.findAll((el) => el.getAttribute("data-testid") === "pulse-connect-dialog"),
    ).toHaveLength(0);
    expect(headerConnectBtn.disabled).toBe(false);
    expect(headerConnectBtn.textContent).toContain("Connect Wallet");
    expect(bottomConnectBtn.disabled).toBe(false);
    expect(bottomConnectBtn.textContent).toContain("Connect Turq Wallet");
    expect(env!.doc.activeElement).toBe(bottomConnectBtn);

    const vaultCard = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-vault-card",
    )[0]!;
    const cardActionError = vaultCard.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-action-error",
    )[0]!;
    expect(cardActionError.textContent).toContain("Request declined in Turq Wallet.");
    const headerConnectError = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-error",
    )[0]!;
    expect(headerConnectError.className).toBe("sr-only");
    expect(headerConnectError.textContent).toBe("");

    // Dismissing pulse-action-error while disconnected returns focus to pulse-bottom-connect-btn.
    const cardDismissBtn = cardActionError.findAll((el) => el.tagName === "BUTTON")[0]!;
    expect(cardDismissBtn).toBeTruthy();
    cardDismissBtn.focus();
    expect(env!.doc.activeElement).toBe(cardDismissBtn);
    await act(async () => {
      getReactProps<{ onClick: () => void }>(cardDismissBtn).onClick();
    });
    expect(cardActionError.className).toBe("sr-only");
    expect(cardActionError.textContent).toBe("");
    expect(env!.doc.activeElement).toBe(bottomConnectBtn);
    expect(env!.doc.activeElement).not.toBe(env!.doc.body);
  });

  it("lists Browser Extension first when extensionReady is true and renders tx spinner + in-card status region during submission", async () => {
    mockIsExtensionInstalled.mockReturnValue(true);
    mockWaitForExtensionProvider.mockResolvedValue(true);

    const buildDeferred = createDeferred<string>();
    mockBuildSimulatedCallXdr.mockImplementationOnce(() => buildDeferred.promise);

    await act(async () => {
      env!.root.render(<App />);
    });

    // Header popover lists Browser Extension before Turq Web Wallet when extensionReady is true.
    const popover = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dropdown",
    )[0]!;
    const popoverOptionIds = popover
      .findAll(
        (el) =>
          el.getAttribute("data-testid") === "pulse-connect-extension-btn" ||
          el.getAttribute("data-testid") === "pulse-connect-web-btn",
      )
      .map((el) => el.getAttribute("data-testid"));
    expect(popoverOptionIds).toEqual(["pulse-connect-extension-btn", "pulse-connect-web-btn"]);

    // Modal dialog also lists Browser Extension first when extensionReady is true.
    const bottomConnectBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-bottom-connect-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(bottomConnectBtn).onClick();
    });
    const dialog = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog",
    )[0]!;
    const dialogOptionIds = dialog
      .findAll(
        (el) =>
          el.getAttribute("data-testid") === "pulse-connect-dialog-extension-btn" ||
          el.getAttribute("data-testid") === "pulse-connect-dialog-web-btn",
      )
      .map((el) => el.getAttribute("data-testid"));
    expect(dialogOptionIds).toEqual([
      "pulse-connect-dialog-extension-btn",
      "pulse-connect-dialog-web-btn",
    ]);

    // Connect via dialog extension button.
    const extBtn = dialog.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-connect-dialog-extension-btn",
    )[0]!;
    await act(async () => {
      getReactProps<{ onClick: () => void }>(extBtn).onClick();
    });

    // Verify vault card contains pulse-tx-step-status and pulse-action-error, while pulse-health-error is outside vault card.
    const vaultCard = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-vault-card",
    )[0]!;
    expect(
      vaultCard.findAll((el) => el.getAttribute("data-testid") === "pulse-tx-step-status"),
    ).toHaveLength(1);
    expect(
      vaultCard.findAll((el) => el.getAttribute("data-testid") === "pulse-action-error"),
    ).toHaveLength(1);
    expect(
      vaultCard.findAll((el) => el.getAttribute("data-testid") === "pulse-health-error"),
    ).toHaveLength(0);

    // Submit a deposit and verify pulse-submit-btn shows inline spinner and txStep label.
    const amountInput = env!.container.findAll(
      (el) => el.getAttribute("id") === "pulse-vault-amount",
    )[0]!;
    await act(async () => {
      getReactProps<{ onChange: (e: { target: { value: string } }) => void }>(amountInput).onChange(
        { target: { value: "1" } },
      );
    });
    const form = env!.container.findAll((el) => el.tagName === "FORM")[0]!;
    await act(async () => {
      getReactProps<{ onSubmit: (e: { preventDefault: () => void }) => void }>(form).onSubmit({
        preventDefault: () => {},
      });
    });

    const submitBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "pulse-submit-btn",
    )[0]!;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toContain("Preparing transaction on Stellar Testnet…");
    const submitSpinner = submitBtn.findAll((el) => el.tagName === "SVG")[0];
    expect(submitSpinner?.getAttribute("aria-hidden")).toBe("true");

    // Clean up pending promise.
    await act(async () => {
      buildDeferred.reject(new Error("Cancelled"));
      try {
        await buildDeferred.promise;
      } catch {
        // Expected rejection
      }
    });
  });
});
