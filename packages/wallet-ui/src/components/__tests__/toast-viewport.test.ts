import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastMessage } from "@turq/wallet-core";
import {
  PlatformNavigationContext,
  type PlatformLinkProps,
  type PlatformNavigationAdapter,
} from "../../context/platform-adapter";
import { StatusBanner } from "../status-banner";
import {
  REPEAT_ANNOUNCE_DELAY_MS,
  ToastViewport,
  createToastLiveAnnouncer,
  type LiveRegionNode,
} from "../toast-viewport";

function makeToast(
  overrides: Partial<ToastMessage> & Pick<ToastMessage, "id" | "kind" | "text">,
): ToastMessage {
  return {
    durationMs: 4000,
    createdAt: 1000,
    ...overrides,
  };
}

describe("ToastViewport", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders a region landmark with pre-mounted polite and assertive sr-only live regions outside the manual popover when empty", () => {
    const html = renderToStaticMarkup(
      createElement(ToastViewport, { toasts: [], onDismiss: () => {} }),
    );

    const sectionMatch = html.match(
      /<section[^>]*popover="manual"[^>]*role="region"[^>]*data-testid="toast-viewport"[^>]*aria-label="Notifications"[^>]*>([\s\S]*?)<\/section>/,
    );
    expect(sectionMatch).not.toBeNull();
    expect(sectionMatch![1]).toBe("");
    expect(sectionMatch![1]).not.toContain('data-testid="toast-live-polite"');
    expect(sectionMatch![1]).not.toContain('data-testid="toast-live-assertive"');
    expect(html).not.toContain("z-[70]");
    expect(html).toMatch(
      /<div[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*data-testid="toast-live-polite"[^>]*class="sr-only"/,
    );
    expect(html).toMatch(
      /<div[^>]*role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"[^>]*data-testid="toast-live-assertive"[^>]*class="sr-only"/,
    );
  });

  it("omits live-region roles and aria-live attributes from individual toast cards and keeps live regions outside the popover", () => {
    const toasts: ToastMessage[] = [
      makeToast({ id: "t-err", kind: "error", text: "Transfer failed." }),
      makeToast({ id: "t-ok", kind: "success", text: "Wallet address copied." }),
      makeToast({ id: "t-info", kind: "info", text: "Session locked." }),
    ];

    const html = renderToStaticMarkup(
      createElement(ToastViewport, { toasts, onDismiss: () => {} }),
    );

    const sectionMatch = html.match(
      /<section[^>]*popover="manual"[^>]*data-testid="toast-viewport"[^>]*>([\s\S]*?)<\/section>/,
    );
    expect(sectionMatch).not.toBeNull();
    expect(sectionMatch![1]).not.toContain('data-testid="toast-live-polite"');
    expect(sectionMatch![1]).not.toContain('data-testid="toast-live-assertive"');

    const cardTags = html.match(/<div[^>]*data-testid="toast-(?:error|success|info)"[^>]*>/g) ?? [];
    expect(cardTags).toHaveLength(3);
    for (const tag of cardTags) {
      expect(tag).not.toContain("role=");
      expect(tag).not.toContain("aria-live=");
      expect(tag).not.toContain("aria-atomic=");
    }
  });

  it("routes error toasts assertively and success/info toasts politely without duplicating announcements", () => {
    const polite: LiveRegionNode = { textContent: "" };
    const assertive: LiveRegionNode = { textContent: "" };
    const announcer = createToastLiveAnnouncer();

    const okToast = makeToast({ id: "t1", kind: "success", text: "Wallet address copied." });
    announcer.sync([okToast], { polite, assertive });
    expect(polite.textContent).toBe("Wallet address copied.");
    expect(assertive.textContent).toBe("");

    const errToast = makeToast({ id: "t2", kind: "error", text: "Insufficient XLM balance." });
    announcer.sync([okToast, errToast], { polite, assertive });
    expect(polite.textContent).toBe("Wallet address copied.");
    expect(assertive.textContent).toBe("Insufficient XLM balance.");

    const infoToast = makeToast({
      id: "t3",
      kind: "info",
      text: "Session locked after inactivity.",
    });
    announcer.sync([okToast, errToast, infoToast], { polite, assertive });
    expect(polite.textContent).toBe("Session locked after inactivity.");
    expect(assertive.textContent).toBe("Insufficient XLM balance.");

    announcer.dispose();
  });

  it("clears and restores live-region text across ticks when identical messages repeat consecutively", () => {
    vi.useFakeTimers();

    const polite: LiveRegionNode = { textContent: "" };
    const assertive: LiveRegionNode = { textContent: "" };
    const announcer = createToastLiveAnnouncer();

    announcer.sync([makeToast({ id: "copy-1", kind: "success", text: "Wallet address copied." })], {
      polite,
      assertive,
    });
    expect(polite.textContent).toBe("Wallet address copied.");

    // Dismissing the toast does not disturb the live region.
    announcer.sync([], { polite, assertive });
    expect(polite.textContent).toBe("Wallet address copied.");

    // Repeating the same message clears synchronously and restores after the tick delay.
    announcer.sync([makeToast({ id: "copy-2", kind: "success", text: "Wallet address copied." })], {
      polite,
      assertive,
    });
    expect(polite.textContent).toBe("");

    vi.advanceTimersByTime(REPEAT_ANNOUNCE_DELAY_MS);
    expect(polite.textContent).toBe("Wallet address copied.");

    // Repeat assertive error message as well.
    announcer.sync([makeToast({ id: "err-1", kind: "error", text: "Network timeout." })], {
      polite,
      assertive,
    });
    expect(assertive.textContent).toBe("Network timeout.");

    announcer.sync([makeToast({ id: "err-2", kind: "error", text: "Network timeout." })], {
      polite,
      assertive,
    });
    expect(assertive.textContent).toBe("");

    vi.advanceTimersByTime(REPEAT_ANNOUNCE_DELAY_MS);
    expect(assertive.textContent).toBe("Network timeout.");

    announcer.dispose();
  });

  it("renders toast action links with anchor fallback without navigation context and custom Link when mounted", () => {
    const actionToast = makeToast({
      id: "t-link",
      kind: "info",
      text: "Approval requested.",
      action: {
        href: "/approve/apr_1",
        label: "Review",
      },
    });

    const fallbackHtml = renderToStaticMarkup(
      createElement(ToastViewport, { toasts: [actionToast], onDismiss: () => {} }),
    );
    expect(fallbackHtml).toContain('<a href="/approve/apr_1"');
    expect(fallbackHtml).toContain("Review");

    const mockNavigation = {
      Link: ({ href, children, ...rest }: PlatformLinkProps) =>
        createElement("a", { href, "data-custom-nav-link": "true", ...rest }, children),
    } as unknown as PlatformNavigationAdapter;

    const navHtml = renderToStaticMarkup(
      createElement(
        PlatformNavigationContext,
        { value: mockNavigation },
        createElement(ToastViewport, { toasts: [actionToast], onDismiss: () => {} }),
      ),
    );
    expect(navHtml).toContain('data-custom-nav-link="true"');
    expect(navHtml).toContain('href="/approve/apr_1"');
  });
});

describe("StatusBanner", () => {
  it("renders alert semantics for tone='alert' and status semantics for tone='status'", () => {
    const alertHtml = renderToStaticMarkup(
      createElement(StatusBanner, { tone: "alert", className: "test-alert" }, "Wallet paused."),
    );
    expect(alertHtml).toContain('role="alert"');
    expect(alertHtml).toContain('aria-live="assertive"');
    expect(alertHtml).toContain('aria-atomic="true"');
    expect(alertHtml).toContain("Wallet paused.");

    const statusHtml = renderToStaticMarkup(
      createElement(
        StatusBanner,
        { tone: "status", "data-testid": "pair-approved-banner" },
        "Connected!",
      ),
    );
    expect(statusHtml).toContain('role="status"');
    expect(statusHtml).toContain('aria-live="polite"');
    expect(statusHtml).toContain('aria-atomic="true"');
    expect(statusHtml).toContain('data-testid="pair-approved-banner"');
    expect(statusHtml).toContain("Connected!");
  });
});
