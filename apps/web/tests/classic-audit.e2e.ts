import { createWallet, describe, expect, navigatePrimary, test } from "./support/fixtures";

describe("classic account quantum audit", { tags: ["audit"] }, () => {
  test("rejects a non-G address input with an error toast", async ({ app, screen }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Upgrade");

    await screen.getByLabel("Classic Stellar address (G…)").fill("not-a-g-address");
    await screen.getByRole("button", "Check account").tap();

    await expect(
      screen
        .getByTestId("toast-error")
        .filter({ hasText: "Enter a classic Stellar address starting with G." }),
    ).toBeVisible();
    await expect(screen.getByTestId("audit-report-panel")).toBeHidden();
  });

  test("audits an exposed classic G address and exports non-custodial migration XDR and CLI", async ({
    app,
    screen,
    services,
  }) => {
    await createWallet(app, screen);
    await navigatePrimary(screen, "Upgrade");

    await screen.getByLabel("Classic Stellar address (G…)").fill(services.turq.exposedClassicG);
    await screen.getByRole("button", "Check account").tap();
    await screen.getByTestId("audit-report-panel").waitFor();
    await screen.getByText("Account security details", { exact: false }).tap();
    await screen.getByText("Advanced export", { exact: false }).tap();

    await expect(screen.getByTestId("audit-exposure-tier")).toContainText("Recommend upgrading");
    await expect(screen.getByTestId("audit-tech-details")).toContainText("EXPOSED_ACTIVE_ED25519");
    await expect(screen.getByTestId("audit-asset-CORP")).toContainText("Clawback enabled");
    await expect(screen.getByTestId("migration-unsigned-xdr")).not.toBeEmpty();
    await expect(screen.getByTestId("migration-cli-command")).toContainText(
      "stellar contract invoke",
    );
  });
});
