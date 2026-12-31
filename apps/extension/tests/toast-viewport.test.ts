import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REPEAT_ANNOUNCE_DELAY_MS,
  StatusBanner,
  ToastViewport,
  createToastLiveAnnouncer,
  type LiveRegionNode,
} from "@turq/wallet-ui";
import type { ToastMessage } from "@turq/wallet-core";

function makeToast(
  overrides: Partial<ToastMessage> & Pick<ToastMessage, "id" | "kind" | "text">,
): ToastMessage {
  return {
    durationMs: 4000,
    createdAt: 1000,
    ...overrides,
  };
}

describe("Extension ToastViewport", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders a region landmark with pre-mounted polite and assertive sr-only live regions outside the manual popover", () => {
    const html = renderToStaticMarkup(
      createElement(ToastViewport, { toasts: [], onDismiss: () => {}, compact: true }),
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

  it("omits live-region attributes on individual toast cards and keeps live regions outside the popover", () => {
    const toasts: ToastMessage[] = [
      makeToast({ id: "t-err", kind: "error", text: "Signature rejected." }),
      makeToast({ id: "t-ok", kind: "success", text: "Wallet address copied." }),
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
    expect(cardTags).toHaveLength(2);
    for (const tag of cardTags) {
      expect(tag).not.toContain("role=");
      expect(tag).not.toContain("aria-live=");
      expect(tag).not.toContain("aria-atomic=");
    }
  });

  it("re-announces repeated identical messages across ticks", () => {
    vi.useFakeTimers();

    const polite: LiveRegionNode = { textContent: "" };
    const assertive: LiveRegionNode = { textContent: "" };
    const announcer = createToastLiveAnnouncer();

    announcer.sync([makeToast({ id: "c1", kind: "success", text: "Wallet address copied." })], {
      polite,
      assertive,
    });
    expect(polite.textContent).toBe("Wallet address copied.");

    announcer.sync([makeToast({ id: "c2", kind: "success", text: "Wallet address copied." })], {
      polite,
      assertive,
    });
    expect(polite.textContent).toBe("");

    vi.advanceTimersByTime(REPEAT_ANNOUNCE_DELAY_MS);
    expect(polite.textContent).toBe("Wallet address copied.");

    announcer.dispose();
  });
});

describe("Extension StatusBanner", () => {
  it("applies alert and status ARIA semantics by tone", () => {
    const alertHtml = renderToStaticMarkup(
      createElement(StatusBanner, { tone: "alert" }, "Wallet paused."),
    );
    expect(alertHtml).toContain('role="alert"');
    expect(alertHtml).toContain('aria-live="assertive"');
    expect(alertHtml).toContain('aria-atomic="true"');

    const statusHtml = renderToStaticMarkup(
      createElement(StatusBanner, { tone: "status" }, "1 AI assistant request waiting for review"),
    );
    expect(statusHtml).toContain('role="status"');
    expect(statusHtml).toContain('aria-live="polite"');
    expect(statusHtml).toContain('aria-atomic="true"');
  });
});
