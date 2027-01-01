import { Keypair } from "@stellar/stellar-sdk";
import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import {
  createWallet,
  describe,
  expect,
  navigatePrimary,
  openAccountMenu,
  test,
} from "./support/fixtures";

describe("accessible dialog focus lifecycle", { tags: ["a11y", "dialogs"] }, () => {
  test("ReceiveModal opens as native modal dialog, supports keyboard navigation, drag-safe backdrop dismiss, in-modal copy status, and focus restoration", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: false });

    const receiveBtn = screen.getByRole("button", "Receive");
    await receiveBtn.tap();

    await expect(screen.getByRole("heading", "Receive tokens")).toBeVisible();

    const openState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>("dialog:modal");
      const portal = document.querySelector('[data-turq-dialog-portal="true"]');
      const anyManualInert = Array.from(document.body.children).some(
        (el) => (el as HTMLElement).inert || el.getAttribute("aria-hidden") === "true",
      );
      return {
        isDialogTag: dialog?.tagName === "DIALOG",
        isOpen: Boolean(dialog?.open),
        isModal: Boolean(dialog?.matches(":modal")),
        closedBy: dialog?.getAttribute("closedby") ?? null,
        roleAttr: dialog?.getAttribute("role") ?? null,
        ariaModalAttr: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        hasPortal: Boolean(portal),
        anyManualInert,
        dialogContainsActive: Boolean(dialog?.contains(document.activeElement)),
        activeLabel: document.activeElement?.getAttribute("aria-label") ?? "",
      };
    });

    expect(openState).toEqual({
      isDialogTag: true,
      isOpen: true,
      isModal: true,
      closedBy: "any",
      roleAttr: null,
      ariaModalAttr: null,
      ariaLabelledBy: "receive-modal-title",
      hasPortal: false,
      anyManualInert: false,
      dialogContainsActive: true,
      activeLabel: "Close receive modal",
    });

    // Tab moves across focusable controls inside the modal dialog (Close -> Copy address -> StellarExpert)
    await browser.keyboard.press("Tab");
    const copyBtnText = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(copyBtnText).toBe("Copy address");

    await browser.keyboard.press("Tab");
    const lastText = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(lastText).toContain("View on StellarExpert");

    // Shift+Tab returns back to Copy address inside the modal
    await browser.keyboard.press("Shift+Tab");
    const backToCopy = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(backToCopy).toBe("Copy address");

    // Clicking Copy address keeps inline confirmation inside modal without opening inert global ToastViewport
    await browser.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.resolve() },
      });
      return true;
    });
    await screen.getByRole("button", "Copy address").tap();
    await expect(screen.getByRole("button", "Address copied")).toBeVisible();
    const copyFeedbackState = await browser.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>('[data-testid="toast-viewport"]');
      const toastSuccess = document.querySelector<HTMLElement>('[data-testid="toast-success"]');
      const modalStatus = document.querySelector<HTMLElement>('dialog:modal [role="status"]');
      return {
        hasToastSuccess: Boolean(toastSuccess),
        isPopoverOpen: Boolean(viewport?.matches(":popover-open")),
        modalStatusText: modalStatus?.textContent?.trim() ?? "",
      };
    });
    expect(copyFeedbackState).toEqual({
      hasToastSuccess: false,
      isPopoverOpen: false,
      modalStatusText: "Wallet address copied.",
    });

    // Dragging from inside the dialog out to the backdrop must NOT close the modal
    const dialogRect = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>("dialog:modal");
      const r = dialog?.getBoundingClientRect();
      return r ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : null;
    });
    expect(dialogRect).not.toBeNull();
    await browser.mouse.move(dialogRect!.cx, dialogRect!.cy);
    await browser.mouse.down();
    await browser.mouse.move(8, 8);
    await browser.mouse.up();
    await expect(screen.getByRole("heading", "Receive tokens")).toBeVisible();

    // Escape closes dialog and restores focus to Receive button
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("heading", "Receive tokens")).not.toBeVisible();

    const afterEscape = await browser.evaluate(() => ({
      openModalCount: document.querySelectorAll("dialog:modal").length,
      activeTag: document.activeElement?.tagName ?? "",
      activeText: document.activeElement?.textContent?.trim() ?? "",
    }));
    expect(afterEscape).toEqual({
      openModalCount: 0,
      activeTag: "BUTTON",
      activeText: "Receive",
    });

    // Re-open and close via backdrop click -> focus still restores to Receive button
    await receiveBtn.tap();
    await expect(screen.getByRole("heading", "Receive tokens")).toBeVisible();
    await browser.mouse.move(8, 8);
    await browser.mouse.down();
    await browser.mouse.up();
    await expect(screen.getByRole("heading", "Receive tokens")).not.toBeVisible();

    const restoredText = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(restoredText).toBe("Receive");
  });

  test("TokenDetailSheet opens as native modal dialog, preserves focus containment, and restores focus to token card", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: true });

    const tokenCardTestId = `balance-card-${NATIVE_XLM_SAC_TESTNET}`;
    await screen.getByTestId(tokenCardTestId).tap();
    await expect(screen.getByTestId("token-detail-sheet")).toBeVisible();

    const sheetState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>(
        '[data-testid="token-detail-sheet"]',
      );
      const portal = document.querySelector('[data-turq-dialog-portal="true"]');
      const anyManualInert = Array.from(document.body.children).some(
        (el) => (el as HTMLElement).inert || el.getAttribute("aria-hidden") === "true",
      );
      return {
        tagName: dialog?.tagName ?? null,
        isModal: Boolean(dialog?.matches(":modal")),
        closedBy: dialog?.getAttribute("closedby") ?? null,
        role: dialog?.getAttribute("role") ?? null,
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        hasPortal: Boolean(portal),
        anyManualInert,
        activeInside: Boolean(dialog?.contains(document.activeElement)),
        activeLabel: document.activeElement?.getAttribute("aria-label") ?? "",
      };
    });

    expect(sheetState).toEqual({
      tagName: "DIALOG",
      isModal: true,
      closedBy: "any",
      role: null,
      ariaModal: null,
      ariaLabelledBy: "token-detail-title",
      hasPortal: false,
      anyManualInert: false,
      activeInside: true,
      activeLabel: "Close token details",
    });

    // Tab moves to Send button inside the modal sheet
    await browser.keyboard.press("Tab");
    const secondFocusTestId = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(secondFocusTestId).toBe("token-detail-send-btn");

    // Shift+Tab returns to Close token details
    await browser.keyboard.press("Shift+Tab");
    const backToFirst = await browser.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    expect(backToFirst).toBe("Close token details");

    // Escape closes and restores focus to the token card button
    await browser.keyboard.press("Escape");
    await expect(screen.getByTestId("token-detail-sheet")).not.toBeVisible();

    const restoredTestId = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(restoredTestId).toBe(tokenCardTestId);
  });

  test("WalletTour opens as native modal dialog, contains Tab focus, refocuses on step changes, and restores focus on Escape and backdrop click", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { startTour: true, fund: false });

    const tourCard = screen.getByTestId("wallet-tour-card");
    await tourCard.filter({ hasText: "Step 1 of 5" }).waitFor();

    const initialTourState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>('[data-testid="wallet-tour-card"]');
      const anyManualInert = Array.from(document.body.children).some(
        (el) => (el as HTMLElement).inert || el.getAttribute("aria-hidden") === "true",
      );
      return {
        tagName: dialog?.tagName ?? null,
        popover: dialog?.getAttribute("popover") ?? null,
        isModal: Boolean(dialog?.matches(":modal")),
        closedBy: dialog?.getAttribute("closedby") ?? null,
        role: dialog?.getAttribute("role") ?? null,
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        ariaDescribedBy: dialog?.getAttribute("aria-describedby") ?? null,
        dialogContainsActive: Boolean(dialog?.contains(document.activeElement)),
        activeLabel: document.activeElement?.getAttribute("aria-label") ?? "",
        anyManualInert,
      };
    });

    expect(initialTourState).toEqual({
      tagName: "DIALOG",
      popover: null,
      isModal: true,
      closedBy: "any",
      role: null,
      ariaModal: null,
      ariaLabelledBy: "wallet-tour-title",
      ariaDescribedBy: "wallet-tour-description",
      dialogContainsActive: true,
      activeLabel: "Close wallet tour",
      anyManualInert: false,
    });

    // Repeated Tab and Shift+Tab presses never escape the modal tour into obscured background controls
    // (native <dialog:modal> wraps through browser chrome where document.activeElement is document.body)
    for (let i = 0; i < 6; i += 1) {
      await browser.keyboard.press("Tab");
      const escapedToBackgroundControl = await browser.evaluate(() => {
        const dialog = document.querySelector<HTMLDialogElement>(
          '[data-testid="wallet-tour-card"]',
        );
        const active = document.activeElement;
        return Boolean(
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          !dialog?.contains(active),
        );
      });
      expect(escapedToBackgroundControl).toBe(false);
    }

    for (let i = 0; i < 6; i += 1) {
      await browser.keyboard.press("Shift+Tab");
      const escapedToBackgroundControl = await browser.evaluate(() => {
        const dialog = document.querySelector<HTMLDialogElement>(
          '[data-testid="wallet-tour-card"]',
        );
        const active = document.activeElement;
        return Boolean(
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          !dialog?.contains(active),
        );
      });
      expect(escapedToBackgroundControl).toBe(false);
    }

    // Advancing with Next moves focus back to the tour card dialog container
    await tourCard.getByRole("button", "Next").tap();
    await expect(tourCard).toContainText("Step 2 of 5");
    const activeAfterNext = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(activeAfterNext).toBe("wallet-tour-card");

    // Going back with Back also moves focus back to the tour card dialog container
    await tourCard.getByRole("button", "Back").tap();
    await expect(tourCard).toContainText("Step 1 of 5");
    const activeAfterBack = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(activeAfterBack).toBe("wallet-tour-card");

    // Escape closes the tour and falls back to main h1 since onboarding launcher was unmounted
    await browser.keyboard.press("Escape");
    await expect(tourCard).not.toBeVisible();

    const restoredFallback = await browser.evaluate(() => ({
      tag: document.activeElement?.tagName ?? "",
      testId: document.activeElement?.getAttribute("data-testid") ?? "",
    }));
    expect(restoredFallback).toEqual({
      tag: "H1",
      testId: "portfolio-xlm-balance",
    });

    // Re-open via AccountMenu and dismiss via transparent backdrop click -> restores focus to trigger
    await openAccountMenu(screen);
    await screen
      .getByTestId("account-menu-dropdown")
      .getByRole("button", /guided tour|wallet tour|replay tour/i)
      .tap();
    await tourCard.filter({ hasText: "Step 1 of 5" }).waitFor();
    await browser.mouse.move(8, 8);
    await browser.mouse.down();
    await browser.mouse.up();
    await expect(tourCard).not.toBeVisible();

    const restoredAfterBackdrop = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(restoredAfterBackdrop).toBe("account-menu-trigger");
  });

  test("FullPauseApprovalView hands off focus across Settings, AccountMenu, unmounted status banner, and 380x600 viewport", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: false });

    // 1. Settings -> Pause wallet -> Cancel and Escape restore focus to trigger button
    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await expect(screen.getByRole("heading", "Settings & Security")).toBeVisible();

    const pauseBtn = screen.getByRole("button", "Pause wallet");
    await pauseBtn.tap();

    const pauseOverlay = screen.getByTestId("full-pause-screen");
    await expect(pauseOverlay).toBeVisible();

    const openState = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-pause-screen"]');
      const active = document.activeElement;
      return {
        activeTag: active?.tagName ?? "",
        activeText: active?.textContent?.trim() ?? "",
        insideOverlay: Boolean(overlay && active && overlay.contains(active)),
      };
    });
    expect(openState).toEqual({
      activeTag: "H1",
      activeText: "Pause wallet activity",
      insideOverlay: true,
    });

    // Tab and Shift+Tab remain inside FullReviewScaffold without reaching hidden background controls
    await browser.keyboard.press("Tab");
    const tabInsideOverlay = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-pause-screen"]');
      return {
        activeTag: document.activeElement?.tagName ?? "",
        insideOverlay: Boolean(overlay?.contains(document.activeElement)),
      };
    });
    expect(tabInsideOverlay.insideOverlay).toBe(true);
    expect(tabInsideOverlay.activeTag).not.toBe("BODY");

    await browser.keyboard.press("Shift+Tab");
    const shiftTabInsideOverlay = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-pause-screen"]');
      return Boolean(overlay?.contains(document.activeElement));
    });
    expect(shiftTabInsideOverlay).toBe(true);

    // Cancel restores focus to Pause wallet button
    await pauseOverlay.getByRole("button", "Cancel").tap();
    await expect(pauseOverlay).not.toBeVisible();

    const afterCancel = await browser.evaluate(() => ({
      activeTag: document.activeElement?.tagName ?? "",
      activeText: document.activeElement?.textContent?.trim() ?? "",
    }));
    expect(afterCancel).toEqual({
      activeTag: "BUTTON",
      activeText: "Pause wallet",
    });

    // Re-open and dismiss with Escape -> restores focus to Pause wallet button
    await pauseBtn.tap();
    await expect(pauseOverlay).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(pauseOverlay).not.toBeVisible();

    const afterEscape = await browser.evaluate(() => ({
      activeTag: document.activeElement?.tagName ?? "",
      activeText: document.activeElement?.textContent?.trim() ?? "",
    }));
    expect(afterEscape).toEqual({
      activeTag: "BUTTON",
      activeText: "Pause wallet",
    });

    // 2. AccountMenu -> Emergency pause -> Escape restores focus to account-menu-trigger
    await openAccountMenu(screen);
    await screen.getByTestId("menu-emergency-pause").tap();
    await expect(pauseOverlay).toBeVisible();

    const fromMenuOpen = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-pause-screen"]');
      return {
        activeTag: document.activeElement?.tagName ?? "",
        insideOverlay: Boolean(overlay?.contains(document.activeElement)),
      };
    });
    expect(fromMenuOpen).toEqual({ activeTag: "H1", insideOverlay: true });

    await browser.keyboard.press("Escape");
    await expect(pauseOverlay).not.toBeVisible();
    const afterMenuEscape = await browser.evaluate(
      () => document.activeElement?.getAttribute("data-testid") ?? "",
    );
    expect(afterMenuEscape).toBe("account-menu-trigger");

    // 3. Pause wallet, then unpause from ShellStatusBanners (trigger unmounts) -> falls back to main h1
    await pauseBtn.tap();
    await expect(pauseOverlay).toBeVisible();
    // Uncheck on-chain sync to pause/unpause cleanly without needing funded XLM balance
    await pauseOverlay.getByLabel("Also enforce this pause directly", { exact: false }).uncheck();
    await screen.getByTestId("pause-confirm-btn").tap();
    await expect(pauseOverlay).not.toBeVisible();

    await navigatePrimary(screen, "Wallet");
    const bannerUnpauseBtn = screen.getByRole("alert").getByRole("button", "Unpause wallet");
    await expect(bannerUnpauseBtn).toBeVisible();
    await bannerUnpauseBtn.tap();
    await expect(pauseOverlay).toBeVisible();
    await pauseOverlay.getByLabel("Also enforce this pause directly", { exact: false }).uncheck();
    await screen.getByTestId("pause-confirm-btn").tap();
    await expect(pauseOverlay).not.toBeVisible();

    const unmountedFallback = await browser.evaluate(() => ({
      activeTag: document.activeElement?.tagName ?? "",
      testId: document.activeElement?.getAttribute("data-testid") ?? "",
    }));
    expect(unmountedFallback).toEqual({
      activeTag: "H1",
      testId: "portfolio-xlm-balance",
    });

    // 4. Compact 380x600 popup viewport check: 0 focus drops to BODY
    await browser.setViewport({ width: 380, height: 600 });
    await openAccountMenu(screen);
    await screen.getByTestId("menu-emergency-pause").tap();
    await expect(pauseOverlay).toBeVisible();

    const compactOpen = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-pause-screen"]');
      return {
        activeTag: document.activeElement?.tagName ?? "",
        insideOverlay: Boolean(overlay?.contains(document.activeElement)),
      };
    });
    expect(compactOpen).toEqual({ activeTag: "H1", insideOverlay: true });

    await browser.keyboard.press("Escape");
    await expect(pauseOverlay).not.toBeVisible();
    const compactAfterEscape = await browser.evaluate(() => ({
      activeTag: document.activeElement?.tagName ?? "",
      testId: document.activeElement?.getAttribute("data-testid") ?? "",
    }));
    expect(compactAfterEscape).toEqual({
      activeTag: "BUTTON",
      testId: "account-menu-trigger",
    });
  });

  test("FullTxApprovalView focuses overlay on first lazy-loaded mount and restores focus to Review transfer on Escape", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: true });
    const destG = Keypair.random().publicKey();

    await navigatePrimary(screen, "Send");
    await screen.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`).tap();
    await screen.getByTestId("send-step-form").waitFor();

    await screen.getByLabel("Recipient address").fill(destG);
    await screen.getByLabel("Amount (XLM)").fill("5");
    await screen.getByRole("button", "Review transfer").tap();

    const txOverlay = screen.getByTestId("full-approval-screen");
    await expect(txOverlay).toBeVisible();

    const txOpenState = await browser.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="full-approval-screen"]');
      const active = document.activeElement;
      return {
        activeTag: active?.tagName ?? "",
        activeText: active?.textContent?.trim() ?? "",
        insideOverlay: Boolean(overlay && active && overlay.contains(active)),
      };
    });
    expect(txOpenState).toEqual({
      activeTag: "H1",
      activeText: "Confirm transaction",
      insideOverlay: true,
    });

    await browser.keyboard.press("Escape");
    await expect(txOverlay).not.toBeVisible();

    const restoredSendBtn = await browser.evaluate(() => ({
      activeTag: document.activeElement?.tagName ?? "",
      activeText: document.activeElement?.textContent?.trim() ?? "",
    }));
    expect(restoredSendBtn).toEqual({
      activeTag: "BUTTON",
      activeText: "Review transfer",
    });
  });
});
