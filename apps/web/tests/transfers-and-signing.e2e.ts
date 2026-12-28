import { Keypair } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_SAC_TESTNET,
} from "../scripts/mock-stellar-testnet.mjs";
import {
  createWallet,
  describe,
  expect,
  navigatePrimary,
  openAccountMenu,
  test,
  unlockIfPrompted,
} from "./support/fixtures";

describe("transfers and full-view signing", { tags: ["transfers", "signing"] }, () => {
  test("opens the transfer form directly when deep-linking from the token detail sheet", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);

    await screen.getByTestId(`balance-card-${NATIVE_XLM_SAC_TESTNET}`).tap();
    await screen.getByTestId("token-detail-send-btn").tap();

    await expect(screen.getByTestId("send-step-form")).toBeVisible();
    await expect(screen.getByLabel("Amount (XLM)")).toBeVisible();
  });

  test("filters tokens in the send picker", async ({ app, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Send");
    await screen.getByTestId("send-step-select").waitFor();

    await screen.getByTestId("send-token-search").fill("usdc");

    await expect(screen.getByTestId(`select-token-${USDC_SAC_TESTNET}`)).toBeVisible();
    await expect(screen.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`)).toBeHidden();
  });

  test("applies the 25% preset and settles an ML-DSA-65 sponsored XLM transfer in full-view", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    const destG = Keypair.random().publicKey();
    await navigatePrimary(screen, "Send");
    await screen.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`).tap();
    await screen.getByTestId("send-step-form").waitFor();

    await screen.getByTestId("amount-preset-25").tap();
    await screen.getByDisplayValue("25").waitFor();

    await screen.getByLabel("Recipient address").fill(destG);
    await screen.getByLabel("Amount (XLM)").fill("12.5");
    await screen.getByRole("button", "Review transfer").tap();

    const reviewScreen = screen.getByTestId("full-approval-screen");
    await reviewScreen.waitFor();
    await reviewScreen.getByText("View technical details", { exact: false }).tap();
    await reviewScreen.getByText(/CAP-0087.*ML-DSA-65/i).waitFor();
    await screen.getByTestId("approval-confirm-btn").tap();
    await reviewScreen.waitFor({ state: "hidden" });

    const transferToast = screen
      .getByTestId("toast-success")
      .filter({ hasText: "Transaction completed on Stellar Testnet." });
    await transferToast.waitFor();
    await navigatePrimary(screen, "Wallet");

    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText("87.50");
    await expect(screen.getByText("Transfer sent!")).toHaveCount(0);
    await expect(transferToast.getByRole("link", "View receipt")).toHaveAttribute(
      "href",
      /https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}/,
    );
  });

  test("removes developer message signing tools from Settings", async ({ app, screen }) => {
    await createWallet(app, screen);
    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();

    await expect(screen.getByRole("heading", "Settings & Security")).toBeVisible();
    await expect(screen.getByText("Developer & message signing tools")).toHaveCount(0);
  });

  test("declines an external message signing request without signing", async ({ app, screen }) => {
    await createWallet(app, screen);
    const reqParam = Buffer.from(
      JSON.stringify({
        method: "turq:sign_message",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
        message: "Authenticate post-quantum session #9",
      }),
      "utf8",
    ).toString("base64url");

    await app.open(`/sign?request=${encodeURIComponent(reqParam)}`);
    await unlockIfPrompted(screen);
    await screen.getByRole("button", "Reject").tap();

    await expect(screen.getByTestId("turq-connect-rejected")).toContainText("Declined");
  });
});
