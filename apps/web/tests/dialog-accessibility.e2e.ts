import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import { createWallet, describe, expect, test } from "./support/fixtures";

describe("accessible dialog focus lifecycle", { tags: ["a11y", "dialogs"] }, () => {
  test("ReceiveModal opens as native modal dialog, supports keyboard navigation, drag-safe backdrop dismiss, copy toast, and focus restoration", async ({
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

    // Clicking Copy address keeps inline confirmation inside modal and opens ToastViewport in top layer
    await browser.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.resolve() },
      });
      return true;
    });
    await screen.getByRole("button", "Copy address").tap();
    await expect(screen.getByRole("button", "Address copied")).toBeVisible();
    await expect(screen.getByTestId("toast-success")).toBeVisible();
    const toastOverlayState = await browser.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>('[data-testid="toast-viewport"]');
      const modalStatus = document.querySelector<HTMLElement>('dialog:modal [role="status"]');
      return {
        popoverAttr: viewport?.getAttribute("popover") ?? null,
        isPopoverOpen: Boolean(viewport?.matches(":popover-open")),
        modalStatusText: modalStatus?.textContent?.trim() ?? "",
      };
    });
    expect(toastOverlayState).toEqual({
      popoverAttr: "manual",
      isPopoverOpen: true,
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

  test("WalletTour opens as non-modal popover dialog, refocuses on step changes, and restores focus on Escape", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { startTour: true, fund: false });

    const tourCard = screen.getByTestId("wallet-tour-card");
    await tourCard.filter({ hasText: "Step 1 of 5" }).waitFor();

    const initialTourState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>('[data-testid="wallet-tour-card"]');
      const anyInert = Array.from(document.body.children).some((el) => (el as HTMLElement).inert);
      return {
        tagName: dialog?.tagName ?? null,
        popover: dialog?.getAttribute("popover") ?? null,
        isPopoverOpen: Boolean(dialog?.matches(":popover-open")),
        isModal: Boolean(dialog?.matches(":modal")),
        role: dialog?.getAttribute("role") ?? null,
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        ariaDescribedBy: dialog?.getAttribute("aria-describedby") ?? null,
        activeIsDialog: document.activeElement === dialog,
        anyInert,
      };
    });

    expect(initialTourState).toEqual({
      tagName: "DIALOG",
      popover: "manual",
      isPopoverOpen: true,
      isModal: false,
      role: null,
      ariaModal: null,
      ariaLabelledBy: "wallet-tour-title",
      ariaDescribedBy: "wallet-tour-description",
      activeIsDialog: true,
      anyInert: false,
    });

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
  });
});
