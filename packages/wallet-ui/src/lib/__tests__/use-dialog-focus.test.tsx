import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessibleDialog } from "../../components/accessible-dialog";
import {
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
  type FakeEvent,
} from "../../testing/dom-shim";

const activeCleanups: Array<() => void> = [];

function createDialogDomHarness() {
  const domRef: { current: FakeDomEnv | null } = { current: null };
  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      const body = domRef.current?.doc.body;
      if (!body) return [];
      let found: FakeElement | null = null;
      if (selector === '[popover="auto"]:popover-open, [popover=""]:popover-open') {
        found = findElement(
          body,
          (el) =>
            el.popoverOpen &&
            (el.getAttribute("popover") === "auto" || el.getAttribute("popover") === ""),
        );
      } else if (selector === "dialog:modal") {
        found = findElement(body, (el) => el.tagName === "DIALOG" && el.isModal && el.open);
      } else if (selector === "main h1") {
        const main = findElement(body, (el) => el.tagName === "MAIN");
        found = main ? findElement(main, (el) => el.tagName === "H1") : null;
      } else if (selector === "h1") {
        found = findElement(body, (el) => el.tagName === "H1");
      } else if (selector === "main") {
        found = findElement(body, (el) => el.tagName === "MAIN");
      } else if (selector === "dialog") {
        found = findElement(body, (el) => el.tagName === "DIALOG");
      }
      return found ? [found] : [];
    },
  });
  domRef.current = dom;
  dom.doc.activeElement = dom.doc.body;
  activeCleanups.push(dom.cleanup);
  return dom;
}

function createEscapeEvent() {
  const preventDefault = vi.fn(() => {
    event.defaultPrevented = true;
  });
  const stopPropagation = vi.fn();
  const event = {
    type: "keydown",
    key: "Escape",
    defaultPrevented: false,
    preventDefault,
    stopPropagation,
  };
  return { event: event as unknown as FakeEvent, preventDefault, stopPropagation };
}

describe("useDialogFocus lifecycle and Escape layering", () => {
  afterEach(() => {
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it("ignores stale async close events in React 19 StrictMode and closes on genuine native close", async () => {
    const harness = createDialogDomHarness();

    const trigger = harness.doc.createElement("button");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(trigger);
    harness.doc.body.appendChild(container);
    trigger.focus();

    const onClose = vi.fn();
    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <StrictMode>
          <AccessibleDialog
            modal={true}
            onClose={onClose}
            ariaLabel="Receive tokens"
            testId="receive-modal"
          >
            <button type="button">Close</button>
          </AccessibleDialog>
        </StrictMode>,
      );
      // Flush microtasks so the queued async `close` event from StrictMode's cleanup fires.
      await Promise.resolve();
    });

    const dialogEl = harness.doc.querySelector("dialog") as FakeElement | null;
    expect(dialogEl).not.toBeNull();
    expect(dialogEl?.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Simulate a genuine native close (e.g. Escape or backdrop click sets open=false and fires close).
    await act(async () => {
      dialogEl?.close();
      await Promise.resolve();
    });

    expect(dialogEl?.open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(trigger);
  });

  it("yields Escape to open popover='auto' and dialog:modal overlays before dismissing non-modal dialogs", async () => {
    const harness = createDialogDomHarness();

    const accountMenuTrigger = harness.doc.createElement("button");
    const accountMenuPopover = harness.doc.createElement("div");
    accountMenuPopover.setAttribute("popover", "auto");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(accountMenuTrigger);
    harness.doc.body.appendChild(accountMenuPopover);
    harness.doc.body.appendChild(container);

    const onCloseTour = vi.fn();
    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <AccessibleDialog modal={false} onClose={onCloseTour} ariaLabel="Wallet tour">
          <button type="button">Next</button>
        </AccessibleDialog>,
      );
    });

    // Open AccountMenu popover="auto" while WalletTour is open.
    accountMenuPopover.showPopover();
    accountMenuPopover.focus();

    const firstEscape = createEscapeEvent();
    harness.doc.dispatchEvent(firstEscape.event);

    expect(firstEscape.preventDefault).not.toHaveBeenCalled();
    expect(firstEscape.stopPropagation).not.toHaveBeenCalled();
    expect(onCloseTour).not.toHaveBeenCalled();

    // Native browser light-dismiss closes AccountMenu and returns focus to accountMenuTrigger.
    accountMenuPopover.hidePopover();
    accountMenuTrigger.focus();

    // Also verify yielding when a modal dialog is open.
    const modalDialog = harness.doc.createElement("dialog");
    harness.doc.body.appendChild(modalDialog);
    modalDialog.showModal();

    const modalEscape = createEscapeEvent();
    harness.doc.dispatchEvent(modalEscape.event);
    expect(modalEscape.preventDefault).not.toHaveBeenCalled();
    expect(modalEscape.stopPropagation).not.toHaveBeenCalled();
    expect(onCloseTour).not.toHaveBeenCalled();

    modalDialog.open = false;
    modalDialog.isModal = false;
    accountMenuTrigger.focus();

    // Pressing Escape now that no auto-dismiss popover or modal is open dismisses WalletTour.
    const secondEscape = createEscapeEvent();
    harness.doc.dispatchEvent(secondEscape.event);

    expect(secondEscape.preventDefault).toHaveBeenCalledTimes(1);
    expect(secondEscape.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCloseTour).toHaveBeenCalledTimes(1);

    // Unmounting WalletTour while focus is on accountMenuTrigger preserves focus there.
    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(accountMenuTrigger);
  });

  it("restores focus to previous trigger when non-modal dialog unmounts with focus inside it", async () => {
    const harness = createDialogDomHarness();

    const trigger = harness.doc.createElement("button");
    const container = harness.doc.createElement("div");
    harness.doc.body.appendChild(trigger);
    harness.doc.body.appendChild(container);
    trigger.focus();

    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        <AccessibleDialog modal={false} onClose={vi.fn()} ariaLabel="Wallet tour">
          <button type="button">Next</button>
        </AccessibleDialog>,
      );
    });

    const dialogEl = harness.doc.querySelector("dialog");
    expect(harness.doc.activeElement).toBe(dialogEl);

    await act(async () => {
      root.unmount();
    });
    expect(harness.doc.activeElement).toBe(trigger);
  });
});
