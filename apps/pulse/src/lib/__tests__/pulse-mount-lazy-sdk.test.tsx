/// <reference types="vite/client" />
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupFakeDom, type FakeDomEnv } from "@turq/wallet-ui/testing/dom-shim";
import pulseHealthSource from "../pulse-health.ts?raw";
import { DEFAULT_PULSE_CONTRACT_ID } from "../constants";

const pulseChainLoaded = vi.fn();

vi.mock("../pulse-chain", () => {
  pulseChainLoaded();
  throw new Error("pulse-chain must not be dynamically imported on disconnected mount");
});

import App from "../../App";

describe("TurqPulse disconnected mount lazy SDK guardrail", () => {
  let root: Root | null = null;
  let dom: FakeDomEnv | null = null;

  beforeEach(() => {
    pulseChainLoaded.mockReset();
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

  it("keeps pulse-health.ts completely free of Stellar SDK imports", () => {
    expect(pulseHealthSource).not.toContain("@stellar/stellar-sdk");
    expect(pulseHealthSource).not.toContain("stellar-xdr");
    expect(pulseHealthSource).not.toContain("pulse-chain");
  });

  it("fetches relayer health on disconnected mount without dynamically importing pulse-chain", async () => {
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
      },
    });
    const { container } = dom;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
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
      root.render(React.createElement(App));
    });

    // Flush microtasks so the mount-time health fetch resolves cleanly.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/v1/health");
    expect(fetchMock.mock.calls[0]?.[1]?.priority).toBe("low");
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(pulseChainLoaded).not.toHaveBeenCalled();
  });

  it("aborts the startup health fetch cleanly on unmount without surfacing an error", async () => {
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
      },
    });
    const { container } = dom;

    let capturedSignal: AbortSignal | null | undefined;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce((_input, init) => {
      capturedSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(React.createElement(App));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.priority).toBe("low");
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      root?.unmount();
      root = null;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(pulseChainLoaded).not.toHaveBeenCalled();
  });
});
