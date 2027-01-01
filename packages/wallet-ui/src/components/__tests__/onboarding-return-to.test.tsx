import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FullReviewGateScaffold,
  OnboardingStudio,
  PlatformAdapterProvider,
  ReviewInlineGateCard,
} from "../../index";
import { FakeEvent, findElement, findElements } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeIdentity } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";

const VALID_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

describe("ReviewInlineGateCard and OnboardingStudio returnTo flow", () => {
  let dom: FakeDomMountEnv<Root> | null = null;

  afterEach(async () => {
    if (dom) {
      await dom.cleanup();
      dom = null;
    }
    vi.restoreAllMocks();
  });

  it.each([
    "/connect?request=eyJtZXRob2QiOiJ0dXJxOmNvbm5lY3QifQ",
    "/sign?request=eyJtZXRob2QiOiJ0dXJxOnNpZ25fbWVzc2FnZSJ9",
    "/pair/pair_123?code=ABCD-1234",
    "/approve/apr_456",
  ])("links Web Wallet no_vault setup button to /?returnTo=... for %s", (fullPath) => {
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: fullPath.split("?")[0]!,
        fullPath,
      },
    });
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <FullReviewGateScaffold
            status="no_vault"
            headerLabel="App Connection"
            noVaultSubtitle="Create a wallet before continuing."
            lockedSubtitle="Unlock your wallet."
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const expectedHref = `/?returnTo=${encodeURIComponent(fullPath)}`;
    expect(html).toContain(`href="${expectedHref}"`);
    expect(html).toContain("Go to Turq Setup");
  });

  it("falls back to href='/' on ReviewInlineGateCard for non-review or invalid fullPath", () => {
    for (const fullPath of ["/", "/settings", "//evil.example/connect", "https://evil.example"]) {
      const adapter = createMockPlatformAdapter({
        navigation: {
          pathname: "/",
          fullPath,
        },
      });
      const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

      const html = renderToStaticMarkup(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ReviewInlineGateCard status="no_vault" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );

      expect(html).toContain('href="/"');
      expect(html).not.toContain("returnTo=");
    }
  });

  it("preserves extension.openFullTab('/') for browser extensions even on review routes", async () => {
    const openFullTab = vi.fn(async () => {});
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/connect",
        fullPath: "/connect?request=abc",
      },
      extension: {
        openFullTab,
      },
    });
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    dom = createFakeDomMount({ createRoot, act });
    await act(async () => {
      dom!.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ReviewInlineGateCard status="no_vault" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const setupBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Open Turq Wallet Setup"),
    );
    expect(setupBtn).not.toBeNull();

    await act(async () => {
      setupBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    });

    expect(openFullTab).toHaveBeenCalledTimes(1);
    expect(openFullTab).toHaveBeenCalledWith("/");
  });

  it("OnboardingStudio ready step with valid returnTo shows 'Continue to request', hides welcome tour, and replaces to returnTo", async () => {
    const returnTo = "/connect?request=eyJtZXRob2QiOiJ0dXJxOmNvbm5lY3QifQ";
    const replace = vi.fn();
    const finishOnboarding = vi.fn();
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/",
        searchParams: new URLSearchParams({ returnTo }),
        fullPath: `/?returnTo=${encodeURIComponent(returnTo)}`,
        replace,
      },
    });
    const wallet = createWalletTestSlices({
      status: "unlocked",
      identity: makeIdentity(),
      onboardingCompletePending: true,
      finishOnboarding,
    });

    dom = createFakeDomMount({ createRoot, act });
    await act(async () => {
      dom!.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <OnboardingStudio />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const primaryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "open-wallet-btn",
    );
    expect(primaryBtn).not.toBeNull();
    expect(primaryBtn!.textContent).toBe("Continue to request");

    const skipTourBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Skip welcome tour"),
    );
    expect(skipTourBtn).toBeNull();

    await act(async () => {
      primaryBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    });

    expect(finishOnboarding).toHaveBeenCalledTimes(1);
    expect(finishOnboarding).toHaveBeenCalledWith({ startTour: false });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(returnTo);
  });

  it("OnboardingStudio import flow with valid returnTo navigates back via navigation.replace", async () => {
    const returnTo = "/pair/pair_123?code=ABCD-1234";
    const replace = vi.fn();
    const finishOnboarding = vi.fn();
    const createOrRestoreAndDeploy = vi.fn(async () => ({
      c_address: makeIdentity().c_address,
      deployed: true,
      already_deployed: true,
      tx_hash: null,
      factory_contract_id: makeIdentity().factory_contract_id!,
    }));

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/",
        searchParams: new URLSearchParams({ returnTo }),
        fullPath: `/?returnTo=${encodeURIComponent(returnTo)}`,
        replace,
      },
      services: {
        cryptoWorker: {
          generateMnemonic: async () => VALID_MNEMONIC,
          validateMnemonic: async () => true,
        },
      },
    });

    let currentWallet = createWalletTestSlices({
      status: "no_vault",
      identity: null,
      onboardingCompletePending: false,
      createOrRestoreAndDeploy,
      finishOnboarding,
    });

    dom = createFakeDomMount({ createRoot, act });
    const renderStudio = async () => {
      await act(async () => {
        dom!.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={currentWallet}>
              <OnboardingStudio />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
    };

    await renderStudio();

    // Switch to import flow ("I already have a recovery phrase")
    const importBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("already have"),
    );
    expect(importBtn).not.toBeNull();
    await act(async () => {
      importBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    });

    // Simulate deploy completing -> onboardingCompletePending = true with identity
    currentWallet = createWalletTestSlices({
      status: "unlocked",
      identity: makeIdentity(),
      onboardingCompletePending: true,
      createOrRestoreAndDeploy,
      finishOnboarding,
    });
    await renderStudio();

    const primaryBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "open-wallet-btn",
    );
    expect(primaryBtn).not.toBeNull();
    expect(primaryBtn!.textContent).toBe("Continue to request");

    await act(async () => {
      primaryBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    });

    expect(finishOnboarding).toHaveBeenCalledWith({ startTour: false });
    expect(replace).toHaveBeenCalledWith(returnTo);
  });

  it.each([
    "https://evil.example/connect",
    "//evil.example/connect",
    "javascript:alert(1)",
    "/settings",
    "/connect\\evil",
  ])(
    "OnboardingStudio ignores invalid returnTo (%s) and falls back to portfolio + tour",
    async (badReturnTo) => {
      const replace = vi.fn();
      const finishOnboarding = vi.fn();
      const adapter = createMockPlatformAdapter({
        navigation: {
          pathname: "/",
          searchParams: new URLSearchParams({ returnTo: badReturnTo }),
          fullPath: `/?returnTo=${encodeURIComponent(badReturnTo)}`,
          replace,
        },
      });
      const wallet = createWalletTestSlices({
        status: "unlocked",
        identity: makeIdentity(),
        onboardingCompletePending: true,
        finishOnboarding,
      });

      dom = createFakeDomMount({ createRoot, act });
      await act(async () => {
        dom!.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <OnboardingStudio />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });

      const primaryBtn = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "open-wallet-btn",
      );
      expect(primaryBtn).not.toBeNull();
      expect(primaryBtn!.textContent).toBe("Open wallet");

      const skipButtons = findElements(
        dom.container,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Skip welcome tour"),
      );
      expect(skipButtons).toHaveLength(1);

      await act(async () => {
        primaryBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      });

      expect(finishOnboarding).toHaveBeenCalledWith({ startTour: true });
      expect(replace).not.toHaveBeenCalled();
    },
  );
});
