import React, { act, lazy } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FullPauseApprovalView,
  FullReviewScaffold,
  FullTxApprovalView,
  PlatformAdapterProvider,
  WalletProvider,
  WalletShell,
  useWalletActions,
  type WalletActionsContextValue,
} from "../../index";
import {
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
} from "../../testing/dom-shim";
import { createRenderIsolationHarness, makeAccountInfo } from "../../testing/platform-adapter";
import { WalletTestProvider } from "../../testing/wallet-test-provider";

interface OverlayHarness {
  dom: FakeDomEnv;
  root: Root;
  cleanup: () => Promise<void>;
}

function createEscapeKeyEvent() {
  const event = new FakeEvent("keydown", { bubbles: true, cancelable: true }) as FakeEvent & {
    key: string;
  };
  event.key = "Escape";
  const preventDefault = vi.spyOn(event, "preventDefault");
  const stopPropagation = vi.spyOn(event, "stopPropagation");
  return { event, preventDefault, stopPropagation };
}

function createOverlayDom(options?: {
  hasOpenPopover?: () => boolean;
  hasOpenModal?: () => boolean;
}): OverlayHarness {
  let domRef: FakeDomEnv | null = null;
  const dom = setupFakeDom({
    windowOverrides: {
      location: { origin: "http://localhost:3000" },
    },
    querySelectorAll: (selector: string) => {
      if (selector.includes(":popover-open")) {
        return options?.hasOpenPopover?.() ? [{}] : [];
      }
      if (selector === "dialog:modal") {
        return options?.hasOpenModal?.() ? [{}] : [];
      }
      if (!domRef) return [];
      const root = domRef.doc.body;
      if (selector === "main h1") {
        const mains = root.findAll((el) => el.tagName === "MAIN" && !el.hidden);
        for (const main of mains) {
          const heading = findElement(main, (el) => el.tagName === "H1");
          if (heading) return [heading];
        }
        return [];
      }
      if (selector === "h1") {
        const heading = findElement(root, (el) => el.tagName === "H1");
        return heading ? [heading] : [];
      }
      if (selector === "main") {
        const main = findElement(root, (el) => el.tagName === "MAIN");
        return main ? [main] : [];
      }
      return [];
    },
  });
  domRef = dom;

  const root = createRoot(dom.container as unknown as Element);
  return {
    dom,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
}

function dispatchClick(el: FakeElement) {
  const reactPropsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  const onClick = reactPropsKey
    ? (el as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey]?.onClick
    : undefined;
  if (typeof onClick === "function") {
    onClick();
  } else {
    el.click();
  }
}

describe("Centralized overlay focus handoff in WalletShell and FullReviewScaffold", () => {
  let harness: OverlayHarness;

  beforeEach(() => {
    harness = createOverlayDom();
  });

  afterEach(async () => {
    await harness.cleanup();
    vi.unstubAllGlobals();
  });

  it("captures trigger before hiding shell, focuses FullPauseApprovalView heading on mount, and restores focus on Cancel and Escape", async () => {
    const mock = createRenderIsolationHarness();
    let latestActions: WalletActionsContextValue | null = null;

    function SettingsTriggerChild() {
      const actions = useWalletActions();
      latestActions = actions;
      return React.createElement(
        "section",
        null,
        React.createElement("h1", { "data-testid": "settings-heading" }, "Settings & Security"),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "pause-trigger-btn",
            onClick: () => actions.openFreezeModal(),
          },
          "Pause wallet",
        ),
      );
    }

    await act(async () => {
      harness.root.render(
        <PlatformAdapterProvider adapter={mock.makeAdapter("/settings")}>
          <WalletProvider>
            <WalletShell
              components={{
                FullPauseApprovalView,
                FullTxApprovalView,
              }}
            >
              <SettingsTriggerChild />
            </WalletShell>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(latestActions).not.toBeNull();
    const triggerBtn = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "pause-trigger-btn",
    );
    expect(triggerBtn).not.toBeNull();

    // Focus trigger and open pause overlay
    await act(async () => {
      triggerBtn!.focus();
      dispatchClick(triggerBtn!);
    });

    const overlay = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "full-pause-screen",
    );
    expect(overlay).not.toBeNull();
    const overlayHeading = findElement(overlay!, (el) => el.tagName === "H1");
    expect(overlayHeading).not.toBeNull();
    expect(harness.dom.doc.activeElement).toBe(overlayHeading);
    expect(overlayHeading!.getAttribute("tabindex")).toBe("-1");

    // Close via Cancel button -> focus restores to triggerBtn
    const cancelBtn = findElement(
      overlay!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    expect(cancelBtn).not.toBeNull();

    await act(async () => {
      dispatchClick(cancelBtn!);
    });

    expect(
      findElement(
        harness.dom.doc.body,
        (el) => el.getAttribute("data-testid") === "full-pause-screen",
      ),
    ).toBeNull();
    expect(harness.dom.doc.activeElement).toBe(triggerBtn);

    // Re-open and close via Escape -> focus moves into overlay, then restores to triggerBtn
    await act(async () => {
      dispatchClick(triggerBtn!);
    });
    const reopenOverlay = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "full-pause-screen",
    );
    expect(reopenOverlay).not.toBeNull();
    expect(reopenOverlay!.contains(harness.dom.doc.activeElement)).toBe(true);

    const esc = createEscapeKeyEvent();
    await act(async () => {
      harness.dom.doc.dispatchEvent(esc.event);
    });

    expect(esc.preventDefault).toHaveBeenCalledTimes(1);
    expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(
      findElement(
        harness.dom.doc.body,
        (el) => el.getAttribute("data-testid") === "full-pause-screen",
      ),
    ).toBeNull();
    expect(harness.dom.doc.activeElement).toBe(triggerBtn);
  });

  it("preserves trigger across React.lazy Suspense resolution for FullTxApprovalView and restores focus on close", async () => {
    const mock = createRenderIsolationHarness();
    let resolveLazy!: (mod: { default: typeof FullTxApprovalView }) => void;
    const LazyTxApproval = lazy(
      () =>
        new Promise<{ default: typeof FullTxApprovalView }>((resolve) => {
          resolveLazy = resolve;
        }),
    );

    let approvalPromise: Promise<unknown> | null = null;

    function SendTriggerChild() {
      const actions = useWalletActions();
      return React.createElement(
        "section",
        null,
        React.createElement("h1", null, "Send"),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "send-submit-btn",
            onClick: () => {
              approvalPromise = actions.requestTxApproval({
                originLabel: "Turq Wallet",
                contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
                method: "transfer",
                args: [],
                summary: "Send 10 XLM",
                balanceDeltaLabel: "-10 XLM",
              });
            },
          },
          "Review transfer",
        ),
      );
    }

    await act(async () => {
      harness.root.render(
        <PlatformAdapterProvider adapter={mock.makeAdapter("/send")}>
          <WalletProvider>
            <WalletShell
              components={{
                FullTxApprovalView: LazyTxApproval,
                FullPauseApprovalView,
              }}
            >
              <SendTriggerChild />
            </WalletShell>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 25));
    });

    const sendBtn = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "send-submit-btn",
    );
    expect(sendBtn).not.toBeNull();

    // Trigger overlay while lazy chunk is still pending
    await act(async () => {
      sendBtn!.focus();
      dispatchClick(sendBtn!);
    });
    expect(approvalPromise).not.toBeNull();
    // Simulate browser dropping focus to body while shell is hidden and Suspense fallback is null
    harness.dom.doc.activeElement = harness.dom.doc.body;

    // Resolve lazy bundle
    await act(async () => {
      resolveLazy({ default: FullTxApprovalView });
      await new Promise((r) => setTimeout(r, 10));
    });

    const txOverlay = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "full-approval-screen",
    );
    expect(txOverlay).not.toBeNull();
    const txHeading = findElement(txOverlay!, (el) => el.tagName === "H1");
    expect(txHeading).not.toBeNull();
    expect(harness.dom.doc.activeElement).toBe(txHeading);

    // Dismiss via header back button -> focus restores to sendBtn
    const backBtn = findElement(
      txOverlay!,
      (el) =>
        el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Cancel transaction review",
    );
    expect(backBtn).not.toBeNull();

    await act(async () => {
      dispatchClick(backBtn!);
    });

    expect(await approvalPromise).toBeNull();
    expect(harness.dom.doc.activeElement).toBe(sendBtn);
  });

  it("falls back to main h1 when the captured trigger unmounts before the overlay closes (e.g. Unpause wallet banner)", async () => {
    const mock = createRenderIsolationHarness();
    mock.setNextData({ account: makeAccountInfo({ is_frozen: true }) });
    let latestActions: WalletActionsContextValue | null = null;

    function PortfolioChild() {
      latestActions = useWalletActions();
      return React.createElement(
        "section",
        null,
        React.createElement("h1", { "data-testid": "portfolio-heading" }, "Portfolio"),
      );
    }

    await act(async () => {
      harness.root.render(
        <PlatformAdapterProvider adapter={mock.makeAdapter("/")}>
          <WalletProvider>
            <WalletShell
              components={{
                FullPauseApprovalView,
                FullTxApprovalView,
              }}
            >
              <PortfolioChild />
            </WalletShell>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
      await new Promise((r) => setTimeout(r, 25));
    });

    const shellMain = findElement(harness.dom.doc.body, (el) => el.tagName === "MAIN");
    expect(shellMain).not.toBeNull();
    const unpauseBannerBtn = findElement(
      shellMain!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Unpause wallet",
    );
    expect(unpauseBannerBtn).not.toBeNull();

    // Activate Unpause wallet from ShellStatusBanners
    await act(async () => {
      unpauseBannerBtn!.focus();
      dispatchClick(unpauseBannerBtn!);
    });

    const pauseOverlay = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "full-pause-screen",
    );
    expect(pauseOverlay).not.toBeNull();

    // Simulate unpause succeeding: account is no longer frozen (banner unmounts) and modal closes
    mock.setNextData({ account: makeAccountInfo({ is_frozen: false }) });
    await act(async () => {
      await latestActions!.refreshWalletState();
      latestActions!.closeFreezeModal();
    });

    expect(unpauseBannerBtn!.isConnected).toBe(false);
    const portfolioHeading = findElement(
      harness.dom.doc.body,
      (el) => el.getAttribute("data-testid") === "portfolio-heading",
    );
    expect(portfolioHeading).not.toBeNull();
    expect(harness.dom.doc.activeElement).toBe(portfolioHeading);
    expect(portfolioHeading!.getAttribute("tabindex")).toBe("-1");
  });

  it("blocks Escape dismissal while backDisabled is true and yields to open top-layer popovers or modal dialogs", async () => {
    await harness.cleanup();
    let popoverOpen = true;
    let modalOpen = false;
    harness = createOverlayDom({
      hasOpenPopover: () => popoverOpen,
      hasOpenModal: () => modalOpen,
    });

    const mock = createRenderIsolationHarness();
    const onBack = vi.fn();

    const renderScaffold = async (backDisabled: boolean) => {
      await act(async () => {
        harness.root.render(
          <PlatformAdapterProvider adapter={mock.makeAdapter("/")}>
            <WalletTestProvider value={{ surface: "web", isCompact: false }}>
              <FullReviewScaffold
                headerLabel="Transaction Review"
                title="Confirm transaction"
                onBack={onBack}
                backDisabled={backDisabled}
                autoFocusOnMount
              >
                <p>Body</p>
              </FullReviewScaffold>
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
      });
    };

    await renderScaffold(false);

    // 1. Open popover="auto" -> Escape yields to popover
    const popoverEsc = createEscapeKeyEvent();
    await act(async () => {
      harness.dom.doc.dispatchEvent(popoverEsc.event);
    });
    expect(onBack).not.toHaveBeenCalled();
    expect(popoverEsc.preventDefault).not.toHaveBeenCalled();

    // 2. Open dialog:modal -> Escape yields to modal
    popoverOpen = false;
    modalOpen = true;
    const modalEsc = createEscapeKeyEvent();
    await act(async () => {
      harness.dom.doc.dispatchEvent(modalEsc.event);
    });
    expect(onBack).not.toHaveBeenCalled();
    expect(modalEsc.preventDefault).not.toHaveBeenCalled();

    // 3. No top-layer overlay, but backDisabled=true (submitting/busy) -> Escape blocked
    modalOpen = false;
    await renderScaffold(true);
    const busyEsc = createEscapeKeyEvent();
    await act(async () => {
      harness.dom.doc.dispatchEvent(busyEsc.event);
    });
    expect(onBack).not.toHaveBeenCalled();

    // 4. backDisabled=false and no top-layer overlay -> Escape calls onBack
    await renderScaffold(false);
    const dismissEsc = createEscapeKeyEvent();
    await act(async () => {
      harness.dom.doc.dispatchEvent(dismissEsc.event);
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(dismissEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(dismissEsc.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("preserves initial page load focus for standalone FullReviewScaffold without autoFocusOnMount", async () => {
    const mock = createRenderIsolationHarness();
    const preFocusedBtn = harness.dom.doc.createElement("button");
    harness.dom.doc.body.appendChild(preFocusedBtn);
    preFocusedBtn.focus();

    await act(async () => {
      harness.root.render(
        <PlatformAdapterProvider adapter={mock.makeAdapter("/connect")}>
          <WalletTestProvider value={{ surface: "web", isCompact: false }}>
            <FullReviewScaffold headerLabel="App Connection" title="Waiting for an app request">
              <p>Standalone content</p>
            </FullReviewScaffold>
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    expect(harness.dom.doc.activeElement).toBe(preFocusedBtn);
    const heading = findElement(harness.dom.doc.body, (el) => el.tagName === "H1");
    expect(heading).not.toBeNull();
    expect(heading!.hasAttribute("tabindex")).toBe(false);
  });
});
