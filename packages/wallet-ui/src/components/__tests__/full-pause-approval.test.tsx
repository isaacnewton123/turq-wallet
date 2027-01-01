import { ApiError } from "@turq/wallet-core/api-client";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FullPauseApprovalView,
  PlatformAdapterProvider,
  type PlatformStellarXdr,
} from "../../index";
import { findElement, type FakeElement } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import {
  MOCK_C_ADDRESS,
  MOCK_RELAYER_ADDRESS,
  createMockPlatformAdapter,
  makeAccountInfo,
  makeIdentity,
} from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";

let env: FakeDomMountEnv<Root> | null = null;

function mountDom(): FakeDomMountEnv<Root> {
  env = createFakeDomMount({ createRoot, act });
  return env;
}

function dispatchClick(el: FakeElement) {
  const reactPropsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  const onClick = reactPropsKey
    ? (el as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey]?.onClick
    : undefined;
  if (typeof onClick === "function") {
    onClick();
  } else {
    el.click();
  }
}

function createMockStellarXdr(overrides: Partial<PlatformStellarXdr> = {}) {
  const encodeTypedScVal =
    overrides.encodeTypedScVal ?? vi.fn((_type: string, val: unknown) => `scval:${String(val)}`);
  const runRecordingSimulation =
    overrides.runRecordingSimulation ??
    vi.fn(async () => ({
      assembledXdrB64: "assembled-xdr-b64",
      latestLedger: 100,
      expirationLedger: 120,
      minResourceFeeStroops: "10000",
      returnValue: null,
    }));
  const signAndEnforceEnvelope =
    overrides.signAndEnforceEnvelope ??
    vi.fn(async () => ({
      enforcingTxXdr: "enforcing-tx-xdr",
    }));

  const mod = {
    ...overrides,
    encodeTypedScVal,
    runRecordingSimulation,
    signAndEnforceEnvelope,
  } as unknown as PlatformStellarXdr;

  return {
    mod,
    encodeTypedScVal,
    runRecordingSimulation,
    signAndEnforceEnvelope,
  };
}

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
});

describe("FullPauseApprovalView chain-first unpause, deployment-aware sync, and inline recovery", () => {
  it("renders unpause-specific backLabel and checkbox copy when accountInfo.is_frozen is true", async () => {
    const dom = mountDom();
    const adapter = createMockPlatformAdapter();

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createWalletTestSlices({
              identity: makeIdentity(),
              relayerGAddress: MOCK_RELAYER_ADDRESS,
              accountInfo: makeAccountInfo({ is_frozen: true, deployed: true }),
              freezeModalOpen: true,
            })}
          >
            <FullPauseApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const screen = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "full-pause-screen",
    );
    expect(screen).not.toBeNull();

    const backBtn = findElement(
      screen!,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Cancel wallet unpause",
    );
    expect(backBtn).not.toBeNull();

    const checkboxLabel = findElement(
      screen!,
      (el) => el.tagName === "LABEL" && el.getAttribute("for") === "sync-onchain-freeze",
    );
    expect(checkboxLabel).not.toBeNull();
    expect(checkboxLabel!.textContent).toContain(
      "Also unpause directly on the Stellar network (recommended).",
    );
    expect(checkboxLabel!.textContent).not.toContain("enforce this pause");
  });

  it("executes submitOnChainFreeze(false) before freezeWallet(c_address, false, txHash) when unpausing a deployed wallet", async () => {
    const dom = mountDom();
    const callOrder: string[] = [];
    const xdr = createMockStellarXdr({
      runRecordingSimulation: vi.fn(async (params) => {
        callOrder.push(`sim:${params.method}:${String(params.args[0])}`);
        return {
          assembledXdrB64: "assembled-unpause-xdr",
          latestLedger: 100,
          expirationLedger: 120,
          minResourceFeeStroops: "10000",
          returnValue: null,
        };
      }),
    });

    const sponsorTx = vi.fn(async () => {
      callOrder.push("sponsorTx");
      return {
        tx_hash: "tx_unpause_chain_hash",
        status: "SUCCESS",
        ledger: 121,
        fee_stroops: 100,
        stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_unpause_chain_hash",
      };
    });
    const freezeWallet = vi.fn(async (cAddress: string, isFrozen: boolean, txHash?: string) => {
      callOrder.push(`freezeWallet:${String(isFrozen)}:${txHash ?? "none"}`);
      return { c_address: cAddress, is_frozen: isFrozen, cancelled_approvals: 0 };
    });
    const refreshWalletState = vi.fn(async () => {
      callOrder.push("refreshWalletState");
    });
    const closeFreezeModal = vi.fn(() => {
      callOrder.push("closeFreezeModal");
    });
    const announceNotice = vi.fn();

    const adapter = createMockPlatformAdapter({
      services: {
        api: { sponsorTx, freezeWallet },
        loadStellarXdr: vi.fn(async () => xdr.mod),
      },
    });

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createWalletTestSlices({
              identity: makeIdentity(),
              relayerGAddress: MOCK_RELAYER_ADDRESS,
              accountInfo: makeAccountInfo({ is_frozen: true, deployed: true }),
              freezeModalOpen: true,
              refreshWalletState,
              closeFreezeModal,
              announceNotice,
            })}
          >
            <FullPauseApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const confirmBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pause-confirm-btn",
    );
    expect(confirmBtn).not.toBeNull();

    await act(async () => {
      dispatchClick(confirmBtn!);
      await Promise.resolve();
    });

    expect(callOrder).toEqual([
      "sim:set_frozen:scval:false",
      "sponsorTx",
      "freezeWallet:false:tx_unpause_chain_hash",
      "refreshWalletState",
      "closeFreezeModal",
    ]);
    expect(freezeWallet).toHaveBeenCalledWith(
      MOCK_C_ADDRESS,
      false,
      "tx_unpause_chain_hash",
      expect.any(Function),
    );
    expect(announceNotice).toHaveBeenCalledWith("success", "Wallet activity resumed.");
  });

  it("leaves server paused, refreshes wallet state, and shows inline ReviewErrorBox if on-chain unpause throws", async () => {
    const dom = mountDom();
    const xdr = createMockStellarXdr();
    const sponsorTx = vi.fn(async () => {
      throw new ApiError(502, "UPSTREAM_STELLAR_ERROR", "Stellar RPC temporarily unavailable");
    });
    const freezeWallet = vi.fn(async (cAddress: string, isFrozen: boolean) => ({
      c_address: cAddress,
      is_frozen: isFrozen,
      cancelled_approvals: 0,
    }));
    const refreshWalletState = vi.fn(async () => {});
    const closeFreezeModal = vi.fn();

    const adapter = createMockPlatformAdapter({
      services: {
        api: { sponsorTx, freezeWallet },
        loadStellarXdr: vi.fn(async () => xdr.mod),
      },
    });

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createWalletTestSlices({
              identity: makeIdentity(),
              relayerGAddress: MOCK_RELAYER_ADDRESS,
              accountInfo: makeAccountInfo({ is_frozen: true, deployed: true }),
              freezeModalOpen: true,
              refreshWalletState,
              closeFreezeModal,
            })}
          >
            <FullPauseApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const confirmBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pause-confirm-btn",
    );
    await act(async () => {
      dispatchClick(confirmBtn!);
      await Promise.resolve();
    });

    expect(freezeWallet).not.toHaveBeenCalled();
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(closeFreezeModal).not.toHaveBeenCalled();

    const errorBox = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pause-error-box",
    );
    expect(errorBox).not.toBeNull();
    expect(errorBox!.getAttribute("role")).toBe("alert");
    expect(errorBox!.getAttribute("aria-live")).toBe("assertive");
    expect(errorBox!.textContent).toContain("Could not unpause wallet");

    const retryBtn = findElement(
      errorBox!,
      (el) => el.getAttribute("data-testid") === "pause-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
  });

  it("preserves recorded txHash when freezeWallet fails after on-chain unpause and retries only freezeWallet", async () => {
    const dom = mountDom();
    const xdr = createMockStellarXdr();
    const sponsorTx = vi.fn(async () => ({
      tx_hash: "tx_recorded_unpause_hash",
      status: "SUCCESS",
      ledger: 122,
      fee_stroops: 100,
      stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_recorded_unpause_hash",
    }));
    const freezeWallet = vi
      .fn()
      .mockRejectedValueOnce(new Error("Temporary server error"))
      .mockResolvedValueOnce({
        c_address: MOCK_C_ADDRESS,
        is_frozen: false,
        cancelled_approvals: 0,
      });
    const refreshWalletState = vi.fn(async () => {});
    const closeFreezeModal = vi.fn();

    const adapter = createMockPlatformAdapter({
      services: {
        api: { sponsorTx, freezeWallet },
        loadStellarXdr: vi.fn(async () => xdr.mod),
      },
    });

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createWalletTestSlices({
              identity: makeIdentity(),
              relayerGAddress: MOCK_RELAYER_ADDRESS,
              accountInfo: makeAccountInfo({ is_frozen: true, deployed: true }),
              freezeModalOpen: true,
              refreshWalletState,
              closeFreezeModal,
            })}
          >
            <FullPauseApprovalView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    // First attempt: on-chain succeeds, server update fails
    const confirmBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pause-confirm-btn",
    );
    await act(async () => {
      dispatchClick(confirmBtn!);
      await Promise.resolve();
    });

    expect(sponsorTx).toHaveBeenCalledTimes(1);
    expect(freezeWallet).toHaveBeenCalledTimes(1);
    expect(freezeWallet).toHaveBeenLastCalledWith(
      MOCK_C_ADDRESS,
      false,
      "tx_recorded_unpause_hash",
      expect.any(Function),
    );
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(closeFreezeModal).not.toHaveBeenCalled();

    const errorBox = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "pause-error-box",
    );
    expect(errorBox).not.toBeNull();
    expect(errorBox!.textContent).toContain("Temporary server error");
    expect(errorBox!.textContent).toContain("without sending a second transaction");

    // Retry via inline retry button -> skips on-chain and submits only freezeWallet with saved txHash
    const retryBtn = findElement(
      errorBox!,
      (el) => el.getAttribute("data-testid") === "pause-retry-btn",
    );
    expect(retryBtn).not.toBeNull();
    await act(async () => {
      dispatchClick(retryBtn!);
      await Promise.resolve();
    });

    expect(sponsorTx).toHaveBeenCalledTimes(1);
    expect(xdr.runRecordingSimulation).toHaveBeenCalledTimes(1);
    expect(freezeWallet).toHaveBeenCalledTimes(2);
    expect(freezeWallet).toHaveBeenLastCalledWith(
      MOCK_C_ADDRESS,
      false,
      "tx_recorded_unpause_hash",
      expect.any(Function),
    );
    expect(refreshWalletState).toHaveBeenCalledTimes(2);
    expect(closeFreezeModal).toHaveBeenCalledTimes(1);
  });

  it("hides on-chain checkbox and confirms pause and unpause via server API when accountInfo.deployed is false", async () => {
    for (const isFrozen of [false, true]) {
      const dom = mountDom();
      const loadStellarXdr = vi.fn();
      const sponsorTx = vi.fn();
      const freezeWallet = vi.fn(async (cAddress: string, nextFrozen: boolean) => ({
        c_address: cAddress,
        is_frozen: nextFrozen,
        cancelled_approvals: nextFrozen ? 1 : 0,
      }));
      const refreshWalletState = vi.fn(async () => {});
      const closeFreezeModal = vi.fn();

      const adapter = createMockPlatformAdapter({
        services: {
          api: { sponsorTx, freezeWallet },
          loadStellarXdr,
        },
      });

      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider
              value={createWalletTestSlices({
                identity: makeIdentity(),
                relayerGAddress: MOCK_RELAYER_ADDRESS,
                accountInfo: makeAccountInfo({ is_frozen: isFrozen, deployed: false }),
                freezeModalOpen: true,
                refreshWalletState,
                closeFreezeModal,
              })}
            >
              <FullPauseApprovalView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });

      const checkbox = findElement(
        dom.container,
        (el) => el.getAttribute("id") === "sync-onchain-freeze",
      );
      expect(checkbox).toBeNull();

      const note = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "pause-undeployed-note",
      );
      expect(note).not.toBeNull();
      expect(note!.textContent).toContain("not deployed on-chain yet");

      const confirmBtn = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "pause-confirm-btn",
      );
      await act(async () => {
        dispatchClick(confirmBtn!);
        await Promise.resolve();
      });

      expect(loadStellarXdr).not.toHaveBeenCalled();
      expect(sponsorTx).not.toHaveBeenCalled();
      expect(freezeWallet).toHaveBeenCalledWith(
        MOCK_C_ADDRESS,
        !isFrozen,
        undefined,
        expect.any(Function),
      );
      expect(refreshWalletState).toHaveBeenCalledTimes(1);
      expect(closeFreezeModal).toHaveBeenCalledTimes(1);

      await dom.cleanup();
      env = null;
    }
  });

  it("catches isUndeployedAccountError defensively on stale deployed state and falls back to server-only pause/unpause", async () => {
    for (const isFrozen of [false, true]) {
      const dom = mountDom();
      const xdr = createMockStellarXdr({
        runRecordingSimulation: vi.fn(async () => {
          throw new Error("HostError: Error(Storage, MissingValue): smart account is not deployed");
        }),
      });
      const freezeWallet = vi.fn(async (cAddress: string, nextFrozen: boolean) => ({
        c_address: cAddress,
        is_frozen: nextFrozen,
        cancelled_approvals: 0,
      }));
      const refreshWalletState = vi.fn(async () => {});
      const closeFreezeModal = vi.fn();
      const announceNotice = vi.fn();

      const adapter = createMockPlatformAdapter({
        services: {
          api: { freezeWallet },
          loadStellarXdr: vi.fn(async () => xdr.mod),
        },
      });

      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider
              value={createWalletTestSlices({
                identity: makeIdentity(),
                relayerGAddress: MOCK_RELAYER_ADDRESS,
                accountInfo: makeAccountInfo({ is_frozen: isFrozen, deployed: true }),
                freezeModalOpen: true,
                refreshWalletState,
                closeFreezeModal,
                announceNotice,
              })}
            >
              <FullPauseApprovalView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });

      const confirmBtn = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "pause-confirm-btn",
      );
      await act(async () => {
        dispatchClick(confirmBtn!);
        await Promise.resolve();
      });

      expect(xdr.runRecordingSimulation).toHaveBeenCalledTimes(1);
      expect(freezeWallet).toHaveBeenCalledWith(
        MOCK_C_ADDRESS,
        !isFrozen,
        undefined,
        expect.any(Function),
      );
      expect(refreshWalletState).toHaveBeenCalledTimes(2);
      expect(closeFreezeModal).toHaveBeenCalledTimes(1);
      expect(announceNotice).toHaveBeenCalledWith(
        isFrozen ? "success" : "info",
        expect.stringContaining("not deployed on-chain yet"),
      );

      await dom.cleanup();
      env = null;
    }
  });
});
