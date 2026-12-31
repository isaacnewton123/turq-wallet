import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AddressPill,
  AuditView,
  CopyButton,
  PlatformAdapterProvider,
  createDefaultPlatformServices,
  type ClassicAuditReport,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "../../index";
import { findElement, findElements, setupFakeDom, type FakeDomEnv } from "../../testing/dom-shim";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const CLASSIC_G = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

function makeAdapter(overrides?: {
  searchParams?: URLSearchParams;
  auditReport?: ClassicAuditReport;
}): PlatformAdapter {
  const services = createDefaultPlatformServices({
    api: {
      auditClassicAccount: vi.fn(async () => overrides?.auditReport),
    } as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {} as PlatformCryptoWorker,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
      getWebAppUrl: () => "https://app.turqwallet.xyz",
    },
    agentPrompt: {
      buildOneLineAgentPrompt: (origin) => origin,
    },
  });

  if (overrides?.auditReport) {
    services.loadStellarXdr = vi.fn(async () => ({
      buildClassicMigrationXdrAndCli: vi.fn(() => ({
        unsignedXdrB64: "AAAA_UNSIGNED_MIGRATION_XDR",
        cliCommand: "stellar tx sign --network testnet AAAA_UNSIGNED_MIGRATION_XDR",
      })),
    })) as unknown as PlatformAdapter["services"]["loadStellarXdr"];
  }

  const Link = ({ href, children, ...rest }: PlatformLinkProps) =>
    React.createElement("a", { href, ...rest }, children);
  const Image = ({ src, alt, preload, ...rest }: PlatformImageProps) => {
    void preload;
    return React.createElement("img", { src, alt, ...rest });
  };

  return {
    surface: { surface: "web", isCompact: false },
    navigation: {
      pathname: "/audit",
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      fullPath: "/audit",
      params: {},
      push: vi.fn(),
      replace: vi.fn(),
      Link,
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    assets: {
      Image,
      resolveAssetUrl: (path: string) => path,
    },
    services,
  };
}

function makeWallet(announceNotice = vi.fn()): WalletTestSlices {
  return {
    surface: "web",
    isCompact: false,
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    autoLockMinutes: 15,
    wasmVersion: "1.0.0",
    health: null,
    endpoints: null,
    factoryContractId: WALLET_C,
    pulseContractId: WALLET_C,
    relayerGAddress: CLASSIC_G,
    onboardingCompletePending: false,
    accountInfo: {
      c_address: WALLET_C,
      network: "testnet",
      deployed: true,
      is_frozen: false,
      ml_dsa_public_key_hex: "aa".repeat(32),
      max_per_tx_stroops: null,
      balances: [],
    },
    approvals: [],
    pendingCount: 0,
    activity: [],
    modalTarget: null,
    freezeModalOpen: false,
    receiveModalOpen: false,
    tourOpen: false,
    announceNotice,
    refreshHealth: vi.fn(async () => null),
    refreshWalletState: vi.fn(async () => {}),
    refreshEndpoints: vi.fn(async () => null),
    unlock: vi.fn(async () => {}),
    lock: vi.fn(),
    wipeVault: vi.fn(async () => {}),
    setAutoLockMinutes: vi.fn(async () => {}),
    createOrRestoreAndDeploy: vi.fn(async () => ({
      c_address: WALLET_C,
      deployed: true,
      already_deployed: false,
      tx_hash: null,
      factory_contract_id: WALLET_C,
    })),
    finishOnboarding: vi.fn(),
    startTour: vi.fn(),
    closeTour: vi.fn(),
    openReceiveModal: vi.fn(),
    closeReceiveModal: vi.fn(),
    fundFromFaucet: vi.fn(async () => {}),
    deployCurrentAccount: vi.fn(async () => ({
      c_address: WALLET_C,
      deployed: true,
      already_deployed: false,
      tx_hash: null,
      factory_contract_id: WALLET_C,
    })),
    requestTxApproval: vi.fn(async () => null),
    closeApprovalModal: vi.fn(),
    completeUserApproval: vi.fn(async () => {}),
    openFreezeModal: vi.fn(),
    closeFreezeModal: vi.fn(),
  };
}

describe("CopyButton, AddressPill, and AuditView clipboard behavior", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    dom = setupFakeDom();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("CopyButton renders no aria-live inside <button> and updates external status region on success and error", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard blocked"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const onCopySuccess = vi.fn();
    const onCopyError = vi.fn();

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(CopyButton, {
          text: WALLET_C,
          "data-testid": "test-copy-btn",
          label: "Copy address",
          copiedLabel: "Copied",
          errorLabel: "Copy failed",
          onCopySuccess,
          onCopyError,
          liveStatus: {
            copiedMessage: "Address copied.",
            errorMessage: "Could not copy address.",
            testId: "test-copy-status",
          },
        }),
      );
    });

    const button = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "test-copy-btn",
    );
    const statusRegion = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "test-copy-status",
    );

    expect(button).not.toBeNull();
    expect(statusRegion).not.toBeNull();
    expect(findElements(button!, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(0);
    expect(statusRegion!.getAttribute("role")).toBe("status");
    expect(statusRegion!.getAttribute("aria-live")).toBe("polite");
    expect(statusRegion!.getAttribute("aria-atomic")).toBe("true");
    expect(statusRegion!.textContent).toBe("");

    // First click succeeds
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("copied");
    expect(button!.textContent).toContain("Copied");
    expect(statusRegion!.textContent).toBe("Address copied.");
    expect(onCopySuccess).toHaveBeenCalledTimes(1);
    expect(onCopyError).not.toHaveBeenCalled();

    // Second click fails
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("error");
    expect(button!.textContent).toContain("Copy failed");
    expect(statusRegion!.textContent.trim()).toBe("Could not copy address.");
    expect(onCopyError).toHaveBeenCalledTimes(1);
  });

  it("AddressPill renders no aria-live descendants inside <button> and announces once via announceNotice", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: makeAdapter() },
          React.createElement(
            WalletTestProvider,
            { value: makeWallet(announceNotice) },
            React.createElement(AddressPill, {
              address: WALLET_C,
              labelPrefix: "Wallet address",
            }),
          ),
        ),
      );
    });

    const button = findElement(dom.container, (el) => el.tagName === "BUTTON");
    expect(button).not.toBeNull();
    expect(findElements(button!, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(0);
    expect(findElements(dom.container, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(
      0,
    );

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("copied");
    expect(announceNotice).toHaveBeenCalledTimes(1);
    expect(announceNotice).toHaveBeenCalledWith("success", "Wallet address copied.", {
      durationMs: 2400,
    });

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("error");
    expect(announceNotice).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenLastCalledWith(
      "error",
      "Could not copy wallet address. Select and copy it manually.",
    );
  });

  it("AuditView migration button opens Stellar Lab on click and emits success/error notice only after writeText settles", async () => {
    let resolveWrite: (() => void) | null = null;
    let rejectWrite: ((err: Error) => void) | null = null;
    const writeText = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveWrite = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectWrite = reject;
          }),
      );
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const windowOpen = vi.fn();
    (globalThis.window as unknown as { open: typeof windowOpen }).open = windowOpen;

    const auditReport: ClassicAuditReport = {
      g_address: CLASSIC_G,
      network: "testnet",
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      quantum_vulnerable: true,
      master_key_weight: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      ed25519_signers_count: 1,
      outbound_tx_count_sampled: 3,
      xlm_balance_stroops: "100000000",
      xlm_reserve_stroops: "10000000",
      xlm_migratable_stroops: "90000000",
      assets: [],
      recommended_action: "Migrate to a post-quantum Turq smart account.",
    };

    const announceNotice = vi.fn();
    const adapter = makeAdapter({
      searchParams: new URLSearchParams(`g=${CLASSIC_G}`),
      auditReport,
    });

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: makeWallet(announceNotice) },
            React.createElement(AuditView),
          ),
        ),
      );
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const migrateButton = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy XDR & open Stellar Lab"),
    );
    expect(migrateButton).not.toBeNull();

    // Click #1: Stellar Lab opens immediately, but no success notice until writeText resolves
    await act(async () => {
      migrateButton!.click();
    });

    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("AAAA_UNSIGNED_MIGRATION_XDR");
    expect(announceNotice).not.toHaveBeenCalled();

    await act(async () => {
      resolveWrite?.();
      await Promise.resolve();
    });

    expect(announceNotice).toHaveBeenCalledTimes(1);
    expect(announceNotice).toHaveBeenCalledWith(
      "success",
      "Unsigned XDR copied. Paste it in Stellar Lab to sign.",
    );

    // Click #2: writeText rejects -> emits error notice pointing to Advanced export
    await act(async () => {
      migrateButton!.click();
    });
    expect(windowOpen).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectWrite?.(new Error("Clipboard denied"));
      await Promise.resolve();
    });

    expect(announceNotice).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenLastCalledWith(
      "error",
      "Could not copy unsigned XDR. Open Advanced export below to copy it manually.",
    );
  });
});
