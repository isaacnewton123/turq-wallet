import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AccessibleDialog,
  AccountMenu,
  AgentsView,
  ApprovalReviewShell,
  FullReviewScaffold,
  KeyRotationModal,
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  ReceiveModal,
  RecoveryPhraseModal,
  ResetWalletModal,
  ReviewCard,
  ReviewErrorBox,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
  TokenDetailSheet,
  UnlockScreen,
  WalletShell,
  WalletTour,
  type ScopedTokenSummary,
  type WalletSurface,
} from "../../index";
import { FakeEvent, findElement, findElements } from "../../testing/dom-shim";
import { createFakeDomMount } from "../../testing/mount-harness";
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

function renderInSurface(
  node: ReactNode,
  surface: WalletSurface = "web",
  isCompact = false,
  walletOverrides: WalletTestSlices = {},
): string {
  const adapter = createMockPlatformAdapter({ surface: { surface, isCompact } });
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
      <FullReviewScaffold
        headerLabel="Review"
        title="Approve transfer"
        accountAddress={TEST_C_ADDRESS}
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
    const rootDivMatch = approvalHtml.match(/<div\b[^>]*data-testid="full-approval-screen"[^>]*>/);
    expect(rootDivMatch?.[0]).toContain("@container/wallet");
    const headerMatch = approvalHtml.match(/<header\b[\s\S]*?<\/header>/);
    expect(headerMatch?.[0]).toContain("@sm/wallet:gap-2.5");
    expect(headerMatch?.[0]).toContain("@sm/wallet:gap-2");
    expect(headerMatch?.[0]).toContain("@sm/wallet:inline-flex");
    expect(headerMatch?.[0]).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);
    const mainMatch = approvalHtml.match(/<main\b[^>]*>/);
    expect(mainMatch?.[0]).toContain("@container/wallet");
    const footerMatch = approvalHtml.match(/<footer\b[\s\S]*?<\/footer>/);
    expect(footerMatch?.[0]).toContain("@container/wallet");
    expect(approvalHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const fullApprovalSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/full-approval-screen.tsx"),
      "utf8",
    );
    expect(fullApprovalSource).not.toMatch(/(?:^|[\s"'`])(?:sm|md):/);
  });

  it("uses @sm/wallet: and lg-to-xl-wallet across review primitives with zero viewport sm: utilities", () => {
    const reviewHtml = renderInSurface(
      <ReviewCard title="Approve transaction" subtitle="Review details before signing.">
        <ReviewSummaryWell>
          <ReviewRow label="Action" value="transfer" mono />
        </ReviewSummaryWell>
        <ReviewWarningBox title="Heads up">Check recipient address.</ReviewWarningBox>
        <ReviewErrorBox title="Simulation failed">Insufficient balance.</ReviewErrorBox>
        <ReviewTwoButtonFooter
          cancelLabel="Cancel"
          onCancel={vi.fn()}
          confirmLabel="Approve"
          onConfirm={vi.fn()}
        />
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
    expect(popupHtml).toContain("h-[600px] overflow-clip");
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
    expect(webHtml).toContain("@xl/wallet:grid-cols-4");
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

  it("uses @container/dialog with inner padding wrapper and @sm/dialog:/@md/dialog: in KeyRotationModal and RecoveryPhraseModal", () => {
    const sampleMnemonic = Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`).join(" ");

    const keyRotationHtml = renderInSurface(
      <KeyRotationModal open={true} onClose={vi.fn()} />,
      "web",
    );
    const keyRotationDialogTag = keyRotationHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(keyRotationDialogTag).toContain("@container/dialog");
    expect(keyRotationDialogTag).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(keyRotationDialogTag).not.toContain("@sm/dialog:");
    expect(keyRotationDialogTag).not.toContain("p-5");
    expect(keyRotationHtml).toContain("p-5 @sm/dialog:p-7");
    expect(keyRotationHtml).toContain("@sm/dialog:gap-4");
    expect(keyRotationHtml).toContain("@sm/dialog:text-lg");
    const keyRotationInnerHtml = keyRotationHtml.replace(keyRotationDialogTag, "");
    expect(keyRotationInnerHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const recoveryHtml = renderInSurface(
      <RecoveryPhraseModal mnemonic={sampleMnemonic} onClose={vi.fn()} />,
      "web",
    );
    const recoveryDialogTag = recoveryHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(recoveryDialogTag).toContain("@container/dialog");
    expect(recoveryDialogTag).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(recoveryDialogTag).not.toContain("@sm/dialog:");
    expect(recoveryDialogTag).not.toContain("p-5");
    expect(recoveryHtml).toContain("p-5 @sm/dialog:p-7");
    expect(recoveryHtml).toContain("grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]");
    expect(recoveryHtml).toContain("@sm/dialog:px-2.5");
    const recoveryInnerHtml = recoveryHtml.replace(recoveryDialogTag, "");
    expect(recoveryInnerHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const keyRotationSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/key-rotation-modal.tsx"),
      "utf8",
    );
    const recoverySource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/recovery-phrase-modal.tsx"),
      "utf8",
    );

    const recoveryPhraseGridSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/recovery-phrase-grid.tsx"),
      "utf8",
    );

    expect(recoveryPhraseGridSource).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]",
    );
    expect(recoveryPhraseGridSource).toContain("@sm/dialog:px-2.5");

    expect(keyRotationSource).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(keyRotationSource).toContain('responsiveMode="dialog"');
    expect(keyRotationSource).not.toContain('responsiveMode="viewport"');
    expect(keyRotationSource.replaceAll("sm:w-[calc(100dvw-2rem)]", "")).not.toMatch(
      /(?:^|[\s"'`])(?:sm|md):/,
    );

    expect(recoverySource).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(recoverySource).toContain('responsiveMode="dialog"');
    expect(recoverySource).not.toContain('responsiveMode="viewport"');
    expect(recoverySource.replaceAll("sm:w-[calc(100dvw-2rem)]", "")).not.toMatch(
      /(?:^|[\s"'`])(?:sm|md):/,
    );
  });

  it("uses @container/dialog with inner padding wrapper and @sm/dialog: in ResetWalletModal and assistant-inspector-dialog", async () => {
    const resetHtml = renderInSurface(
      <ResetWalletModal open={true} onClose={vi.fn()} onConfirm={vi.fn(async () => {})} />,
      "web",
    );
    const resetDialogTag = resetHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(resetDialogTag).toContain("@container/dialog");
    expect(resetDialogTag).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(resetDialogTag).not.toContain("@sm/dialog:");
    expect(resetDialogTag).not.toContain("p-5");
    expect(resetHtml).toContain("p-5 @sm/dialog:p-7");
    expect(resetHtml).toContain("@sm/dialog:text-lg");
    const resetInnerHtml = resetHtml.replace(resetDialogTag, "");
    expect(resetInnerHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const sampleToken: ScopedTokenSummary = {
      token_id: "tok_inspector_cq_1",
      c_address: TEST_C_ADDRESS,
      label: "Claude Desktop",
      scopes: ["read:balances", "propose:transfer"],
      per_tx_limit_stroops: "250000000",
      daily_limit_stroops: "1000000000",
      daily_spent_or_pending_stroops: "200000000",
      allowed_recipients: [],
      allowed_contracts: [],
      expires_at: "2027-03-15T12:00:00Z",
      revoked_at: null,
      created_at: "2026-12-30T00:00:00Z",
    };

    const env = createFakeDomMount({ act, createRoot });
    try {
      const adapter = createMockPlatformAdapter({
        navigation: { searchParams: new URLSearchParams("tab=connected") },
        services: {
          api: {
            listTokens: vi.fn(async () => [sampleToken]),
          },
        },
      });
      const wallet = createWalletTestSlices({
        identity: makeIdentity(TEST_C_ADDRESS),
        accountInfo: makeAccountInfo({ c_address: TEST_C_ADDRESS, balances: [] }),
      });

      await act(async () => {
        env.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <AgentsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const manageBtn = findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === `manage-token-${sampleToken.token_id}`,
      );
      expect(manageBtn).not.toBeNull();

      await act(async () => {
        manageBtn?.dispatchEvent(new FakeEvent("click"));
      });

      const inspectorDialog = findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "assistant-inspector-dialog",
      );
      expect(inspectorDialog).not.toBeNull();
      const inspectorDialogClass = inspectorDialog?.getAttribute("class") ?? "";
      expect(inspectorDialogClass).toContain("@container/dialog");
      expect(inspectorDialogClass).toContain("sm:w-[calc(100dvw-2rem)]");
      expect(inspectorDialogClass).not.toContain("@sm/dialog:");
      expect(inspectorDialogClass).not.toContain("p-5");

      const descendantClasses = findElements(inspectorDialog!, (el) => el !== inspectorDialog)
        .map((el) => el.getAttribute("class") ?? "")
        .join(" ");
      expect(descendantClasses).toContain("p-5 @sm/dialog:p-6");
      expect(descendantClasses).toContain("@sm/dialog:text-lg");
      expect(descendantClasses).toContain("@sm/dialog:p-2");
      expect(descendantClasses).not.toMatch(/(?:^|\s)(?:sm|md):/);
    } finally {
      await env.cleanup();
    }

    const resetSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/reset-wallet-modal.tsx"),
      "utf8",
    );
    expect(resetSource).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(resetSource).toContain("p-5 @sm/dialog:p-7");
    expect(resetSource).toContain("@sm/dialog:text-lg");
    expect(resetSource.replaceAll("sm:w-[calc(100dvw-2rem)]", "")).not.toMatch(
      /(?:^|[\s"'`])(?:sm|md):/,
    );

    const agentsViewSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/views/agents-view.tsx"),
      "utf8",
    );
    const inspectorDialogMatch = agentsViewSource.match(
      /<AccessibleDialog\b[\s\S]*?testId="assistant-inspector-dialog"[\s\S]*?<\/AccessibleDialog>/,
    );
    expect(inspectorDialogMatch?.[0]).toBeDefined();
    const inspectorDialogSource = inspectorDialogMatch![0];
    const inspectorOpeningTag =
      inspectorDialogSource.match(/<AccessibleDialog\b[\s\S]*?>/)?.[0] ?? "";
    expect(inspectorOpeningTag).toContain("sm:w-[calc(100dvw-2rem)]");
    expect(inspectorOpeningTag).not.toContain("@sm/dialog:");
    expect(inspectorOpeningTag).not.toContain("p-5");
    expect(inspectorDialogSource).toContain("p-5 @sm/dialog:p-6");
    expect(inspectorDialogSource).toContain("@sm/dialog:text-lg");
    expect(inspectorDialogSource).toContain("@sm/dialog:p-2");
    expect(inspectorDialogSource.replaceAll("sm:w-[calc(100dvw-2rem)]", "")).not.toMatch(
      /(?:^|[\s"'`])(?:sm|md):/,
    );
  });

  it("uses @sm/wallet: across ApprovalReviewShell bundled actions and terminal footers with zero viewport sm:/md: classes", () => {
    const bundledHtml = renderInSurface(
      <ApprovalReviewShell
        headerLabel="Transaction Review"
        title="Confirm transaction"
        accountAddress={TEST_C_ADDRESS}
        review={{
          actionLabel: "transfer",
          additionalActionsCount: 1,
          bundledActions: [
            {
              id: "act-1",
              actionLabel: "transfer",
              balanceImpactLabel: null,
              recipientAddress: null,
              depth: 0,
              isSelfCall: false,
            },
            {
              id: "act-2",
              actionLabel: "approve",
              balanceImpactLabel: null,
              recipientAddress: null,
              depth: 1,
              isSelfCall: false,
            },
          ],
        }}
        actions={{
          cancelLabel: "Cancel",
          onCancel: vi.fn(),
          confirmLabel: "Approve",
          onConfirm: vi.fn(),
        }}
      />,
      "web",
    );
    expect(bundledHtml).toContain("@sm/wallet:px-4");
    expect(bundledHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const terminalReturnHtml = renderInSurface(
      <ApprovalReviewShell
        headerLabel="Transaction Review"
        title="Approved"
        terminalState={{
          outcome: "approved",
          message: "Signed and submitted.",
          returnUrl: "https://example.com/callback",
          backToWalletHref: "/",
        }}
      />,
      "web",
    );
    expect(terminalReturnHtml).toContain("@sm/wallet:gap-3");
    expect(terminalReturnHtml).toContain("@sm/wallet:min-h-11");
    expect(terminalReturnHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const terminalCloseHtml = renderInSurface(
      <ApprovalReviewShell
        headerLabel="Transaction Review"
        title="Approved"
        terminalState={{
          outcome: "approved",
          message: "Signed and submitted.",
          onCloseWindow: vi.fn(),
          backToWalletHref: "/",
        }}
      />,
      "web",
    );
    expect(terminalCloseHtml).toContain("@sm/wallet:gap-3");
    expect(terminalCloseHtml).toContain("@sm/wallet:min-h-11");
    expect(terminalCloseHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const approvalShellSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/approval-review-shell.tsx"),
      "utf8",
    );
    expect(approvalShellSource).not.toMatch(/(?:^|[\s"'`])(?:sm|md):/);
  });

  it("keeps OnboardingStudio interior classes on @container/wallet while preserving outer shell padding", () => {
    const onboardingSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/onboarding-studio.tsx"),
      "utf8",
    );
    const mainBodyMatch = onboardingSource.match(/<main\b[^>]*>([\s\S]*?)<\/main>/);
    expect(mainBodyMatch?.[1]).toBeDefined();
    expect(mainBodyMatch?.[1]).toContain("@sm/wallet:px-3");
    expect(mainBodyMatch?.[1]).not.toMatch(/(?:^|[\s"'`])(?:sm|md):/);
  });

  it("wraps WalletTourOverlay in @container/tour and uses @xs/tour: inside the native modal dialog", () => {
    const tourHtml = renderInSurface(createElement(WalletTour), "web", false, {
      tourOpen: true,
      closeTour: vi.fn(),
    });
    const tourDialogTag = tourHtml.match(/<dialog\b[^>]*>/)?.[0] ?? "";
    expect(tourDialogTag).toContain('closedby="any"');
    expect(tourDialogTag).not.toContain('popover="manual"');
    expect(tourDialogTag).toContain("@container/dialog");
    expect(tourDialogTag).not.toContain("@xs/tour:");
    expect(tourHtml).toContain('class="@container/tour"');
    expect(tourHtml).toContain("@xs/tour:p-1.5");
    expect(tourHtml).toContain("@xs/tour:mt-2.5 @xs/tour:text-base");
    expect(tourHtml).toContain("@xs/tour:mt-1.5");
    expect(tourHtml).toContain("@xs/tour:mt-4");
    expect(tourHtml).not.toMatch(/(?:^|[\s"'])(?:sm|md):/);

    const tourSource = readFileSync(
      resolve(REPO_ROOT, "packages/wallet-ui/src/components/wallet-tour.tsx"),
      "utf8",
    );
    expect(tourSource).toContain("@container/tour");
    expect(tourSource).toContain("@xs/tour:px-3.5");
    expect(tourSource).not.toMatch(/(?:^|[\s"'`])(?:sm|md):/);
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
