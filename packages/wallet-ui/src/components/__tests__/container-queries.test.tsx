import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AccountMenu,
  FullReviewScaffold,
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  ReceiveModal,
  TokenDetailSheet,
  UnlockScreen,
  WalletShell,
  type PlatformAdapter,
  type WalletSurface,
} from "../../index";
import {
  createMockPlatformAdapter,
  makeAccountInfo,
  makeIdentity,
} from "../../testing/platform-adapter";
import {
  WalletTestProvider,
  createWalletTestSlices,
  type WalletTestSlices,
} from "../../testing/wallet-test-provider";

const TEST_C_ADDRESS = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

function makeAdapter(surface: WalletSurface, isCompact: boolean): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      push: vi.fn(),
      replace: vi.fn(),
    },
    surface: { surface, isCompact },
    services: {
      agentPrompt: {
        buildOneLineAgentPrompt: () => "Connect to Turq Wallet",
      },
      runtime: {
        getWebAppUrl: () => "http://127.0.0.1:3000",
      },
    },
  });
}

function renderInSurface(
  node: ReactNode,
  surface: WalletSurface = "web",
  isCompact = false,
  walletOverrides: WalletTestSlices = {},
): string {
  const adapter = makeAdapter(surface, isCompact);
  const wallet = createWalletTestSlices({
    surface,
    isCompact,
    identity: makeIdentity(TEST_C_ADDRESS),
    accountInfo: makeAccountInfo({
      c_address: TEST_C_ADDRESS,
      balances: [
        {
          asset: "XLM",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "1000000000",
          display: "100",
        },
      ],
    }),
    ...walletOverrides,
  });
  return renderToStaticMarkup(
    createElement(
      PlatformAdapterProvider,
      { adapter },
      createElement(WalletTestProvider, { value: wallet }, node),
    ),
  );
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === ".next" ||
      entry === ".output" ||
      entry === ".wxt" ||
      entry === "dist" ||
      entry === "coverage" ||
      entry === "__tests__"
    ) {
      continue;
    }
    const full = resolve(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe("Named @container/wallet queries and 100dvw overlays", () => {
  it("declares @container/wallet on ShellMain, OnboardingStudio, UnlockScreen, and FullReviewScaffold", () => {
    const shellHtml = renderInSurface(
      createElement(WalletShell, null, createElement("div")),
      "web",
    );
    expect(shellHtml).toContain("@container/wallet");

    const onboardingHtml = renderInSurface(createElement(OnboardingStudio), "web", false, {
      status: "no_vault",
      identity: null,
    });
    expect(onboardingHtml).toContain("@container/wallet");

    const unlockHtml = renderInSurface(createElement(UnlockScreen), "web", false, {
      status: "locked",
    });
    expect(unlockHtml).toContain("@container/wallet");

    const approvalHtml = renderInSurface(
      <FullReviewScaffold headerLabel="Review" title="Approve transfer">
        <div>Body</div>
      </FullReviewScaffold>,
      "web",
    );
    expect(approvalHtml).toContain("@container/wallet");
  });

  it("preserves behavioral surface differences in WalletShell (popup height and nav placement)", () => {
    const popupHtml = renderInSurface(
      createElement(WalletShell, null, createElement("div")),
      "popup",
      true,
    );
    expect(popupHtml).toContain("h-[600px] overflow-hidden");
    expect(popupHtml).toContain('aria-label="Wallet navigation"');

    const webHtml = renderInSurface(
      createElement(WalletShell, null, createElement("div")),
      "web",
      false,
    );
    expect(webHtml).toContain("min-h-dvh");
    expect(webHtml).toContain('aria-label="Mobile wallet navigation"');
  });

  it("renders PortfolioView with container query classes independent of isCompact", () => {
    const webHtml = renderInSurface(createElement(PortfolioView), "web", false);
    const popupHtml = renderInSurface(createElement(PortfolioView), "popup", true);

    expect(webHtml).toContain("@sm/wallet:");
    expect(webHtml).toContain("@md/wallet:grid-cols-4");
    expect(popupHtml).toBe(webHtml);
  });

  it("preserves AccountMenu compact address truncation and uses 100dvw for overlay sizing", () => {
    const webHtml = renderInSurface(createElement(AccountMenu), "web", false);
    const popupHtml = renderInSurface(createElement(AccountMenu), "popup", true);

    expect(webHtml).toContain("100dvw");
    expect(webHtml).not.toContain("100vw");
    expect(popupHtml).not.toContain("100vw");
    expect(webHtml).toContain("min-h-10");
    expect(popupHtml).toContain("min-h-8");
    expect(webHtml).not.toMatch(/(?:^|[\s"'])h-10(?:$|[\s"'])/);
    expect(popupHtml).not.toMatch(/(?:^|[\s"'])h-8(?:$|[\s"'])/);
  });

  it("uses 100dvw in ReceiveModal and TokenDetailSheet overlays", () => {
    const receiveHtml = renderInSurface(createElement(ReceiveModal), "web", false, {
      receiveModalOpen: true,
      closeReceiveModal: vi.fn(),
    });
    expect(receiveHtml).toContain("100dvw");
    expect(receiveHtml).not.toContain("100vw");

    const tokenHtml = renderInSurface(
      <TokenDetailSheet
        token={{
          asset: "XLM",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "1000000000",
          display: "100",
        }}
        onClose={vi.fn()}
      />,
      "web",
    );
    expect(tokenHtml).toContain("100dvw");
    expect(tokenHtml).not.toContain("100vw");
  });

  it("keeps packages/ and apps/ free of 100vw and Firefox-151-only @container style() queries", () => {
    const files = [
      ...collectSourceFiles(resolve(REPO_ROOT, "packages")),
      ...collectSourceFiles(resolve(REPO_ROOT, "apps")),
    ];

    const vwViolations: string[] = [];
    const styleQueryViolations: string[] = [];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (content.includes("100vw")) {
        vwViolations.push(file);
      }
      if (/@container\s+style\s*\(/.test(content)) {
        styleQueryViolations.push(file);
      }
    }

    expect(vwViolations).toEqual([]);
    expect(styleQueryViolations).toEqual([]);
  });
});
