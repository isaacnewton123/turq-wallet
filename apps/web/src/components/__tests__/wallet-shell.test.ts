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

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => mockWalletState,
}));

vi.mock("@/components/account-menu", () => ({
  AccountMenu: () => React.createElement("div", { "data-testid": "mock-account-menu" }),
}));

vi.mock("@/components/address-pill", () => ({
  AddressPill: ({ address }: { address: string }) =>
    React.createElement("span", { "data-testid": "mock-address-pill" }, address),
}));

vi.mock("@/components/brand-logo", () => ({
  BrandLogo: () => React.createElement("span", { "data-testid": "mock-brand-logo" }),
}));

vi.mock("@/components/theme-toggle", () => ({
  ThemeToggle: () => React.createElement("button", { "data-testid": "mock-theme-toggle" }),
}));

vi.mock("@/components/unlock-screen", () => ({
  UnlockScreen: () => React.createElement("div", { "data-testid": "mock-unlock-screen" }),
}));

import { WalletShell } from "@/components/wallet-shell";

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
    ["locked", { status: "locked" }, "mock-unlock-screen"],
  ])(
    "does not mount children on protected routes during %s state",
    (_label, overrides, expectedMarker) => {
      mockPathname = "/explore";
      mockWalletState = baseWalletState(overrides);
      const childSpy = vi.fn(() =>
        React.createElement("div", { "data-testid": "protected-child" }, "SECRET_CHILD"),
      );

      const html = renderToStaticMarkup(
        React.createElement(WalletShell, null, React.createElement(childSpy)),
      );

      expect(childSpy).not.toHaveBeenCalled();
      expect(html).not.toContain("SECRET_CHILD");
      expect(html).toContain(expectedMarker);
    },
  );

  it.each([
    "/connect",
    "/sign",
    "/approve/apr_123",
    "/pair/pair_456",
    "/agent-setup",
  ])("mounts children immediately on public/review route %s even when locked", (route) => {
    mockPathname = route;
    mockWalletState = baseWalletState({ status: "locked" });
    const childSpy = vi.fn(() =>
      React.createElement("div", { "data-testid": "public-child" }, "PUBLIC_CONTENT"),
    );

    const html = renderToStaticMarkup(
      React.createElement(WalletShell, null, React.createElement(childSpy)),
    );

    expect(childSpy).toHaveBeenCalledTimes(1);
    expect(html).toContain("PUBLIC_CONTENT");
    expect(html).not.toContain("mock-unlock-screen");
  });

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

    const closedHtml = renderToStaticMarkup(
      React.createElement(WalletShell, null, React.createElement(childSpy)),
    );

    expect(childSpy).toHaveBeenCalledTimes(1);
    expect(closedHtml).toContain("EXPLORE_CONTENT");
    expect(closedHtml).not.toContain("mock-receive-modal");
    expect(closedHtml).not.toContain("mock-wallet-tour");

    mockWalletState = baseWalletState({
      status: "unlocked",
      receiveModalOpen: true,
      tourOpen: true,
    });

    const openHtml = renderToStaticMarkup(
      React.createElement(WalletShell, null, React.createElement(childSpy)),
    );

    expect(openHtml).toContain("mock-receive-modal");
    expect(openHtml).toContain("mock-wallet-tour");
  });

  it("preserves showingFullAction hiding behavior for unlocked and full-screen review routes", () => {
    mockPathname = "/";
    mockWalletState = baseWalletState({
      status: "unlocked",
      modalTarget: { mode: "user" },
    });

    const txHtml = renderToStaticMarkup(
      React.createElement(WalletShell, null, React.createElement("div", null, "WORKSPACE")),
    );
    expect(txHtml).toContain("mock-full-tx-approval");
    expect(txHtml).toContain('hidden=""');

    mockPathname = "/connect";
    mockWalletState = baseWalletState({
      status: "locked",
      freezeModalOpen: true,
    });

    const reviewHtml = renderToStaticMarkup(
      React.createElement(WalletShell, null, React.createElement("div", null, "CONNECT_VIEW")),
    );
    expect(reviewHtml).toContain("mock-full-pause-approval");
    expect(reviewHtml).toContain('hidden=""');
  });
});
