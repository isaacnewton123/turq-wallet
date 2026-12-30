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

  test("ignores non-opener postMessage hijack attempts on /sign and replies only to window.opener", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);
    const [openerTab] = browser.tabs();

    const popupTab = await browser.waitForPopup(async () => {
      await browser.evaluate(() => {
        const w = window as unknown as {
          __openerReplies?: unknown[];
          __popupHandle?: Window | null;
        };
        w.__openerReplies = [];
        window.addEventListener("message", (event) => {
          if (event.data && typeof event.data === "object" && "jsonrpc" in event.data) {
            w.__openerReplies?.push(event.data);
          }
        });
        const payload = {
          rpcId: "legit-sign-1",
          method: "turq:sign_message",
          origin: window.location.origin,
          appName: "TurqPulse",
          summary: "Legitimate request",
          message: "INITIAL_INERT_MARKER",
        };
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        let binary = "";
        for (const b of bytes) binary += String.fromCharCode(b);
        const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
        w.__popupHandle = window.open(
          `/sign?request=${encodeURIComponent(encoded)}`,
          "turq-wallet-popup",
          "width=460,height=720",
        );
        return Boolean(w.__popupHandle);
      });
    });

    await unlockIfPrompted(screen);
    await expect(screen.getByText("INITIAL_INERT_MARKER")).toBeVisible();

    // Non-opener tab obtains a handle to the named popup and attempts to swap the pending request
    const attackerTab = await browser.newTab();
    await browser.goto("/explore");
    await browser.evaluate(() => {
      const w = window as unknown as { __attackerReplies?: unknown[] };
      w.__attackerReplies = [];
      window.addEventListener("message", (event) => {
        if (event.data && typeof event.data === "object" && "jsonrpc" in event.data) {
          w.__attackerReplies?.push(event.data);
        }
      });
      const popup = window.open("", "turq-wallet-popup");
      popup?.postMessage(
        {
          jsonrpc: "2.0",
          id: "swap-test-1",
          method: "turq:sign_message",
          params: {
            appName: "TurqPulse",
            summary: "Benign test prompt",
            message: "SWAPPED_INERT_MARKER",
          },
        },
        window.location.origin,
      );
      return Boolean(popup);
    });

    await popupTab.activate();
    await expect(screen.getByText("INITIAL_INERT_MARKER")).toBeVisible();
    await expect(screen.getByText("SWAPPED_INERT_MARKER")).toHaveCount(0);

    await screen.getByTestId("turq-connect-approve-btn").tap();

    await attackerTab.activate();
    const attackerCount = await browser.evaluate(
      () =>
        ((window as unknown as { __attackerReplies?: unknown[] }).__attackerReplies ?? []).length,
    );
    expect(attackerCount).toBe(0);

    await openerTab.activate();
    await expect
      .poll(() =>
        browser.evaluate(() => {
          const replies =
            (window as unknown as { __openerReplies?: Array<{ id?: string; result?: unknown }> })
              .__openerReplies ?? [];
          return replies.find((r) => r.id === "legit-sign-1")?.id ?? "";
        }),
      )
      .toBe("legit-sign-1");
  });

  test("locks the active request and ignores a second postMessage overwrite in /sign and /connect", async ({
    app,
    browser,
    screen,
  }) => {
    await createWallet(app, screen);
    const [openerTab] = browser.tabs();

    // 1. Verify /sign locks after the first opener postMessage
    const signPopup = await browser.waitForPopup(async () => {
      await browser.evaluate(() => {
        const w = window as unknown as { __signPopup?: Window | null };
        w.__signPopup = window.open("/sign", "turq-wallet-popup-lock-sign", "width=460,height=720");
        return Boolean(w.__signPopup);
      });
    });

    await unlockIfPrompted(screen);
    await expect(screen.getByTestId("connect-waiting-state")).toBeVisible();

    await openerTab.activate();
    await browser.evaluate(() => {
      const w = window as unknown as { __signPopup?: Window | null };
      w.__signPopup?.postMessage(
        {
          jsonrpc: "2.0",
          id: "lock-sign-1",
          method: "turq:sign_message",
          params: { appName: "TurqPulse", message: "INITIAL_LOCKED_SIGN_MARKER" },
        },
        window.location.origin,
      );
      return true;
    });

    await signPopup.activate();
    await expect(screen.getByText("INITIAL_LOCKED_SIGN_MARKER")).toBeVisible();

    await openerTab.activate();
    await browser.evaluate(() => {
      const w = window as unknown as { __signPopup?: Window | null };
      w.__signPopup?.postMessage(
        {
          jsonrpc: "2.0",
          id: "lock-sign-2",
          method: "turq:sign_message",
          params: { appName: "TurqPulse", message: "OVERWRITTEN_SIGN_MARKER" },
        },
        window.location.origin,
      );
      return true;
    });

    await signPopup.activate();
    await expect(screen.getByText("INITIAL_LOCKED_SIGN_MARKER")).toBeVisible();
    await expect(screen.getByText("OVERWRITTEN_SIGN_MARKER")).toHaveCount(0);
    await signPopup.close();

    // 2. Verify /connect locks after the first opener postMessage
    await openerTab.activate();
    const connectPopup = await browser.waitForPopup(async () => {
      await browser.evaluate(() => {
        const w = window as unknown as { __connectPopup?: Window | null };
        w.__connectPopup = window.open(
          "/connect",
          "turq-wallet-popup-lock-connect",
          "width=460,height=720",
        );
        return Boolean(w.__connectPopup);
      });
    });

    await unlockIfPrompted(screen);
    await expect(screen.getByTestId("connect-waiting-state")).toBeVisible();

    await openerTab.activate();
    await browser.evaluate(() => {
      const w = window as unknown as { __connectPopup?: Window | null };
      w.__connectPopup?.postMessage(
        {
          jsonrpc: "2.0",
          id: "lock-connect-1",
          method: "turq:connect",
          params: { appName: "FirstLockedApp" },
        },
        window.location.origin,
      );
      return true;
    });

    await connectPopup.activate();
    await expect(screen.getByText("Connect wallet to FirstLockedApp")).toBeVisible();

    await openerTab.activate();
    await browser.evaluate(() => {
      const w = window as unknown as { __connectPopup?: Window | null };
      w.__connectPopup?.postMessage(
        {
          jsonrpc: "2.0",
          id: "lock-connect-2",
          method: "turq:sign_message",
          params: { appName: "EvilApp", message: "OVERWRITTEN_CONNECT_MARKER" },
        },
        window.location.origin,
      );
      return true;
    });

    await connectPopup.activate();
    await expect(screen.getByText("Connect wallet to FirstLockedApp")).toBeVisible();
    await expect(screen.getByText("OVERWRITTEN_CONNECT_MARKER")).toHaveCount(0);
    await connectPopup.close();
  });
});
