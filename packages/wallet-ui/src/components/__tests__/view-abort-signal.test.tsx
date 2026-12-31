import { formatActionableError } from "@turq/wallet-core/api-client";
import { FetchTimeoutError } from "@turq/wallet-core/fetch-with-timeout";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentPairView,
  AgentsView,
  ApproveDetailView,
  AuditView,
  ExploreView,
  PlatformAdapterProvider,
  type PlatformAdapter,
  type WalletActionsContextValue,
} from "../../index";
import { setupFakeDom as installFakeDom, type FakeElement } from "../../testing/dom-shim";
import {
  MOCK_C_ADDRESS,
  MOCK_RELAYER_ADDRESS,
  createMockPlatformAdapter,
  makeAccountInfo,
  makeIdentity,
} from "../../testing/platform-adapter";
import { WalletTestProvider } from "../../testing/wallet-test-provider";

const ALT_C_ADDRESS = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ7Q7";

function createAbortAwarePromise<T>(signal?: AbortSignal): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
    if (signal) {
      const onAbort = () => {
        const abortErr = new Error("Request was cancelled");
        abortErr.name = "AbortError";
        rej(abortErr);
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
  });
  return { promise, resolve, reject };
}

interface TestDomEnv {
  container: FakeElement;
  root: Root;
  cleanup: () => Promise<void>;
}

let env: TestDomEnv | null = null;

beforeEach(() => {
  const dom = installFakeDom();
  const root = createRoot(dom.container as unknown as Element);
  env = {
    container: dom.container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
});

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
  vi.restoreAllMocks();
});

function renderWithProviders(
  adapter: PlatformAdapter,
  element: React.ReactNode,
  options?: {
    cAddress?: string;
    announceNotice?: WalletActionsContextValue["announceNotice"];
  },
) {
  const cAddress = options?.cAddress ?? MOCK_C_ADDRESS;
  const announceNotice =
    options?.announceNotice ?? vi.fn<WalletActionsContextValue["announceNotice"]>();
  return React.createElement(
    PlatformAdapterProvider,
    { adapter },
    React.createElement(
      WalletTestProvider,
      {
        auth: {
          status: "unlocked",
          identity: makeIdentity(cAddress),
          pulseContractId: null,
          relayerGAddress: MOCK_RELAYER_ADDRESS,
        },
        data: {
          accountInfo: makeAccountInfo({ c_address: cAddress }),
          approvals: [],
        },
        actions: {
          announceNotice,
          openFreezeModal: vi.fn(),
          refreshWalletState: vi.fn(async () => {}),
        },
      },
      element,
    ),
  );
}

describe("shared wallet views AbortSignal lifecycle", () => {
  it("aborts listDapps on ExploreView unmount without error notices and surfaces timeouts", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const announceNotice = vi.fn<WalletActionsContextValue["announceNotice"]>();
    const listDapps = vi.fn((_category?: string, signal?: AbortSignal) => {
      signals.push(signal);
      return createAbortAwarePromise<never>(signal).promise;
    });

    const adapter = createMockPlatformAdapter({
      services: {
        formatActionableError,
        api: { listDapps },
      },
    });

    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter, React.createElement(ExploreView), { announceNotice }),
      );
    });

    expect(listDapps).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    await act(async () => {
      env!.root.render(null);
      await Promise.resolve();
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(announceNotice).not.toHaveBeenCalled();

    // Real timeout errors continue to surface actionable messages
    listDapps.mockRejectedValueOnce(new FetchTimeoutError(15_000));
    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter, React.createElement(ExploreView), { announceNotice }),
      );
    });

    expect(announceNotice).toHaveBeenCalledWith("error", expect.stringMatching(/timed out/i));
  });

  it("aborts listTokens on AgentsView unmount and account switch without error notices", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const announceNotice = vi.fn<WalletActionsContextValue["announceNotice"]>();
    const listTokens = vi.fn((_cAddress: string, _signAdmin: unknown, signal?: AbortSignal) => {
      signals.push(signal);
      return createAbortAwarePromise<never>(signal).promise;
    });

    const adapter = createMockPlatformAdapter({
      services: {
        formatActionableError,
        api: { listTokens },
      },
    });

    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter, React.createElement(AgentsView), {
          cAddress: MOCK_C_ADDRESS,
          announceNotice,
        }),
      );
    });

    expect(listTokens).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    // Switching active wallet account aborts stale request before starting new one
    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter, React.createElement(AgentsView), {
          cAddress: ALT_C_ADDRESS,
          announceNotice,
        }),
      );
      await Promise.resolve();
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(listTokens).toHaveBeenCalledTimes(2);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
    expect(signals[1]?.aborted).toBe(false);
    expect(announceNotice).not.toHaveBeenCalled();

    // Unmounting aborts the second request cleanly
    await act(async () => {
      env!.root.render(null);
      await Promise.resolve();
    });

    expect(signals[1]?.aborted).toBe(true);
    expect(announceNotice).not.toHaveBeenCalled();

    // Real network errors still surface actionable messages
    listTokens.mockRejectedValueOnce(new Error("Relayer offline"));
    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter, React.createElement(AgentsView), {
          cAddress: MOCK_C_ADDRESS,
          announceNotice,
        }),
      );
    });

    expect(announceNotice).toHaveBeenCalledWith("error", "Relayer offline");
  });

  it("aborts auditClassicAccount on AuditView unmount and query change without error notices", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const announceNotice = vi.fn<WalletActionsContextValue["announceNotice"]>();
    const auditClassicAccount = vi.fn((_gAddress: string, signal?: AbortSignal) => {
      signals.push(signal);
      return createAbortAwarePromise<never>(signal).promise;
    });

    const adapter1 = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        formatActionableError,
        api: { auditClassicAccount },
      },
    });

    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter1, React.createElement(AuditView), { announceNotice }),
      );
    });

    expect(auditClassicAccount).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    // Changing query param to another valid G-address aborts previous request
    const validG2 = adapter1.services.stroops.USDC_ISSUER_TESTNET;
    const adapter2 = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${validG2}`),
      },
      services: {
        formatActionableError,
        api: { auditClassicAccount },
      },
    });

    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter2, React.createElement(AuditView), { announceNotice }),
      );
      await Promise.resolve();
    });

    expect(signals[0]?.aborted).toBe(true);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(announceNotice).not.toHaveBeenCalled();

    // Unmount aborts cleanly
    await act(async () => {
      env!.root.render(null);
      await Promise.resolve();
    });

    expect(signals[1]?.aborted).toBe(true);
    expect(announceNotice).not.toHaveBeenCalled();

    // Real network errors still surface actionable messages
    auditClassicAccount.mockRejectedValueOnce(new Error("Horizon unavailable"));
    await act(async () => {
      env!.root.render(
        renderWithProviders(adapter1, React.createElement(AuditView), { announceNotice }),
      );
    });

    expect(announceNotice).toHaveBeenCalledWith("error", "Horizon unavailable");
  });

  it("aborts getApprovalItem on ApproveDetailView unmount without error state and surfaces timeouts", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const getApprovalItem = vi.fn(
      (_approvalId: string, _signAdmin: unknown, signal?: AbortSignal) => {
        signals.push(signal);
        return createAbortAwarePromise<never>(signal).promise;
      },
    );

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/approve/apr_1",
        params: { approvalId: "apr_1" },
      },
      services: {
        formatActionableError,
        api: { getApprovalItem },
      },
    });

    await act(async () => {
      env!.root.render(renderWithProviders(adapter, React.createElement(ApproveDetailView)));
    });

    expect(getApprovalItem).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    await act(async () => {
      env!.root.render(null);
      await Promise.resolve();
    });

    expect(signals[0]?.aborted).toBe(true);

    // Timeout error surfaces actionable message in ReviewErrorBox
    getApprovalItem.mockRejectedValueOnce(new FetchTimeoutError(15_000));
    await act(async () => {
      env!.root.render(renderWithProviders(adapter, React.createElement(ApproveDetailView)));
    });

    expect(env!.container.textContent).toMatch(/timed out/i);
  });

  it("aborts getPairingSession on AgentPairView unmount without error state and surfaces network errors", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const getPairingSession = vi.fn((_pairingId: string, signal?: AbortSignal) => {
      signals.push(signal);
      return createAbortAwarePromise<never>(signal).promise;
    });

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/pair/pair_1",
        params: { pairingId: "pair_1" },
      },
      services: {
        formatActionableError,
        api: { getPairingSession },
      },
    });

    await act(async () => {
      env!.root.render(renderWithProviders(adapter, React.createElement(AgentPairView)));
    });

    expect(getPairingSession).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    await act(async () => {
      env!.root.render(null);
      await Promise.resolve();
    });

    expect(signals[0]?.aborted).toBe(true);

    // Real network error surfaces actionable message in ReviewErrorBox
    getPairingSession.mockRejectedValueOnce(new Error("Network down"));
    await act(async () => {
      env!.root.render(renderWithProviders(adapter, React.createElement(AgentPairView)));
    });

    expect(env!.container.textContent).toContain("Network down");
  });
});
