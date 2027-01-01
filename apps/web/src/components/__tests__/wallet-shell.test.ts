import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let mockPathname = "/";
let mockWalletState: Record<string, unknown> = {};

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<unknown>) => {
    const src = loader.toString();
    let testId = "dynamic-component";
    if (src.includes("FullPauseApprovalView")) testId = "mock-full-pause-approval";
    else if (src.includes("FullTxApprovalView")) testId = "mock-full-tx-approval";
    else if (src.includes("OnboardingStudio")) testId = "mock-onboarding-studio";
    else if (src.includes("ReceiveModal")) testId = "mock-receive-modal";
    else if (src.includes("WalletTour")) testId = "mock-wallet-tour";
    return function MockDynamicComponent() {
      return React.createElement("div", { "data-testid": testId });
    };
  },
}));

import { PlatformAdapterProvider } from "@turq/wallet-ui";
import { createMockPlatformAdapter } from "@turq/wallet-ui/testing/platform-adapter";
import {
  WalletTestProvider,
  type WalletTestSlices,
} from "@turq/wallet-ui/testing/wallet-test-provider";
import { WalletShell } from "@/components/wallet-shell";

function renderShell(children: React.ReactNode): string {
  const adapter = createMockPlatformAdapter({
    navigation: {
      pathname: mockPathname,
      fullPath: mockPathname,
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      stroops: {
        formatAddressPillLabel: (a: string) => a,
        formatAddressPillActionText: () => "Copy",
        ACCOUNT_MENU_SR_LABEL: "Account menu",
        truncateStrKey: (a: string) => a,
        stellarExpertContractUrl: (a: string) => a,
      },
    },
  });

  return renderToStaticMarkup(
    React.createElement(
      PlatformAdapterProvider,
      { adapter },
      React.createElement(
        WalletTestProvider,
        { value: mockWalletState as WalletTestSlices },
        React.createElement(WalletShell, null, children),
      ),
    ),
  );
}

function baseWalletState(overrides: Record<string, unknown> = {}) {
  return {
    status: "unlocked",
    identity: {
      c_address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      public_key_hex: "00",
      factory_contract_id: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    },
    accountInfo: { is_frozen: false },
    pendingCount: 0,
    modalTarget: null,
    freezeModalOpen: false,
    receiveModalOpen: false,
    onboardingCompletePending: false,
    tourOpen: false,
    openFreezeModal: vi.fn(),
    ...overrides,
  };
}

describe("WalletShell route gating and lazy modal rendering", () => {
  beforeEach(() => {
    mockPathname = "/explore";
    mockWalletState = baseWalletState();
  });

  it.each([
    ["loading", { status: "loading" }, "Loading your wallet"],
    ["no_vault", { status: "no_vault" }, "mock-onboarding-studio"],
    [
      "onboardingCompletePending",
      { status: "unlocked", onboardingCompletePending: true },
      "mock-onboarding-studio",
    ],
    ["locked", { status: "locked" }, "Unlock wallet"],
  ])(
    "does not mount children on protected routes during %s state",
    (_label, overrides, expectedMarker) => {
      mockPathname = "/explore";
      mockWalletState = baseWalletState(overrides);
      const childSpy = vi.fn(() =>
        React.createElement("div", { "data-testid": "protected-child" }, "SECRET_CHILD"),
      );

      const html = renderShell(React.createElement(childSpy));

      expect(childSpy).not.toHaveBeenCalled();
      expect(html).not.toContain("SECRET_CHILD");
      expect(html).toContain(expectedMarker);
    },
  );

  it.each(["/connect", "/sign", "/approve/apr_123", "/pair/pair_456", "/agent-setup"])(
    "mounts children immediately on public/review route %s even when locked",
    (route) => {
      mockPathname = route;
      mockWalletState = baseWalletState({ status: "locked" });
      const childSpy = vi.fn(() =>
        React.createElement("div", { "data-testid": "public-child" }, "PUBLIC_CONTENT"),
      );

      const html = renderShell(React.createElement(childSpy));

      expect(childSpy).toHaveBeenCalledTimes(1);
      expect(html).toContain("PUBLIC_CONTENT");
      expect(html).not.toContain("Unlock wallet");
    },
  );

  it("mounts children when unlocked and gates ReceiveModal and WalletTour on open flags", () => {
    mockPathname = "/explore";
    mockWalletState = baseWalletState({
      status: "unlocked",
      receiveModalOpen: false,
      tourOpen: false,
    });
    const childSpy = vi.fn(() =>
      React.createElement("div", { "data-testid": "unlocked-child" }, "EXPLORE_CONTENT"),
    );

    const closedHtml = renderShell(React.createElement(childSpy));

    expect(childSpy).toHaveBeenCalledTimes(1);
    expect(closedHtml).toContain("EXPLORE_CONTENT");
    expect(closedHtml).not.toContain("mock-receive-modal");
    expect(closedHtml).not.toContain("mock-wallet-tour");

    mockWalletState = baseWalletState({
      status: "unlocked",
      receiveModalOpen: true,
      tourOpen: true,
    });

    const openHtml = renderShell(React.createElement(childSpy));

    expect(openHtml).toContain("mock-receive-modal");
    expect(openHtml).toContain("mock-wallet-tour");
  });

  it("preserves showingFullAction hiding behavior for unlocked and full-screen review routes", () => {
    mockPathname = "/";
    mockWalletState = baseWalletState({
      status: "unlocked",
      modalTarget: { mode: "user" },
    });

    const txHtml = renderShell(React.createElement("div", null, "WORKSPACE"));
    expect(txHtml).toContain("mock-full-tx-approval");
    expect(txHtml).toContain('hidden=""');

    mockPathname = "/connect";
    mockWalletState = baseWalletState({
      status: "locked",
      freezeModalOpen: true,
    });

    const reviewHtml = renderShell(React.createElement("div", null, "CONNECT_VIEW"));
    expect(reviewHtml).toContain("mock-full-pause-approval");
    expect(reviewHtml).toContain('hidden=""');
  });

  it("renders four everyday navigation tabs at md breakpoint, grid-cols-4 bottom nav, and avoids duplicate header Receive button", () => {
    mockPathname = "/explore";
    mockWalletState = baseWalletState({ status: "unlocked" });

    const html = renderShell(React.createElement("div", null, "APPS_CONTENT"));

    expect(html).toContain("Wallet");
    expect(html).toContain("Send");
    expect(html).toContain("Apps");
    expect(html).toContain("Assistants");
    expect(html).toContain('data-tour="nav-explore"');
    expect(html).toContain('data-tour="nav-agents"');
    expect(html).not.toContain('data-testid="shell-receive-btn"');
    expect(html).toContain("Receive QR code");
    expect(html).toContain("grid-cols-4");
    expect(html).not.toContain("grid-cols-5");
    expect(html).toContain("md:flex");
    expect(html).toContain("md:hidden");
    expect(html).toContain("md:pb-14");
    expect(html).toContain('data-testid="menu-upgrade-link"');
    expect(html).toContain("Safety Check &amp; Upgrade");
    expect(html).toContain('data-testid="account-menu-testnet-badge"');
  });

  it("renders Assistant Setup in a responsive single-row header on /agent-setup", () => {
    mockPathname = "/agent-setup";
    mockWalletState = baseWalletState({ status: "unlocked" });

    const html = renderShell(React.createElement("div", null, "SETUP_CONTENT"));

    expect(html).toContain("Assistant Setup");
    expect(html).not.toContain("Agent Setup");
    expect(html).toContain("whitespace-nowrap");
    expect(html).toContain("hidden sm:inline-flex");
    expect(html).toContain('popover="auto"');
    expect(html).toContain('aria-label="Show full Wallet address"');
  });
});
