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

  test("self-heals an undeployed ledger automatically when clicking Get free test XLM", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    await services.turq.resetLedger();
    await screen.getByRole("button", "Refresh balances").tap();
    await screen.getByTestId("portfolio-deploy-banner").waitFor();

    await screen.getByRole("button", "Get free test XLM").tap();

    await expect(screen.getByTestId("portfolio-deploy-banner")).toBeHidden();
    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText(
      "100.00",
    );
  });
});
