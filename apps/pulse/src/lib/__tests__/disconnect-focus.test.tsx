import { StrictMode, act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEvent, findElement } from "@turq/wallet-ui/testing/dom-shim";
import { DEFAULT_PULSE_CONTRACT_ID } from "../constants";
import { createPulseDomMount, type PulseMountEnv } from "./pulse-mount-harness";

const mockBuildSimulatedCallXdr = vi.fn(async () => "UNSIGNED_XDR");

vi.mock("../pulse-chain", () => ({
  fetchAllBalances: vi.fn(async () => ({
    walletXlmStroops: 50_000_000n,
    walletUsdcStroops: 0n,
    vaultXlmStroops: 0n,
    vaultUsdcStroops: 0n,
  })),
  buildVaultArgs: () => [],
  buildSimulatedCallXdr: () => mockBuildSimulatedCallXdr(),
  submitSponsoredTx: vi.fn(),
}));

import App from "../../App";

describe("TurqPulse disconnect focus transition", () => {
  let env: PulseMountEnv | null = null;

  afterEach(async () => {
    await env?.cleanup();
    env = null;
    vi.restoreAllMocks();
  });

  it("moves focus to Connect Wallet (connectTriggerRef) when Disconnect wallet is activated under StrictMode", async () => {
    const listeners = new Map<string, Set<(payload?: unknown) => void>>();
    const mockTurqProvider = {
      isTurq: true,
      getAccount: vi.fn(async () => ({
        cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        network: "testnet",
      })),
      disconnect: vi.fn(async () => {}),
      on: vi.fn((event: string, fn: (payload?: unknown) => void) => {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(fn);
      }),
      off: vi.fn((event: string, fn: (payload?: unknown) => void) => {
        listeners.get(event)?.delete(fn);
      }),
    };

    env = createPulseDomMount({
      windowOverrides: {
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = env;
    const outsideBtn = doc.createElement("button");
    doc.body.appendChild(outsideBtn);
    outsideBtn.focus();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      env!.root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });

    // Wait for waitForExtensionProvider + getAccount hydration.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial mount and async extension account hydration must not steal focus.
    expect(doc.activeElement).toBe(outsideBtn);

    const disconnectBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Disconnect wallet",
    );
    expect(disconnectBtn).not.toBeNull();
    disconnectBtn?.focus();
    expect(doc.activeElement).toBe(disconnectBtn);

    await act(async () => {
      disconnectBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockTurqProvider.disconnect).toHaveBeenCalledTimes(1);
    const connectBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-btn",
    );
    expect(connectBtn).not.toBeNull();
    expect(doc.activeElement).toBe(connectBtn);
  });

  it("does not steal focus when a background extension disconnect event fires while focused elsewhere", async () => {
    const listeners = new Map<string, Set<(payload?: unknown) => void>>();
    const mockTurqProvider = {
      isTurq: true,
      getAccount: vi.fn(async () => ({
        cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        network: "testnet",
      })),
      disconnect: vi.fn(async () => {}),
      on: vi.fn((event: string, fn: (payload?: unknown) => void) => {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(fn);
      }),
      off: vi.fn((event: string, fn: (payload?: unknown) => void) => {
        listeners.get(event)?.delete(fn);
      }),
    };

    env = createPulseDomMount({
      windowOverrides: {
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = env;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      env!.root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const disconnectBtnBeforeBg = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Disconnect wallet",
    );
    expect(disconnectBtnBeforeBg).not.toBeNull();

    const amountInput = findElement(container, (el) => el.id === "pulse-vault-amount");
    expect(amountInput).not.toBeNull();
    amountInput?.focus();
    expect(doc.activeElement).toBe(amountInput);

    // Emit background disconnect from extension while user is typing in amount input.
    await act(async () => {
      for (const fn of listeners.get("disconnect") ?? []) {
        fn();
      }
      await Promise.resolve();
    });

    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "pulse-connect-btn"),
    ).not.toBeNull();
    expect(doc.activeElement).toBe(amountInput);
  });

  it("moves focus to #pulse-vault-amount when Dismiss on pulse-action-error is activated, without stealing focus when typing clears the error", async () => {
    const mockTurqProvider = {
      isTurq: true,
      getAccount: vi.fn(async () => ({
        cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        network: "testnet",
      })),
      disconnect: vi.fn(async () => {}),
      on: vi.fn(),
      off: vi.fn(),
    };

    env = createPulseDomMount({
      windowOverrides: {
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = env;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      env!.root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const amountInput = findElement(container, (el) => el.id === "pulse-vault-amount");
    const submitBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-submit-btn",
    );
    const form = findElement(container, (el) => el.tagName === "FORM");
    expect(amountInput).not.toBeNull();
    expect(submitBtn).not.toBeNull();
    expect(form).not.toBeNull();

    // Trigger an action error by submitting a valid amount when simulation fails.
    const reactPropsKey = Object.keys(amountInput!).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const triggerAmountChange = (value: string) => {
      const onChange = (
        amountInput as unknown as Record<
          string,
          { onChange?: (e: { target: { value: string } }) => void }
        >
      )[reactPropsKey!]?.onChange;
      amountInput!.value = value;
      onChange?.({ target: { value } });
    };

    mockBuildSimulatedCallXdr.mockRejectedValueOnce(new Error("Simulation rejected"));
    await act(async () => {
      triggerAmountChange("1");
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const errorBanner = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-action-error",
    );
    const dismissBtn = errorBanner
      ? findElement(
          errorBanner,
          (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Dismiss",
        )
      : null;
    expect(dismissBtn).not.toBeNull();

    // Focus Dismiss and activate it -> focus returns to #pulse-vault-amount (never document.body).
    dismissBtn?.focus();
    expect(doc.activeElement).toBe(dismissBtn);

    await act(async () => {
      dismissBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(
      findElement(
        errorBanner!,
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Dismiss",
      ),
    ).toBeNull();
    expect(doc.activeElement).toBe(amountInput);
    expect(doc.activeElement).not.toBe(doc.body);

    // Re-trigger action error, then clear it by typing in #pulse-vault-amount -> focus stays on other control.
    mockBuildSimulatedCallXdr.mockRejectedValueOnce(new Error("Simulation rejected"));
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      findElement(
        errorBanner!,
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Dismiss",
      ),
    ).not.toBeNull();

    const otherBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-asset-usdc",
    );
    expect(otherBtn).not.toBeNull();
    otherBtn?.focus();

    // Simulate input onChange while focus is on another control -> unarmed clear must not steal focus.
    await act(async () => {
      triggerAmountChange("10");
    });

    expect(
      findElement(
        errorBanner!,
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Dismiss",
      ),
    ).toBeNull();
    expect(doc.activeElement).toBe(otherBtn);
  });

  it("restores focus to pulse-connect-btn when the connect popover closes via toggle while focus is inside the popover", async () => {
    const mockTurqProvider = {
      isTurq: true,
      getAccount: vi.fn(async () => null),
      disconnect: vi.fn(async () => {}),
      on: vi.fn(),
      off: vi.fn(),
    };

    env = createPulseDomMount({
      windowOverrides: {
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = env;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      env!.root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const connectBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-btn",
    );
    const connectPopover = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-dropdown",
    );
    const webOptionBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-web-btn",
    );
    expect(connectBtn).not.toBeNull();
    expect(connectPopover).not.toBeNull();
    expect(webOptionBtn).not.toBeNull();
    expect(connectBtn?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      connectPopover?.dispatchEvent(
        Object.assign(new FakeEvent("toggle", { bubbles: false }), { newState: "open" }),
      );
    });
    expect(connectBtn?.getAttribute("aria-expanded")).toBe("true");

    webOptionBtn?.focus();
    expect(doc.activeElement).toBe(webOptionBtn);

    await act(async () => {
      connectPopover?.dispatchEvent(
        Object.assign(new FakeEvent("toggle", { bubbles: false }), { newState: "closed" }),
      );
    });

    expect(connectBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(doc.activeElement).toBe(connectBtn);
  });

  it("does not steal focus from an outside control when the connect popover closes via toggle", async () => {
    const mockTurqProvider = {
      isTurq: true,
      getAccount: vi.fn(async () => null),
      disconnect: vi.fn(async () => {}),
      on: vi.fn(),
      off: vi.fn(),
    };

    env = createPulseDomMount({
      windowOverrides: {
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = env;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await act(async () => {
      env!.root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const connectBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-btn",
    );
    const connectPopover = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pulse-connect-dropdown",
    );
    const amountInput = findElement(container, (el) => el.id === "pulse-vault-amount");
    expect(connectBtn).not.toBeNull();
    expect(connectPopover).not.toBeNull();
    expect(amountInput).not.toBeNull();

    await act(async () => {
      connectPopover?.dispatchEvent(
        Object.assign(new FakeEvent("toggle", { bubbles: false }), { newState: "open" }),
      );
    });
    expect(connectBtn?.getAttribute("aria-expanded")).toBe("true");

    // User dismisses the popover by clicking an outside focusable control.
    amountInput?.focus();
    expect(doc.activeElement).toBe(amountInput);

    await act(async () => {
      connectPopover?.dispatchEvent(
        Object.assign(new FakeEvent("toggle", { bubbles: false }), { newState: "closed" }),
      );
    });

    expect(connectBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(doc.activeElement).toBe(amountInput);
  });
});
