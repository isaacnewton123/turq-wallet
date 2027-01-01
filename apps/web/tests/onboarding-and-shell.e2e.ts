import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import {
  credentials,
  createWallet,
  describe,
  expect,
  navigatePrimary,
  openAccountMenu,
  test,
} from "./support/fixtures";

describe("wallet onboarding and shell", { tags: ["onboarding", "shell"] }, () => {
  test("funds a new wallet from the faucet and shows a fixed receipt toast", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen, { fund: false });

    await screen.getByRole("button", "Free XLM").tap();

    const faucetToast = screen
      .getByTestId("toast-success")
      .filter({ hasText: "Added 100.00 Testnet XLM" });
    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText(
      "100.00",
    );
    await expect(faucetToast).toBeVisible();
    await expect(faucetToast.getByRole("link", "View receipt")).toHaveAttribute(
      "href",
      /https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}/,
    );
    await expect
      .poll(() =>
        browser.evaluate(() => {
          const el = document.querySelector('[data-testid="toast-viewport"]');
          return el ? getComputedStyle(el).position : "";
        }),
      )
      .toBe("fixed");
  });

  test("advances through steps in the interactive welcome tour", async ({ app, screen }) => {
    await createWallet(app, screen, { startTour: true });
    const tourCard = screen.getByTestId("wallet-tour-card");
    await tourCard.filter({ hasText: "Step 1 of 5" }).waitFor();

    await tourCard.getByRole("button", "Next").tap();

    await expect(tourCard).toContainText("Step 2 of 5");
  });

  test("uses flat system-default surfaces and pointer cursors by default", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);

    const osPrefersDark = await browser.evaluate(
      () => window.matchMedia("(prefers-color-scheme: dark)").matches,
    );
    await expect(browser.locator("html")).not.toHaveAttribute("class", /\bdark\b/);
    const activeLogoTestId = osPrefersDark ? "brand-logo-img-dark" : "brand-logo-img-light";
    const hiddenLogoTestId = osPrefersDark ? "brand-logo-img-light" : "brand-logo-img-dark";
    await expect(screen.getByTestId(activeLogoTestId)).toBeVisible();
    await expect(screen.getByTestId(activeLogoTestId)).toHaveAttribute(
      "src",
      osPrefersDark ? /dark-mode-logo\.png/ : /light-mode-logo\.png/,
    );
    await expect(screen.getByTestId(hiddenLogoTestId)).toBeHidden();
    await expect
      .poll(() =>
        browser.evaluate(() => {
          const header = document.querySelector("header");
          const rootDiv = header?.parentElement;
          const sendLink = document.querySelector('a[data-tour="action-send"]');
          const faucetBtn = document.querySelector('button[data-tour="action-faucet"]');
          const tokenRow = document.querySelector('[data-testid^="balance-card-"]');
          const meta = document.querySelector('meta[name="color-scheme"]');
          return {
            metaContent: meta?.getAttribute("content") ?? "",
            colorScheme: getComputedStyle(document.documentElement).colorScheme,
            bodyBg: getComputedStyle(document.body).backgroundColor,
            rootBgImage: rootDiv ? getComputedStyle(rootDiv).backgroundImage : "",
            headerBackdrop: header ? getComputedStyle(header).backdropFilter : "",
            sendCursor: sendLink ? getComputedStyle(sendLink).cursor : "",
            faucetCursor: faucetBtn ? getComputedStyle(faucetBtn).cursor : "",
            tokenRowCursor: tokenRow ? getComputedStyle(tokenRow).cursor : "",
          };
        }),
      )
      .toEqual({
        metaContent: "light dark",
        colorScheme: "light dark",
        bodyBg: osPrefersDark ? "rgb(0, 0, 0)" : "rgb(245, 247, 250)",
        rootBgImage: "none",
        headerBackdrop: "none",
        sendCursor: "pointer",
        faucetCursor: "pointer",
        tokenRowCursor: "pointer",
      });
  });

  test("selects System, Light, and Dark explicitly via account menu and settings", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);
    const osPrefersDark = await browser.evaluate(
      () => window.matchMedia("(prefers-color-scheme: dark)").matches,
    );
    const opposite = osPrefersDark ? "light" : "dark";

    await openAccountMenu(screen);
    await screen.getByTestId(`menu-theme-option-${opposite}`).tap();

    const oppositeLogoTestId = opposite === "dark" ? "brand-logo-img-dark" : "brand-logo-img-light";
    const previousLogoTestId = opposite === "dark" ? "brand-logo-img-light" : "brand-logo-img-dark";
    await expect(screen.getByTestId(oppositeLogoTestId)).toBeVisible();
    await expect(screen.getByTestId(oppositeLogoTestId)).toHaveAttribute(
      "src",
      opposite === "dark" ? /dark-mode-logo\.png/ : /light-mode-logo\.png/,
    );
    await expect(screen.getByTestId(previousLogoTestId)).toBeHidden();
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          metaContent:
            document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          stored: localStorage.getItem("turq_theme"),
          bodyBg: getComputedStyle(document.body).backgroundColor,
        })),
      )
      .toEqual({
        metaContent: opposite,
        colorScheme: opposite,
        stored: opposite,
        bodyBg: opposite === "dark" ? "rgb(0, 0, 0)" : "rgb(245, 247, 250)",
      });

    // Selecting System reverts to system default and clears localStorage
    await screen.getByTestId("menu-theme-option-system").tap();
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          metaContent:
            document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          stored: localStorage.getItem("turq_theme"),
        })),
      )
      .toEqual({
        metaContent: "light dark",
        colorScheme: "light dark",
        stored: null,
      });

    // Settings 3-state selector switches explicitly between Dark, Light, and System
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByRole("heading", "Settings & Security").waitFor();

    await screen.getByTestId("theme-option-dark").tap();
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          metaContent:
            document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          bodyBg: getComputedStyle(document.body).backgroundColor,
        })),
      )
      .toEqual({
        metaContent: "dark",
        colorScheme: "dark",
        bodyBg: "rgb(0, 0, 0)",
      });

    await screen.getByTestId("theme-option-light").tap();
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          metaContent:
            document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          bodyBg: getComputedStyle(document.body).backgroundColor,
        })),
      )
      .toEqual({
        metaContent: "light",
        colorScheme: "light",
        bodyBg: "rgb(245, 247, 250)",
      });

    await screen.getByTestId("theme-option-system").tap();
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          metaContent:
            document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          stored: localStorage.getItem("turq_theme"),
        })),
      )
      .toEqual({
        metaContent: "light dark",
        colorScheme: "light dark",
        stored: null,
      });
  });

  test("displays the smart account QR code and address in the receive modal from the account menu", async ({
    app,
    browser,
    screen,
  }) => {
    const { cAddress } = await createWallet(app, screen);

    await openAccountMenu(screen);
    await screen.getByTestId("menu-receive-qr").tap();

    await expect(screen.getByRole("heading", "Receive tokens")).toBeVisible();
    const qrContainer = browser.locator('[data-testid="receive-qr-svg"]');
    await expect(qrContainer).toHaveAttribute("role", "img");
    await expect(qrContainer).toHaveAttribute(
      "aria-label",
      "QR code for your Stellar receive address",
    );
    await expect(browser.locator('[data-testid="receive-qr-svg"] svg')).toBeVisible();
    await expect(browser.locator('[data-testid="receive-qr-svg"] svg')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(screen.getByTestId("receive-address-text")).toHaveText(cAddress);
  });

  test("exposes accessible settings heading hierarchy, public-key disclosure state, and theme toggle state", async ({
    app,
    browser,
    screen,
  }) => {
    await app.open("/");
    await screen.getByRole("heading", /Your quantum-safe Stellar wallet/i).waitFor();

    await screen.getByTestId("theme-toggle-dark").tap();
    await expect
      .poll(() =>
        browser.evaluate(
          () => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
        ),
      )
      .toBe("dark");
    await screen.getByTestId("theme-toggle-light").tap();
    await expect
      .poll(() =>
        browser.evaluate(
          () => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
        ),
      )
      .toBe("light");
    await screen.getByTestId("theme-toggle-system").tap();
    await expect
      .poll(() =>
        browser.evaluate(
          () => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "",
        ),
      )
      .toBe("light dark");

    await createWallet(app, screen, { fund: false });

    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByRole("heading", "Settings & Security").waitFor();

    const headingInfo = await browser.evaluate(() => {
      const headings = Array.from(
        document.querySelectorAll("main h1, main h2, main h3, main h4, main h5, main h6"),
      ).filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      return headings.map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: el.textContent?.trim() ?? "",
      }));
    });
    expect(headingInfo[0]?.tag).toBe("h1");
    expect(headingInfo[1]?.tag).toBe("h2");
    expect(headingInfo.slice(1).filter((h) => h.tag !== "h2" && h.tag !== "h3")).toEqual([]);
    expect(headingInfo.some((h) => h.tag === "h2" && h.text === "Emergency pause")).toBe(true);

    await screen.getByText("Advanced cryptography & key settings").tap();
    await expect(browser.locator("h3#settings-rotate-signer-heading")).toBeVisible();
    const pkDetails = browser.locator("details:has(> #full-public-key-hex)");
    const pkToggle = screen.getByText("View full 1,952-byte public key hex");
    await expect(pkDetails).not.toHaveAttribute("open", "");
    await expect(browser.locator("#full-public-key-hex")).toBeHidden();
    await pkToggle.tap();
    await expect(pkDetails).toHaveAttribute("open", "");
    await expect(browser.locator("#full-public-key-hex")).toBeVisible();
  });

  test("opens the token detail sheet with balance and contract address", async ({
    app,
    screen,
  }) => {
    await createWallet(app, screen);

    await screen.getByTestId(`balance-card-${NATIVE_XLM_SAC_TESTNET}`).tap();

    await expect(screen.getByTestId("token-detail-sheet")).toBeVisible();
    await expect(screen.getByTestId("token-detail-balance")).toContainText("100.00");
    const techDetails = screen.getByTestId("token-detail-tech-details");
    await expect(techDetails).not.toHaveAttribute("open", "");
    await expect(screen.getByTestId("token-detail-contract-address")).toBeHidden();
    await techDetails.getByText("Technical details").tap();
    await expect(techDetails).toHaveAttribute("open", "");
    await expect(screen.getByTestId("token-detail-contract-address")).toBeVisible();
    await expect(screen.getByTestId("token-detail-contract-address")).toHaveText(
      NATIVE_XLM_SAC_TESTNET,
    );
  });

  test("renders the 4-tab mobile navigation dock and switches to top segmented nav at md tablet width", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);

    await browser.setViewport({ width: 390, height: 844 });

    const mobileNav = screen.getByRole("navigation", "Mobile wallet navigation");
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.getByRole("link", "Apps")).toBeVisible();
    await expect(mobileNav.getByRole("link", "Assistants")).toBeVisible();
    await expect
      .poll(() =>
        browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      )
      .toBe(true);

    await browser.setViewport({ width: 768, height: 900 });
    await expect(screen.getByRole("navigation", "Primary wallet navigation")).toBeVisible();
    await expect(mobileNav).toBeHidden();
  });

  test("deterministically restores the same smart account and balance after wiping the vault", async ({
    app,
    screen,
  }) => {
    const { cAddress, phrase } = await createWallet(app, screen);
    const restoredPassword = credentials.user("restoredVault").password;

    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByRole("button", "Remove wallet").tap();
    await screen.getByLabel("I have my 24-word recovery phrase", { exact: false }).check();
    await screen.getByTestId("confirm-wipe-vault-btn").tap();

    await screen.getByRole("heading", /Your quantum-safe Stellar wallet/i).waitFor();
    await screen.getByRole("button", "I already have a recovery phrase").tap();
    await screen.getByRole("heading", "Import your wallet").waitFor();
    await screen.getByLabel("24-word recovery phrase").fill(phrase);
    await screen.getByText("Valid 24-word recovery phrase", { exact: false }).waitFor();
    await screen.getByRole("button", "Continue").tap();

    await screen.getByRole("heading", "Create a password for this device").waitFor();
    await screen.getByLabel("Password").fill(restoredPassword);
    await screen.getByLabel("Confirm password").fill(restoredPassword);
    await screen.getByRole("button", "Import wallet").tap();

    await screen.getByRole("heading", "Wallet restored").waitFor();
    const readyAddress = screen.getByTestId("ready-c-address");
    await readyAddress.filter({ hasText: cAddress }).waitFor();
    await screen.getByTestId("open-wallet-btn").tap();
    await screen.getByRole("heading", "Settings & Security").waitFor();
    await navigatePrimary(screen, "Wallet");

    await expect(screen.getByTestId(`balance-value-${NATIVE_XLM_SAC_TESTNET}`)).toHaveText(
      "100.00",
    );

    // Verify activity history is sourced from the blockchain/server and survives a full vault wipe.
    await screen.getByRole("tab", /^Activity/).tap();
    await expect(screen.getByTestId("activity-row").first()).toContainText(
      /Added 100 free test XLM/i,
    );
  });

  test("serves per-request nonce CSP, security headers, and popup-safe COOP across wallet routes", async ({
    app,
    browser,
  }) => {
    await app.open("/");
    const origin = await browser.evaluate(() => window.location.origin);

    const [firstRes, secondRes, connectRes, signRes] = await Promise.all([
      fetch(`${origin}/`),
      fetch(`${origin}/`),
      fetch(`${origin}/connect`),
      fetch(`${origin}/sign`),
    ]);

    const firstCsp = firstRes.headers.get("content-security-policy") ?? "";
    const secondCsp = secondRes.headers.get("content-security-policy") ?? "";
    const firstNonce = /'nonce-([^']+)'/.exec(firstCsp)?.[1];
    const secondNonce = /'nonce-([^']+)'/.exec(secondCsp)?.[1];
    const firstHtml = await firstRes.text();

    expect(firstNonce).toBeTruthy();
    expect(secondNonce).toBeTruthy();
    expect(firstNonce).not.toBe(secondNonce);
    expect(firstHtml).toContain(`nonce="${firstNonce}"`);

    expect(firstCsp).toContain("'strict-dynamic'");
    expect(firstCsp).toContain("'wasm-unsafe-eval'");
    expect(firstCsp).toContain("object-src 'none'");
    expect(firstCsp).toContain("base-uri 'none'");
    expect(firstCsp).toContain("frame-ancestors 'none'");
    expect(firstCsp).toContain("form-action 'self'");
    expect(firstCsp).toContain("worker-src 'self'");

    expect(firstRes.headers.get("content-security-policy-report-only")).toContain(
      "require-trusted-types-for 'script'",
    );
    expect(firstRes.headers.get("reporting-endpoints")).toContain("csp-endpoint=");
    expect(firstRes.headers.get("strict-transport-security")).toMatch(/^max-age=\d+/);
    expect(firstRes.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(firstRes.headers.get("permissions-policy")).toBe(
      "camera=(), geolocation=(), microphone=()",
    );
    expect(firstRes.headers.get("x-frame-options")).toBe("DENY");
    expect(firstRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(firstRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(firstRes.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");

    expect(connectRes.headers.get("cross-origin-opener-policy")).toBeNull();
    expect(signRes.headers.get("cross-origin-opener-policy")).toBeNull();
  });
});
