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
} from "./support/fixtures";

describe("transfers and message signing", { tags: ["transfers", "signing"] }, () => {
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

  test("applies the 25% preset and settles an ML-DSA-65 sponsored XLM transfer", async ({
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

    const dialog = screen.getByRole("dialog");
    await dialog.waitFor();
    await dialog.getByText("View technical details", { exact: false }).tap();
    await dialog.getByText(/CAP-0087.*ML-DSA-65/i).waitFor();
    await screen.getByTestId("approval-confirm-btn").tap();
    await dialog.waitFor({ state: "hidden" });

    const transferToast = screen
      .getByTestId("toast-success")
      .filter({ hasText: "Transaction completed on Stellar Testnet." });
    await transferToast.waitFor();
    await navigatePrimary(screen, "Wallet");

    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText("87.50");
    await expect(screen.getByText("Transfer sent!")).toHaveCount(0);
    await expect(transferToast.getByRole("link", "View receipt")).toHaveAttribute(
      "href",
      /txHash=[0-9a-f]{64}&network=testnet/,
    );
  });

  test("signs an off-chain message and verifies the ML-DSA-65 signature", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByText("Developer & message signing tools", { exact: false }).tap();

    await screen.getByLabel("Message to sign").fill("Authenticate post-quantum session #9");
    await screen.getByRole("button", "Sign message").tap();
    await screen.getByTestId("signed-message-bundle").waitFor();
    await screen.getByRole("button", "Verify signature").tap();

    await expect(screen.getByTestId("signed-message-bundle")).toBeVisible();
    await expect(screen.getByTestId("verify-message-result")).toContainText("Verified");
  });

  test("rejects a tampered message payload during signature verification", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByText("Developer & message signing tools", { exact: false }).tap();

    await screen.getByLabel("Message to sign").fill("Authenticate post-quantum session #9");
    await screen.getByRole("button", "Sign message").tap();
    await screen.getByTestId("signed-message-bundle").waitFor();

    await screen.getByLabel("Message").fill("Tampered message payload");
    await screen.getByRole("button", "Verify signature").tap();

    await expect(screen.getByTestId("verify-message-result")).toContainText("Invalid signature");
  });
});
