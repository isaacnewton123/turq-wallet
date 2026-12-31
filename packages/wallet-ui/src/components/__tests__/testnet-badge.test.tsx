import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TESTNET_BADGE_DESCRIPTION, TESTNET_BADGE_TITLE, TestnetBadge } from "../testnet-badge";
import { findElement, findElements, setupFakeDom, type FakeElement } from "../../testing/dom-shim";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../..");

describe("TestnetBadge", () => {
  let cleanupDom: (() => void) | null = null;

  afterEach(() => {
    cleanupDom?.();
    cleanupDom = null;
    vi.restoreAllMocks();
  });

  it("renders a button without role=status wired to a native popover=auto disclosure panel", () => {
    const html = renderToStaticMarkup(
      React.createElement(TestnetBadge, { "data-testid": "portfolio-testnet-badge" }),
    );

    expect(html).not.toContain('role="status"');
    expect(html).toContain('data-testid="portfolio-testnet-badge"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('popover="auto"');
    expect(html).toContain("turq-disclosure-popover");
    expect(html).toContain(TESTNET_BADGE_TITLE);
    expect(html).toContain(TESTNET_BADGE_DESCRIPTION);

    const targetMatch = html.match(/popovertarget="([^"]+)"/i);
    const controlsMatch = html.match(/aria-controls="([^"]+)"/);
    const popoverIdMatch = html.match(/id="([^"]+)"[^>]*popover="auto"/);

    expect(targetMatch).not.toBeNull();
    expect(controlsMatch?.[1]).toBe(targetMatch?.[1]);
    expect(popoverIdMatch?.[1]).toBe(targetMatch?.[1]);
  });

  it("generates unique per-instance IDs and anchor names when multiple badges render together", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(TestnetBadge, { "data-testid": "badge-one" }),
        React.createElement(TestnetBadge, { "data-testid": "badge-two", tone: "accent" }),
      ),
    );

    const popoverTargets = [...html.matchAll(/popovertarget="([^"]+)"/gi)].map((m) => m[1]);
    expect(popoverTargets).toHaveLength(2);
    expect(popoverTargets[0]).not.toBe(popoverTargets[1]);

    const anchorNames = [...html.matchAll(/anchor-name:([^;"]+)/g)].map((m) => m[1]);
    const positionAnchors = [...html.matchAll(/position-anchor:([^;"]+)/g)].map((m) => m[1]);
    expect(anchorNames).toHaveLength(2);
    expect(positionAnchors).toEqual(anchorNames);
    expect(anchorNames[0]).not.toBe(anchorNames[1]);
  });

  it("syncs aria-expanded on native toggle events and restores focus on close", async () => {
    const dom = setupFakeDom();
    cleanupDom = dom.cleanup;

    const root: Root = createRoot(dom.container as unknown as Element);

    await act(async () => {
      root.render(
        React.createElement(
          "div",
          null,
          React.createElement(TestnetBadge, { "data-testid": "first-badge" }),
          React.createElement(TestnetBadge, { "data-testid": "second-badge" }),
        ),
      );
    });

    const firstTrigger = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "first-badge",
    );
    const firstPopover = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "first-badge-popover",
    );
    const secondTrigger = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "second-badge",
    );

    expect(firstTrigger).not.toBeNull();
    expect(firstPopover).not.toBeNull();
    expect(secondTrigger).not.toBeNull();
    expect(firstTrigger?.getAttribute("aria-expanded")).toBe("false");
    expect(secondTrigger?.getAttribute("aria-expanded")).toBe("false");

    const focusSpy = vi.spyOn(firstTrigger!, "focus");

    await act(async () => {
      firstPopover?.dispatchEvent({
        type: "toggle",
        newState: "open",
      } as unknown as Parameters<FakeElement["dispatchEvent"]>[0]);
    });

    expect(firstTrigger?.getAttribute("aria-expanded")).toBe("true");
    expect(secondTrigger?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      firstPopover?.dispatchEvent({
        type: "toggle",
        newState: "closed",
      } as unknown as Parameters<FakeElement["dispatchEvent"]>[0]);
    });

    expect(firstTrigger?.getAttribute("aria-expanded")).toBe("false");
    expect(focusSpy).toHaveBeenCalledTimes(1);

    const statusNodes = findElements(
      dom.container,
      (el: FakeElement) => el.getAttribute("role") === "status",
    );
    expect(statusNodes).toHaveLength(0);

    await act(async () => {
      root.unmount();
    });
  });

  it("includes testnet-badge.tsx in apps/pulse Tailwind @source directives", () => {
    const pulseCss = fs.readFileSync(path.join(REPO_ROOT, "apps/pulse/src/index.css"), "utf8");
    expect(pulseCss).toContain(
      '@source "../../../packages/wallet-ui/src/components/testnet-badge.tsx";',
    );
  });

  it("adopts TestnetBadge and plain-language safety copy across wallet-ui views", () => {
    const portfolioSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/views/portfolio-view.tsx"),
      "utf8",
    );
    expect(portfolioSrc).toContain("<TestnetBadge");
    expect(portfolioSrc).not.toContain('role="status"');

    const exploreSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/views/explore-view.tsx"),
      "utf8",
    );
    expect(exploreSrc).toContain("<TestnetBadge");

    const tokenDetailSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/token-detail-sheet.tsx"),
      "utf8",
    );
    expect(tokenDetailSrc).toContain("<TestnetBadge");
    expect(tokenDetailSrc).toContain("initialFocusRef={closeButtonRef}");

    const receiveSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/receive-modal.tsx"),
      "utf8",
    );
    expect(receiveSrc).toContain("Test tokens only. Do not send real XLM or USDC to this address.");
    expect(receiveSrc).toContain('text-[#070B0E]">Generating QR…');
    expect(receiveSrc).not.toContain('text-muted">Generating QR…');

    const accountMenuSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/account-menu.tsx"),
      "utf8",
    );
    expect(accountMenuSrc).toContain("<TestnetBadge");
    expect(accountMenuSrc).toContain("Safety Check &amp; Upgrade");

    const onboardingSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/onboarding-studio.tsx"),
      "utf8",
    );
    expect(onboardingSrc).not.toContain("Testnet fees are sponsored.");
    expect(onboardingSrc).toContain("free test tokens with no network");
    expect(onboardingSrc).toContain("free Testnet XLM practice tokens");

    const tourSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/wallet-ui/src/components/wallet-tour.tsx"),
      "utf8",
    );
    expect(tourSrc).not.toContain("sponsored");
    expect(tourSrc).toContain("free practice XLM");
    expect(tourSrc).toContain("no network fees on Testnet");
  });
});
