import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import { createWallet, describe, expect, test } from "./support/fixtures";

describe("stale ledger recovery", { tags: ["recovery"] }, () => {
  test("redeploys the smart account manually from the activation banner after a ledger reset", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    await services.turq.resetLedger();
    await screen.getByRole("button", "Refresh balances").tap();
    await screen.getByTestId("portfolio-deploy-banner").waitFor();

    await screen.getByTestId("portfolio-deploy-btn").tap();

    await expect(screen.getByTestId("portfolio-deploy-banner")).toBeHidden();
    await expect(
      screen
        .getByTestId("toast-success")
        .filter({ hasText: "Your wallet is now active on Stellar Testnet." }),
    ).toBeVisible();
  });

  test("self-heals an undeployed ledger automatically when clicking Free XLM", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    await services.turq.resetLedger();
    await screen.getByRole("button", "Refresh balances").tap();
    await screen.getByTestId("portfolio-deploy-banner").waitFor();

    await screen.getByRole("button", "Free XLM").tap();

    await expect(screen.getByTestId("portfolio-deploy-banner")).toBeHidden();
    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText(
      "100.00",
    );
  });

  test("hides on-chain sync checkbox on undeployed wallet, shows inline error box on server rejection, and restores checkbox after activation", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen, { fund: false });
    await services.turq.resetLedger();
    await screen.getByRole("button", "Refresh balances").tap();
    await screen.getByTestId("portfolio-deploy-banner").waitFor();

    await screen.getByTestId("account-menu-trigger").tap();
    await screen.getByTestId("account-menu-dropdown").waitFor();
    await screen.getByTestId("menu-emergency-pause").tap();

    const pauseScreen = screen.getByTestId("full-pause-screen");
    await pauseScreen.waitFor();
    await expect(pauseScreen.getByTestId("pause-undeployed-note")).toBeVisible();
    await expect(pauseScreen.getByRole("checkbox")).not.toBeVisible();

    // Confirming while undeployed skips on-chain sync and surfaces server rejection inline
    await screen.getByTestId("pause-confirm-btn").tap();
    await expect(pauseScreen.getByTestId("pause-error-box")).toBeVisible();
    await expect(pauseScreen.getByTestId("pause-retry-btn")).toBeVisible();

    // Close modal, activate wallet on-chain, then verify deployed pause & unpause succeed
    await pauseScreen.getByRole("button", "Cancel wallet pause").tap();
    await pauseScreen.waitFor({ state: "hidden" });
    await screen.getByTestId("portfolio-deploy-btn").tap();
    await expect(screen.getByTestId("portfolio-deploy-banner")).toBeHidden();

    await screen.getByTestId("account-menu-trigger").tap();
    await screen.getByTestId("account-menu-dropdown").waitFor();
    await screen.getByTestId("menu-emergency-pause").tap();
    await pauseScreen.waitFor();
    await expect(
      pauseScreen.getByLabel(
        "Also enforce this pause directly on the Stellar network (recommended).",
      ),
    ).toBeVisible();
    await screen.getByTestId("pause-confirm-btn").tap();
    await pauseScreen.waitFor({ state: "hidden" });

    const bannerUnpauseBtn = screen.getByRole("alert").getByRole("button", "Unpause wallet");
    await expect(bannerUnpauseBtn).toBeVisible();
    await bannerUnpauseBtn.tap();
    await pauseScreen.waitFor();
    await expect(pauseScreen.getByRole("button", "Cancel wallet unpause")).toBeVisible();
    await expect(
      pauseScreen.getByLabel("Also unpause directly on the Stellar network (recommended)."),
    ).toBeVisible();
    await screen.getByTestId("pause-confirm-btn").tap();
    await pauseScreen.waitFor({ state: "hidden" });
    await expect(bannerUnpauseBtn).not.toBeVisible();
  });
});
