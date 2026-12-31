import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
} from "@turq/wallet-ui/testing/dom-shim";
import { DEFAULT_PULSE_CONTRACT_ID } from "../constants";

vi.mock("../pulse-chain", () => ({
  fetchAllBalances: vi.fn(async () => ({
    walletXlmStroops: 0n,
    walletUsdcStroops: 0n,
    vaultXlmStroops: 0n,
    vaultUsdcStroops: 0n,
  })),
}));

import App from "../../App";

describe("TurqPulse disconnect focus transition", () => {
  let root: Root | null = null;
  let dom: FakeDomEnv | null = null;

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

    dom = setupFakeDom({
      windowOverrides: {
        location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        CSS: { supports: () => false },
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = dom;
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
      root = createRoot(container as unknown as HTMLElement);
      root.render(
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

    dom = setupFakeDom({
      windowOverrides: {
        location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        CSS: { supports: () => false },
        turq: mockTurqProvider,
      },
    });
    const { container, doc } = dom;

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
      root = createRoot(container as unknown as HTMLElement);
      root.render(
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
});
