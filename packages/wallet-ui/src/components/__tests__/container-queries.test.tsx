import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AccessibleDialog,
  AccountMenu,
  FullReviewScaffold,
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  ReceiveModal,
  ReviewCard,
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
  TokenDetailSheet,
  UnlockScreen,
  WalletShell,
  type PlatformAdapter,
  type WalletSurface,
} from "../../index";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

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

function makeWalletContext(
  surface: WalletSurface,
  isCompact: boolean,
  overrides: WalletTestSlices = {},
): WalletTestSlices {
  return {
    surface,
    isCompact,
    status: "unlocked",
    identity: {
      c_address: TEST_C_ADDRESS,
      public_key_hex: "00".repeat(1952),
      public_key_sha256_hex: "ab".repeat(32),
      deploy_salt_hex: "cd".repeat(32),
    },
    onboardingCompletePending: false,
    accountInfo: {
      c_address: TEST_C_ADDRESS,
      deployed: true,
      is_frozen: false,
      max_per_tx_stroops: null,
      ml_dsa_public_key_hex: "00".repeat(1952),
      network: "testnet",
      balances: [
        {
          asset: "XLM",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "1000000000",
          display: "100",
        },
      ],
    },
    approvals: [],
    activity: [],
    openReceiveModal: vi.fn(),
    openFreezeModal: vi.fn(),
    refreshWalletState: vi.fn().mockResolvedValue(undefined),
    startTour: vi.fn(),
    lock: vi.fn().mockResolvedValue(undefined),
    announceNotice: vi.fn(),
    ...overrides,
  };
}

function renderInSurface(
  node: ReactNode,
  surface: WalletSurface = "web",
  isCompact = false,
  walletOverrides: WalletTestSlices = {},
): string {
  const adapter = makeAdapter(surface, isCompact);
  const wallet = makeWalletContext(surface, isCompact, walletOverrides);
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
      <FullReviewScaffold
        headerLabel="Review"
        title="Approve transfer"
        footer={
          <ReviewTwoButtonFooter
            cancelLabel="Cancel"
            onCancel={vi.fn()}
            confirmLabel="Approve"
            onConfirm={vi.fn()}
          />
        }
      >
        <div>Body</div>
      </FullReviewScaffold>,
      "web",
    );
    expect(approvalHtml).toContain("@container/wallet");
    const mainMatch = approvalHtml.match(/<main\b[^>]*>/);
    expect(mainMatch?.[0]).toContain("@container/wallet");
    const footerMatch = approvalHtml.match(/<footer\b[\s\S]*?<\/footer>/);
    expect(footerMatch?.[0]).toContain("@container/wallet");
  });

  it("uses @sm/wallet: and lg-to-xl-wallet across review primitives with zero viewport sm: utilities", () => {
    const reviewHtml = renderInSurface(
      <ReviewCard
        title="Approve transaction"
        subtitle="Review details before signing."
        accountAddress={TEST_C_ADDRESS}
        onClose={vi.fn()}
        footer={
          <ReviewTwoButtonFooter
            cancelLabel="Cancel"
            onCancel={vi.fn()}
            confirmLabel="Approve"
            onConfirm={vi.fn()}
          />
        }
      >
        <ReviewSummaryWell>
          <ReviewRow label="Action" value="transfer" mono />
        </ReviewSummaryWell>
        <ReviewWarningBox title="Heads up">Check recipient address.</ReviewWarningBox>
        <ReviewErrorBox title="Simulation failed">Insufficient balance.</ReviewErrorBox>
      </ReviewCard>,
      "web",
    );

    expect(reviewHtml).toContain("@sm/wallet:p-7");
    expect(reviewHtml).toContain("@sm/wallet:px-4");
    expect(reviewHtml).toContain("@sm/wallet:py-3");
    expect(reviewHtml).toContain("@sm/wallet:p-3.5");
    expect(reviewHtml).toContain("@sm/wallet:gap-3");
    expect(reviewHtml).toContain("@sm/wallet:min-h-11");
    expect(reviewHtml).not.toMatch(/(?:^|[\s"'])sm:/);

    const reviewCardSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/review-card.tsx"),
      "utf8",
    );
    expect(reviewCardSource).not.toMatch(/(?:^|[\s"'`])sm:/);
  });

  it("declares @container/dialog only on modal AccessibleDialog instances", () => {
    const modalHtml = renderInSurface(
      <AccessibleDialog modal={true} onClose={vi.fn()} ariaLabel="Modal dialog">
        <div>Modal body</div>
      </AccessibleDialog>,
      "web",
    );
    const modalDialogTag = modalHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(modalDialogTag).toContain("@container/dialog");

    const popoverHtml = renderInSurface(
      <AccessibleDialog modal={false} onClose={vi.fn()} ariaLabel="Non-modal popover">
        <div>Popover body</div>
      </AccessibleDialog>,
      "web",
    );
    const popoverDialogTag = popoverHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(popoverDialogTag).toContain('popover="manual"');
    expect(popoverDialogTag).not.toContain("@container/dialog");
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

  it("uses 100dvw and @container/dialog with @sm/dialog: descendants in ReceiveModal and TokenDetailSheet", () => {
    const receiveHtml = renderInSurface(createElement(ReceiveModal), "web", false, {
      receiveModalOpen: true,
      closeReceiveModal: vi.fn(),
    });
    const receiveDialogTag = receiveHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(receiveDialogTag).toContain("100dvw");
    expect(receiveDialogTag).toContain("max-w-md");
    expect(receiveDialogTag).toContain("@container/dialog");
    expect(receiveDialogTag).not.toContain("@sm/dialog:");
    expect(receiveHtml).not.toContain("100vw");
    expect(receiveHtml).toContain("@sm/dialog:p-7");
    expect(receiveHtml).toContain("@sm/dialog:h-52");
    expect(receiveHtml).toContain("@sm/dialog:min-h-11");
    expect(receiveHtml).not.toMatch(/(?:^|[\s"'])sm:/);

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
    const tokenDialogTag = tokenHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(tokenDialogTag).toContain("100dvw");
    expect(tokenDialogTag).toContain("max-w-md");
    expect(tokenDialogTag).toContain("@container/dialog");
    expect(tokenDialogTag).not.toContain("@sm/dialog:");
    expect(tokenHtml).not.toContain("100vw");
    expect(tokenHtml).toContain("@sm/dialog:p-7");
    expect(tokenHtml).toContain("@sm/dialog:space-y-5");
    expect(tokenHtml).toContain("@sm/dialog:text-3xl");
    expect(tokenHtml).not.toMatch(/(?:^|[\s"'])sm:/);

    const receiveSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/receive-modal.tsx"),
      "utf8",
    );
    const tokenSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/token-detail-sheet.tsx"),
      "utf8",
    );
    expect(receiveSource).not.toMatch(/(?:^|[\s"'`])sm:/);
    expect(tokenSource).not.toMatch(/(?:^|[\s"'`])sm:/);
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
