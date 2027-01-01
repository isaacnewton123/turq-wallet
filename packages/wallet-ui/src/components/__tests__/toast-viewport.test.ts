import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastMessage } from "@turq/wallet-core";
import {
  REPEAT_ANNOUNCE_DELAY_MS,
  type AriaNotifyFn,
  type LiveRegionNode,
} from "../../context/live-announcer";
import {
  PlatformNavigationContext,
  type PlatformLinkProps,
  type PlatformNavigationAdapter,
} from "../../context/platform-adapter";
import { FakeEvent, findElement, setupFakeDom } from "../../testing/dom-shim";
import { StatusBanner } from "../status-banner";
import {
  ToastViewport,
  createToastLiveAnnouncer,
  formatToastAnnouncement,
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

  it("formats toast announcements from visible text only and appends Actions available when toast.action exists", () => {
    expect(
      formatToastAnnouncement(
        makeToast({ id: "plain", kind: "success", text: "Wallet address copied." }),
      ),
    ).toBe("Wallet address copied.");

    const withPeriod = formatToastAnnouncement(
      makeToast({
        id: "act-1",
        kind: "info",
        text: "Approval requested.",
        action: { href: "/approve/apr_1", label: "Review now" },
      }),
    );
    expect(withPeriod).toBe("Approval requested. Actions available");
    expect(withPeriod).not.toContain("Review now");

    const withoutPeriod = formatToastAnnouncement(
      makeToast({
        id: "act-2",
        kind: "success",
        text: "Transfer submitted",
        action: {
          href: "https://stellar.expert/tx/123",
          label: "View transaction",
          external: true,
        },
      }),
    );
    expect(withoutPeriod).toBe("Transfer submitted. Actions available");
    expect(withoutPeriod).not.toContain("View transaction");
  });

  it("routes announcements through injectable ariaNotify with priority mapping and skips live-region mutations and 20ms timers", () => {
    const schedule = vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>);
    const cancel = vi.fn();
    const ariaNotify = vi.fn<AriaNotifyFn>();
    const polite: LiveRegionNode = { textContent: "" };
    const assertive: LiveRegionNode = { textContent: "" };
    const announcer = createToastLiveAnnouncer(schedule, cancel, ariaNotify);

    announcer.sync(
      [
        makeToast({ id: "s1", kind: "success", text: "Wallet address copied." }),
        makeToast({
          id: "i1",
          kind: "info",
          text: "Approval requested.",
          action: { href: "/approve/apr_1", label: "Review" },
        }),
        makeToast({ id: "e1", kind: "error", text: "Insufficient XLM balance." }),
      ],
      { polite, assertive },
    );

    expect(ariaNotify).toHaveBeenNthCalledWith(1, "Wallet address copied.", {
      priority: "normal",
    });
    expect(ariaNotify).toHaveBeenNthCalledWith(2, "Approval requested. Actions available", {
      priority: "normal",
    });
    expect(ariaNotify).toHaveBeenNthCalledWith(3, "Insufficient XLM balance.", {
      priority: "high",
    });

    // Repeated identical messages announce directly via ariaNotify without 20ms repeat timers.
    announcer.sync([makeToast({ id: "s2", kind: "success", text: "Wallet address copied." })], {
      polite,
      assertive,
    });
    expect(ariaNotify).toHaveBeenNthCalledWith(4, "Wallet address copied.", {
      priority: "normal",
    });
    expect(schedule).not.toHaveBeenCalled();
    expect(polite.textContent).toBe("");
    expect(assertive.textContent).toBe("");

    announcer.dispose();
  });

  it("feature-detects document.ariaNotify with document receiver binding and falls back to live regions when absent", () => {
    const dom = setupFakeDom();
    try {
      const docAriaNotify = vi.fn<AriaNotifyFn>();
      (dom.doc as unknown as { ariaNotify?: AriaNotifyFn }).ariaNotify = docAriaNotify;

      const polite: LiveRegionNode = { textContent: "" };
      const assertive: LiveRegionNode = { textContent: "" };
      const announcer = createToastLiveAnnouncer();

      announcer.sync([makeToast({ id: "doc-1", kind: "error", text: "Network timeout." })], {
        polite,
        assertive,
      });

      expect(docAriaNotify).toHaveBeenCalledWith("Network timeout.", { priority: "high" });
      expect(docAriaNotify.mock.contexts[0]).toBe(dom.doc);
      expect(polite.textContent).toBe("");
      expect(assertive.textContent).toBe("");

      // Remove document.ariaNotify to verify automatic fallback to live regions with action cues.
      delete (dom.doc as unknown as { ariaNotify?: AriaNotifyFn }).ariaNotify;
      announcer.sync(
        [
          makeToast({
            id: "fallback-1",
            kind: "info",
            text: "New request ready.",
            action: { href: "/approve/apr_2", label: "Open request" },
          }),
        ],
        { polite, assertive },
      );

      expect(polite.textContent).toBe("New request ready. Actions available");
      expect(polite.textContent).not.toContain("Open request");
      announcer.dispose();
    } finally {
      dom.cleanup();
    }
  });

  it("moves focus to the next remaining toast (or previous when dismissing the last) on manual dismiss", () => {
    const dom = setupFakeDom();
    let root: Root | null = null;
    try {
      const initialToasts: ToastMessage[] = [
        makeToast({ id: "t1", kind: "info", text: "First notice.", durationMs: 0 }),
        makeToast({
          id: "t2",
          kind: "success",
          text: "Second notice.",
          durationMs: 0,
          action: { href: "/approve/apr_2", label: "Review" },
        }),
        makeToast({ id: "t3", kind: "error", text: "Third notice.", durationMs: 0 }),
      ];

      function Harness() {
        const [items, setItems] = useState<ToastMessage[]>(initialToasts);
        return createElement(ToastViewport, {
          toasts: items,
          onDismiss: (id: string) => setItems((prev) => prev.filter((item) => item.id !== id)),
        });
      }

      root = createRoot(dom.container as unknown as Element);
      act(() => {
        root!.render(createElement(Harness));
      });

      const getCard = (id: string) =>
        findElement(dom.container, (el) => el.getAttribute("data-toast-id") === id)!;
      const getDismissBtn = (id: string) =>
        findElement(getCard(id), (el) => el.getAttribute("data-testid") === "toast-dismiss-btn")!;

      // Focus first toast's dismiss button and manually dismiss -> moves to second toast's action link.
      const firstDismiss = getDismissBtn("t1");
      firstDismiss.focus();
      act(() => {
        firstDismiss.click();
      });

      const secondActionLink = findElement(getCard("t2"), (el) => el.tagName === "A")!;
      expect(dom.doc.activeElement).toBe(secondActionLink);

      // Focus last toast ("t3") and manually dismiss -> moves to previous remaining toast ("t2") action link.
      const thirdDismiss = getDismissBtn("t3");
      thirdDismiss.focus();
      act(() => {
        thirdDismiss.click();
      });

      expect(dom.doc.activeElement).toBe(secondActionLink);
    } finally {
      if (root) {
        act(() => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it("restores focus to the captured external element when manual dismissal empties the stack, or falls back to #main-workspace", () => {
    const dom = setupFakeDom();
    let root: Root | null = null;
    try {
      const mainWorkspace = dom.doc.createElement("main");
      mainWorkspace.id = "main-workspace";
      mainWorkspace.setAttribute("tabindex", "-1");
      const externalBtn = dom.doc.createElement("button");
      externalBtn.id = "copy-address-btn";
      mainWorkspace.appendChild(externalBtn);
      dom.doc.body.appendChild(mainWorkspace);

      let setToastsExternal: ((next: ToastMessage[]) => void) | null = null;
      function Harness() {
        const [items, setItems] = useState<ToastMessage[]>([
          makeToast({ id: "only-1", kind: "success", text: "Copied.", durationMs: 0 }),
        ]);
        setToastsExternal = setItems;
        return createElement(ToastViewport, {
          toasts: items,
          onDismiss: (id: string) => setItems((prev) => prev.filter((item) => item.id !== id)),
        });
      }

      root = createRoot(dom.container as unknown as Element);
      act(() => {
        root!.render(createElement(Harness));
      });

      // Focus external button (fires focusin on document), then move focus into toast dismiss button.
      externalBtn.focus();
      externalBtn.dispatchEvent(new FakeEvent("focusin", { bubbles: true }));

      const firstDismiss = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "toast-dismiss-btn",
      )!;
      firstDismiss.focus();
      act(() => {
        firstDismiss.click();
      });

      expect(dom.doc.activeElement).toBe(externalBtn);

      // Show another toast, capture a removable external button, disconnect it, then dismiss.
      const ephemeralBtn = dom.doc.createElement("button");
      mainWorkspace.appendChild(ephemeralBtn);
      act(() => {
        setToastsExternal!([
          makeToast({ id: "only-2", kind: "info", text: "Saved.", durationMs: 0 }),
        ]);
      });

      ephemeralBtn.focus();
      ephemeralBtn.dispatchEvent(new FakeEvent("focusin", { bubbles: true }));
      mainWorkspace.removeChild(ephemeralBtn);

      const secondDismiss = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "toast-dismiss-btn",
      )!;
      secondDismiss.focus();
      act(() => {
        secondDismiss.click();
      });

      expect(dom.doc.activeElement).toBe(mainWorkspace);
    } finally {
      if (root) {
        act(() => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it("does not steal or move focus when a toast auto-dismisses while focus is outside ToastViewport", () => {
    vi.useFakeTimers();
    const dom = setupFakeDom({
      windowOverrides: {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
    });
    let root: Root | null = null;
    try {
      const mainWorkspace = dom.doc.createElement("main");
      mainWorkspace.id = "main-workspace";
      mainWorkspace.setAttribute("tabindex", "-1");
      const externalInput = dom.doc.createElement("input");
      externalInput.id = "recipient-input";
      mainWorkspace.appendChild(externalInput);
      dom.doc.body.appendChild(mainWorkspace);

      function Harness() {
        const [items, setItems] = useState<ToastMessage[]>([
          makeToast({ id: "auto-1", kind: "info", text: "Synced.", durationMs: 2000 }),
        ]);
        return createElement(ToastViewport, {
          toasts: items,
          onDismiss: (id: string) => setItems((prev) => prev.filter((item) => item.id !== id)),
        });
      }

      root = createRoot(dom.container as unknown as Element);
      act(() => {
        root!.render(createElement(Harness));
      });

      externalInput.focus();
      externalInput.dispatchEvent(new FakeEvent("focusin", { bubbles: true }));
      expect(dom.doc.activeElement).toBe(externalInput);

      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(
        findElement(dom.container, (el) => el.getAttribute("data-toast-id") === "auto-1"),
      ).toBeNull();
      expect(dom.doc.activeElement).toBe(externalInput);
    } finally {
      if (root) {
        act(() => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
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

  it("renders an empty sr-only live region without data-testid when children are empty", () => {
    for (const emptyChild of [null, undefined, false, true, "", "   \n\t "]) {
      const alertHtml = renderToStaticMarkup(
        createElement(
          StatusBanner,
          { tone: "alert", className: "visual-banner", "data-testid": "empty-alert" },
          emptyChild,
        ),
      );
      expect(alertHtml).toContain('role="alert"');
      expect(alertHtml).toContain('aria-live="assertive"');
      expect(alertHtml).toContain('aria-atomic="true"');
      expect(alertHtml).toContain('class="sr-only"');
      expect(alertHtml).not.toContain("visual-banner");
      expect(alertHtml).not.toContain("empty-alert");

      const statusHtml = renderToStaticMarkup(
        createElement(
          StatusBanner,
          { tone: "status", className: "visual-banner", "data-testid": "empty-status" },
          emptyChild,
        ),
      );
      expect(statusHtml).toContain('role="status"');
      expect(statusHtml).toContain('aria-live="polite"');
      expect(statusHtml).toContain('aria-atomic="true"');
      expect(statusHtml).toContain('class="sr-only"');
      expect(statusHtml).not.toContain("visual-banner");
      expect(statusHtml).not.toContain("empty-status");
    }
  });

  it("keeps the same DOM node mounted across empty -> populated -> empty transitions", () => {
    const dom = setupFakeDom();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);

      act(() => {
        root!.render(
          createElement(
            StatusBanner,
            { tone: "alert", className: "banner-chrome", "data-testid": "wallet-paused-banner" },
            null,
          ),
        );
      });

      const alertNode = findElement(dom.container, (el) => el.getAttribute("role") === "alert");
      expect(alertNode).not.toBeNull();
      expect(alertNode!.getAttribute("aria-live")).toBe("assertive");
      expect(alertNode!.getAttribute("aria-atomic")).toBe("true");
      expect(alertNode!.getAttribute("data-testid")).toBeNull();
      expect(alertNode!.className).toBe("sr-only");
      expect(alertNode!.textContent).toBe("");

      act(() => {
        root!.render(
          createElement(
            StatusBanner,
            { tone: "alert", className: "banner-chrome", "data-testid": "wallet-paused-banner" },
            "Wallet paused.",
          ),
        );
      });

      expect(findElement(dom.container, (el) => el.getAttribute("role") === "alert")).toBe(
        alertNode,
      );
      expect(alertNode!.getAttribute("data-testid")).toBe("wallet-paused-banner");
      expect(alertNode!.className).toBe("banner-chrome");
      expect(alertNode!.textContent).toBe("Wallet paused.");

      act(() => {
        root!.render(
          createElement(
            StatusBanner,
            { tone: "alert", className: "banner-chrome", "data-testid": "wallet-paused-banner" },
            "   ",
          ),
        );
      });

      expect(findElement(dom.container, (el) => el.getAttribute("role") === "alert")).toBe(
        alertNode,
      );
      expect(alertNode!.getAttribute("data-testid")).toBeNull();
      expect(alertNode!.className).toBe("sr-only");
      expect(alertNode!.textContent).toBe("");
    } finally {
      if (root) {
        act(() => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });
});
