import {
  createWallet,
  describe,
  expect,
  navigatePrimary,
  test,
  unlockIfPrompted,
} from "./support/fixtures";

describe("explore dapps and external wallet requests", { tags: ["explore", "connect"] }, () => {
  test("features standalone TurqPulse card and hides developer tools from Explore", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Explore");
    await screen.getByTestId("turq-pulse-featured-card").waitFor();

    await expect(screen.getByTestId("launch-turq-pulse-link")).toHaveAttribute(
      "href",
      "https://pulse.turqwallet.xyz",
    );
    await expect(screen.getByText("Developer & custom contract tools")).toHaveCount(0);
    await expect(screen.getByText("Try Turq Connect")).toHaveCount(0);
  });

  test("shows a clean waiting state when /connect is opened without an external caller", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    await app.open("/connect");
    await unlockIfPrompted(screen);

    await expect(screen.getByTestId("connect-waiting-state")).toBeVisible();
    await expect(screen.getByText("Waiting for an app request")).toBeVisible();
    await expect(screen.getByText("External Stellar App")).toHaveCount(0);
  });

  test("approves an external sign request via the full-view confirmation screen", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    const reqParam = Buffer.from(
      JSON.stringify({
        method: "turq:sign_message",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
        message: "Verify ownership of Smart Account on TurqPulse",
      }),
      "utf8",
    ).toString("base64url");

    await app.open(`/sign?request=${encodeURIComponent(reqParam)}`);
    await unlockIfPrompted(screen);
    await screen.getByTestId("turq-connect-approve-btn").waitFor();
    await screen.getByTestId("turq-connect-approve-btn").tap();

    await expect(screen.getByTestId("turq-connect-result")).toContainText("Approved & Signed");
  });

  test("blocks unsafe javascript callback URLs on external sign deep links", async ({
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
