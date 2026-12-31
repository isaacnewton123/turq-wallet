import { createWallet, describe, expect, navigateToUpgrade, test } from "./support/fixtures";

describe("classic account quantum audit", { tags: ["audit"] }, () => {
  test("rejects a non-G address input with a persistent inline field error", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);
    await navigateToUpgrade(screen);

    const addressInput = screen.getByLabel("Classic Stellar address");
    await addressInput.fill("not-a-g-address");
    await screen.getByRole("button", "Check account").tap();

    await expect(
      screen.getByText("Enter a classic Stellar address starting with G."),
    ).toBeVisible();
    await expect(addressInput).toHaveAttribute("aria-invalid", "true");
    await expect(addressInput).toHaveAttribute("aria-describedby", "audit-g-input-error");
    await expect(screen.getByTestId("audit-report-panel")).toBeHidden();
  });

  test("audits an exposed classic G address and exports non-custodial migration XDR and CLI", async ({
    app,
    browser,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    await navigateToUpgrade(screen);

    await screen.getByLabel("Classic Stellar address").fill(services.turq.exposedClassicG);
    await screen.getByRole("button", "Check account").tap();
    await screen.getByTestId("audit-report-panel").waitFor();
    await screen.getByText("Account security details", { exact: false }).tap();
    await screen.getByText("Advanced export", { exact: false }).tap();

    await expect(screen.getByTestId("audit-exposure-tier")).toContainText("Recommend upgrading");
    await expect(screen.getByTestId("audit-recommended-action")).not.toContainText("CRITICAL:");
    await expect(screen.getByTestId("audit-recommended-action")).not.toContainText("Ed25519");
    await expect(screen.getByTestId("audit-tech-details")).toContainText("EXPOSED_ACTIVE_ED25519");
    await expect(screen.getByTestId("audit-tech-details")).toContainText("CLAWBACK_ENABLED");
    await expect(screen.getByTestId("audit-asset-CORP")).toContainText("Clawback enabled");
    await expect(screen.getByTestId("audit-asset-CORP")).not.toContainText("CLAWBACK_ENABLED");
    await expect(screen.getByTestId("copy-unsigned-transfer-button")).toContainText(
      "Copy unsigned transfer",
    );
    const stellarLabLink = screen.getByTestId("open-stellar-lab-link");
    await expect(stellarLabLink).toContainText("Open Stellar Lab");
    await expect(stellarLabLink).toHaveAttribute("target", "_blank");
    await expect(stellarLabLink).toHaveAttribute("rel", "noopener noreferrer");
    await expect(screen.getByTestId("migration-unsigned-xdr")).not.toBeEmpty();
    await expect(screen.getByTestId("migration-cli-command")).toContainText(
      "stellar contract invoke",
    );

    // Clearing amount and blurring shows inline validation error without false empty-funds fallback
    await screen.getByLabel("2. Amount to move to your Turq wallet").fill("");
    await browser.keyboard.press("Tab");
    await expect(screen.getByText("Enter an amount to move.")).toBeVisible();
    await expect(screen.getByTestId("migration-wizard")).not.toContainText(
      "No funds above the minimum",
    );
  });
});
