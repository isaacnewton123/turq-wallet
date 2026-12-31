import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlatformAdapterProvider,
  SettingsView,
  createDefaultPlatformServices,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "../../index";
import { setupFakeDom } from "../../testing/dom-shim";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function makeAdapter(): PlatformAdapter {
  const services = createDefaultPlatformServices({
    api: {} as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {} as unknown as PlatformCryptoWorker,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
      getWebAppUrl: () => "https://app.turqwallet.xyz",
    },
    agentPrompt: {
      buildOneLineAgentPrompt: (origin) => origin,
    },
  });

  const Link = ({ href, children, ...rest }: PlatformLinkProps) =>
    React.createElement("a", { href, ...rest }, children);
  const Image = ({ src, alt, preload, ...rest }: PlatformImageProps) => {
    void preload;
    return React.createElement("img", { src, alt, ...rest });
  };

  return {
    surface: { surface: "sidepanel", isCompact: false },
    navigation: {
      pathname: "/settings",
      searchParams: new URLSearchParams("section=sites"),
      fullPath: "/settings?section=sites",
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
    extension: {
      connectedSites: {
        list: vi.fn(async () => []),
        disconnect: vi.fn(async () => []),
        disconnectAll: vi.fn(async () => {}),
      },
    },
    services,
  };
}

function makeWalletContext(): WalletTestSlices {
  return {
    surface: "sidepanel",
    isCompact: false,
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
    },
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
    factoryContractId: WALLET_C,
    relayerGAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    accountInfo: {
      c_address: WALLET_C,
      is_deployed: true,
      is_frozen: false,
      balances: [],
    },
    setAutoLockMinutes: vi.fn(),
    lock: vi.fn(),
    wipeVault: vi.fn(),
    openFreezeModal: vi.fn(),
    requestTxApproval: vi.fn(),
    refreshEndpoints: vi.fn(),
    refreshHealth: vi.fn(),
    startTour: vi.fn(),
    announceNotice: vi.fn(),
  } as unknown as WalletTestSlices;
}

describe("SettingsView connected-sites scroll guard and timer cleanup", () => {
  let cleanupDom: (() => void) | null = null;

  afterEach(() => {
    cleanupDom?.();
    cleanupDom = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function mountSettings(windowOverrides?: Record<string, unknown>) {
    vi.useFakeTimers();
    const dom = setupFakeDom({ windowOverrides });
    cleanupDom = dom.cleanup;

    const root: Root = createRoot(dom.container as unknown as Element);
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    await act(async () => {
      root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: wallet },
            React.createElement(SettingsView),
          ),
        ),
      );
    });

    const connectedSitesEl = dom.doc.getElementById("connected-sites");
    expect(connectedSitesEl).not.toBeNull();
    const scrollIntoViewSpy = vi.spyOn(connectedSitesEl!, "scrollIntoView");

    return { dom, root, scrollIntoViewSpy };
  }

  it("uses instant scroll behavior when prefers-reduced-motion: reduce matches", async () => {
    const { root, scrollIntoViewSpy } = await mountSettings({
      matchMedia: (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      behavior: "instant",
      block: "start",
    });

    await act(async () => {
      root.unmount();
    });
  });

  it("uses smooth scroll behavior when reduced motion is not active", async () => {
    const { root, scrollIntoViewSpy } = await mountSettings({
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });

    await act(async () => {
      root.unmount();
    });
  });

  it("falls back cleanly to smooth scrolling when window.matchMedia is unavailable", async () => {
    const { root, scrollIntoViewSpy } = await mountSettings({
      matchMedia: undefined,
    });

    await act(async () => {
      vi.advanceTimersByTime(60);
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });

    await act(async () => {
      root.unmount();
    });
  });

  it("clears the 60ms scroll timeout when SettingsView unmounts early", async () => {
    const { root, scrollIntoViewSpy } = await mountSettings();

    await act(async () => {
      root.unmount();
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
    });

    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
  });
});
