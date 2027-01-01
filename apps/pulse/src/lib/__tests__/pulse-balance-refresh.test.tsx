import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
} from "@turq/wallet-ui/testing/dom-shim";
import { DEFAULT_PULSE_CONTRACT_ID } from "../constants";
import type { PulseBalances } from "../pulse-chain";

interface FetchBalancesCall {
  userCAddress: string;
  signal?: AbortSignal;
  resolve: (balances: PulseBalances) => void;
  reject: (err: unknown) => void;
}

const fetchBalanceCalls: FetchBalancesCall[] = [];

vi.mock("../pulse-chain", () => ({
  fetchAllBalances: vi.fn(
    (params: { userCAddress: string; signal?: AbortSignal }) =>
      new Promise<PulseBalances>((resolve, reject) => {
        fetchBalanceCalls.push({
          userCAddress: params.userCAddress,
          signal: params.signal,
          resolve,
          reject,
        });
      }),
  ),
}));

import App from "../../App";

describe("TurqPulse overlapping balance refresh cancellation", () => {
  let root: Root | null = null;
  let dom: FakeDomEnv | null = null;

  beforeEach(() => {
    fetchBalanceCalls.length = 0;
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

  it("aborts superseded balance loads on account switch and discards stale responses without error", async () => {
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    const mockTurq = {
      isTurq: true as const,
      getAccount: vi.fn(async () => ({
        cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
        publicKeyHex: "aa".repeat(32),
        network: "stellar:testnet",
      })),
      connect: vi.fn(),
      disconnect: vi.fn(async () => {}),
      signTransaction: vi.fn(),
      on: vi.fn((event: string, cb: (payload: unknown) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      }),
      off: vi.fn((event: string, cb: (payload: unknown) => void) => {
        listeners.get(event)?.delete(cb);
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
        turq: mockTurq,
      },
    });
    const { container } = dom;

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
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

    await act(async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });

    expect(fetchBalanceCalls).toHaveLength(1);
    const firstCall = fetchBalanceCalls[0]!;
    expect(firstCall.signal).toBeInstanceOf(AbortSignal);
    expect(firstCall.signal?.aborted).toBe(false);

    // Switch account while the first balance load is still in flight
    await act(async () => {
      for (const cb of listeners.get("accountsChanged") ?? []) {
        cb({ cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM" });
      }
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });

    expect(firstCall.signal?.aborted).toBe(true);
    expect(fetchBalanceCalls).toHaveLength(2);
    const secondCall = fetchBalanceCalls[1]!;
    expect(secondCall.signal?.aborted).toBe(false);

    // Newer balance load resolves first
    await act(async () => {
      secondCall.resolve({
        walletXlmStroops: 90_000_000n,
        walletUsdcStroops: 50_000_000n,
        vaultXlmStroops: 20_000_000n,
        vaultUsdcStroops: 10_000_000n,
      });
      await Promise.resolve();
    });

    // Superseded request rejects with AbortError afterwards — must be ignored cleanly
    await act(async () => {
      const abortErr = new Error("Request was cancelled");
      abortErr.name = "AbortError";
      firstCall.reject(abortErr);
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain("timed out");
    expect(container.textContent).not.toContain("Could not load your balances");
    expect(container.textContent).toContain("9.00");
  });

  it("forwards req.signal to fetchPulseHealth when health is null and aborts cleanly on account switch", async () => {
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    const mockTurq = {
      isTurq: true as const,
      getAccount: vi.fn(async () => ({
        cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
        publicKeyHex: "aa".repeat(32),
        network: "stellar:testnet",
      })),
      connect: vi.fn(),
      disconnect: vi.fn(async () => {}),
      signTransaction: vi.fn(),
      on: vi.fn((event: string, cb: (payload: unknown) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      }),
      off: vi.fn((event: string, cb: (payload: unknown) => void) => {
        listeners.get(event)?.delete(cb);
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
        turq: mockTurq,
      },
    });
    const { container } = dom;

    const healthSignals: Array<AbortSignal | undefined> = [];
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockImplementation((_input, init) => {
        const signal = init?.signal ?? undefined;
        healthSignals.push(signal);
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      });

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(React.createElement(App));
    });

    await act(async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });

    // Initial mount health check failed so `health` is null and Refresh is enabled
    expect(healthSignals).toHaveLength(0);
    expect(fetchBalanceCalls).toHaveLength(0);

    // Trigger refreshBalances via the Refresh button while `health` is null
    const refreshBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Refresh vault balances",
    );
    expect(refreshBtn).not.toBeNull();

    await act(async () => {
      refreshBtn?.dispatchEvent(new FakeEvent("click"));
      for (let i = 0; i < 4; i++) {
        await Promise.resolve();
      }
    });

    expect(healthSignals).toHaveLength(1);
    const refreshHealthSignal = healthSignals[0];
    expect(refreshHealthSignal).toBeInstanceOf(AbortSignal);
    expect(refreshHealthSignal?.aborted).toBe(false);

    // Switch accounts while the refresh-triggered health request is still in flight
    await act(async () => {
      for (const cb of listeners.get("accountsChanged") ?? []) {
        cb({ cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM" });
      }
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });

    expect(refreshHealthSignal?.aborted).toBe(true);
    expect(fetchBalanceCalls).toHaveLength(0);
    expect(container.textContent).not.toContain("Could not reach");
    expect(container.textContent).not.toContain("Try again");
    expect(container.textContent).not.toContain("timed out");
  });
});
