import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import { createWallet, describe, expect, test } from "./support/fixtures";

describe("accessible dialog focus lifecycle", { tags: ["a11y", "dialogs"] }, () => {
  test("ReceiveModal traps Tab/Shift+Tab, marks background inert, and restores focus on Escape and backdrop click", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: false });

    const receiveBtn = screen.getByRole("button", "Receive");
    await receiveBtn.tap();

    await expect(screen.getByRole("heading", "Receive tokens")).toBeVisible();

    const openState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const portal = document.querySelector<HTMLElement>('[data-turq-dialog-portal="true"]');
      const nonScriptSiblings = Array.from(document.body.children).filter(
        (el) => el !== portal && !["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(el.tagName),
      );
      return {
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        activeIsDialog: document.activeElement === dialog,
        dialogContainsActive: Boolean(dialog?.contains(document.activeElement)),
        portalInert: Boolean((portal as HTMLElement | null)?.inert),
        allSiblingsInert:
          nonScriptSiblings.length > 0 &&
          nonScriptSiblings.every(
            (el) => (el as HTMLElement).inert && el.getAttribute("aria-hidden") === "true",
          ),
      };
    });

    expect(openState).toEqual({
      ariaModal: "true",
      ariaLabelledBy: "receive-modal-title",
      activeIsDialog: true,
      dialogContainsActive: true,
      portalInert: false,
      allSiblingsInert: true,
    });

    // Forward Tab from dialog container -> Close button -> Copy address -> StellarExpert link -> wraps to Close button
    await browser.keyboard.press("Tab");
    const firstLabel = await browser.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    expect(firstLabel).toBe("Close receive modal");

    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Tab");
    const lastText = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(lastText).toContain("View on StellarExpert");

    // Next Tab wraps back to first focusable control inside the dialog
    await browser.keyboard.press("Tab");
    const wrappedFirst = await browser.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    expect(wrappedFirst).toBe("Close receive modal");

    // Shift+Tab from first wraps back to last focusable control inside the dialog
    await browser.keyboard.press("Shift+Tab");
    const wrappedLast = await browser.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    expect(wrappedLast).toContain("View on StellarExpert");

    // Escape closes dialog, removes inert, and restores focus to Receive button
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("heading", "Receive tokens")).not.toBeVisible();

    const afterEscape = await browser.evaluate(() => {
      const anyInert = Array.from(document.body.children).some(
        (el) => (el as HTMLElement).inert || el.getAttribute("aria-hidden") === "true",
      );
      return {
        anyInert,
        activeTag: document.activeElement?.tagName ?? "",
        activeText: document.activeElement?.textContent?.trim() ?? "",
      };
    });
    expect(afterEscape).toEqual({
      anyInert: false,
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

  test("TokenDetailSheet traps keyboard focus, marks background inert, and restores focus to token card", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: true });

    const tokenCardTestId = `balance-card-${NATIVE_XLM_SAC_TESTNET}`;
    await screen.getByTestId(tokenCardTestId).tap();
    await expect(screen.getByTestId("token-detail-sheet")).toBeVisible();

    const sheetState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[data-testid="token-detail-sheet"]');
      const portal = document.querySelector<HTMLElement>('[data-turq-dialog-portal="true"]');
      const siblings = Array.from(document.body.children).filter(
        (el) => el !== portal && !["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(el.tagName),
      );
      return {
        role: dialog?.getAttribute("role") ?? null,
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        activeInside: Boolean(dialog?.contains(document.activeElement)),
        allSiblingsInert:
          siblings.length > 0 &&
          siblings.every(
            (el) => (el as HTMLElement).inert && el.getAttribute("aria-hidden") === "true",
          ),
      };
    });

    expect(sheetState).toEqual({
      role: "dialog",
      ariaModal: "true",
      ariaLabelledBy: "token-detail-title",
      activeInside: true,
      allSiblingsInert: true,
    });

    // Tab moves to close button; Shift+Tab wraps to last control inside the sheet
    await browser.keyboard.press("Tab");
    const firstBtnLabel = await browser.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    expect(firstBtnLabel).toBe("Close token details");

    await browser.keyboard.press("Shift+Tab");
    const wrappedInside = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[data-testid="token-detail-sheet"]');
      return Boolean(dialog?.contains(document.activeElement)) && document.activeElement !== dialog;
    });
    expect(wrappedInside).toBe(true);

    // Tab from last wraps back to Close token details
    await browser.keyboard.press("Tab");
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

  test("WalletTour stays non-modal, refocuses on step changes, and restores focus on Escape", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { startTour: true, fund: false });

    const tourCard = screen.getByTestId("wallet-tour-card");
    await tourCard.filter({ hasText: "Step 1 of 5" }).waitFor();

    const initialTourState = await browser.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[data-testid="wallet-tour-card"]');
      const anyInert = Array.from(document.body.children).some((el) => (el as HTMLElement).inert);
      return {
        role: dialog?.getAttribute("role") ?? null,
        ariaModal: dialog?.getAttribute("aria-modal") ?? null,
        ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
        ariaDescribedBy: dialog?.getAttribute("aria-describedby") ?? null,
        activeIsDialog: document.activeElement === dialog,
        anyInert,
      };
    });

    expect(initialTourState).toEqual({
      role: "dialog",
      ariaModal: "false",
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
