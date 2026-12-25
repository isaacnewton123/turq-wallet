import {
  createWallet,
  describe,
  expect,
  navigatePrimary,
  test,
  unlockIfPrompted,
} from "./support/fixtures";

describe("explore dapps and turq connect", { tags: ["explore", "connect"] }, () => {
  test("deposits XLM into the TurqPulse savings vault", async ({ app, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Explore");
    await screen.getByTestId("turq-pulse-console").waitFor();

    await screen.getByLabel("Save XLM to vault").fill("10");
    await screen.getByRole("button", "Save to vault").tap();
    await screen.getByRole("dialog").waitFor();
    await screen.getByTestId("approval-confirm-btn").tap();
    await screen.getByRole("dialog").waitFor({ state: "hidden" });

    await expect(screen.getByTestId("pulse-vault-balance")).toHaveText("10.00 XLM");
  });

  test("records a post-quantum attestation note on TurqPulse", async ({ app, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Explore");
    await screen.getByTestId("turq-pulse-console").waitFor();

    await screen.getByLabel("Record permanent note").fill("Audit-2026-Release");
    await screen.getByLabel("Short note").fill("Verified PQ build");
    await screen.getByRole("button", "Save note on Stellar").tap();
    await screen.getByRole("dialog").waitFor();
    await screen.getByTestId("approval-confirm-btn").tap();
    await screen.getByRole("dialog").waitFor({ state: "hidden" });

    await expect(screen.getByTestId("pulse-attestation-readout")).toContainText("Verified PQ build");
  });

  test("approves an extensionless Turq Connect message request", async ({ app, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Explore");
    await screen.getByText("Developer & custom contract tools", { exact: false }).tap();

    await screen.getByRole("link", "Try Turq Connect").tap();
    await screen.getByTestId("turq-connect-approve-btn").waitFor();
    await screen.getByTestId("turq-connect-approve-btn").tap();

    await expect(screen.getByTestId("turq-connect-result")).toContainText("Approved & Signed");
  });

  test("blocks unsafe javascript callback URLs on Turq Connect deep links", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);
    const reqParam = Buffer.from(
      JSON.stringify({ method: "turq:sign_message", message: "test" }),
      "utf8",
    ).toString("base64url");

    await app.open(
      `/sign?request=${encodeURIComponent(reqParam)}&callback=${encodeURIComponent("javascript:alert(1)")}`,
    );
    await unlockIfPrompted(screen);

    await expect(screen.getByTestId("blocked-callback-alert")).toBeVisible();
    await expect(screen.getByTestId("turq-connect-approve-btn")).toBeDisabled();
    await expect
      .poll(() =>
        browser.evaluate(() => {
          const btn = document.querySelector('[data-testid="turq-connect-approve-btn"]');
          return btn ? getComputedStyle(btn).cursor : "";
        }),
      )
      .toBe("not-allowed");
  });
});
