import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  AddressPill,
  AuditView,
  CopyButton,
  PlatformAdapterProvider,
  type ClassicAuditReport,
  type PlatformAdapter,
} from "../../index";
import { findElement, findElements, setupFakeDom, type FakeDomEnv } from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const CLASSIC_G = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

function makeAdapter(overrides?: {
  searchParams?: URLSearchParams;
  auditReport?: ClassicAuditReport;
}): PlatformAdapter {
  const { auditReport } = overrides ?? {};
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/audit",
      searchParams: overrides?.searchParams,
      fullPath: "/audit",
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      api: auditReport ? { auditClassicAccount: vi.fn(async () => auditReport) } : undefined,
      loadStellarXdr: auditReport
        ? vi.fn(async () => ({
            ...realStellarXdr,
            buildClassicMigrationXdrAndCli: vi.fn(() => ({
              unsignedXdrB64: "AAAA_UNSIGNED_MIGRATION_XDR",
              cliCommand: "stellar tx sign --network testnet AAAA_UNSIGNED_MIGRATION_XDR",
            })),
          }))
        : undefined,
    },
  });
}

describe("CopyButton, AddressPill, and AuditView clipboard behavior", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    dom = setupFakeDom();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("CopyButton renders no aria-live inside <button> and updates external status region on success and error", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard blocked"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const onCopySuccess = vi.fn();
    const onCopyError = vi.fn();

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(CopyButton, {
          text: WALLET_C,
          "data-testid": "test-copy-btn",
          label: "Copy address",
          copiedLabel: "Copied",
          errorLabel: "Copy failed",
          onCopySuccess,
          onCopyError,
          liveStatus: {
            copiedMessage: "Address copied.",
            errorMessage: "Could not copy address.",
            testId: "test-copy-status",
          },
        }),
      );
    });

    const button = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "test-copy-btn",
    );
    const statusRegion = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "test-copy-status",
    );

    expect(button).not.toBeNull();
    expect(statusRegion).not.toBeNull();
    expect(findElements(button!, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(0);
    expect(statusRegion!.getAttribute("role")).toBe("status");
    expect(statusRegion!.getAttribute("aria-live")).toBe("polite");
    expect(statusRegion!.getAttribute("aria-atomic")).toBe("true");
    expect(statusRegion!.textContent).toBe("");

    // First click succeeds
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("copied");
    expect(button!.textContent).toContain("Copied");
    expect(statusRegion!.textContent).toBe("Address copied.");
    expect(onCopySuccess).toHaveBeenCalledTimes(1);
    expect(onCopyError).not.toHaveBeenCalled();

    // Second click fails
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("error");
    expect(button!.textContent).toContain("Copy failed");
    expect(statusRegion!.textContent.trim()).toBe("Could not copy address.");
    expect(onCopyError).toHaveBeenCalledTimes(1);
  });

  it("AddressPill renders no aria-live descendants inside <button> and announces once via announceNotice", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: makeAdapter() },
          React.createElement(
            WalletTestProvider,
            { value: createWalletTestSlices({ announceNotice }) },
            React.createElement(AddressPill, {
              address: WALLET_C,
              labelPrefix: "Wallet address",
            }),
          ),
        ),
      );
    });

    const button = findElement(dom.container, (el) => el.tagName === "BUTTON");
    expect(button).not.toBeNull();
    expect(findElements(button!, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(0);
    expect(findElements(dom.container, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(
      0,
    );

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("copied");
    expect(announceNotice).toHaveBeenCalledTimes(1);
    expect(announceNotice).toHaveBeenCalledWith("success", "Wallet address copied.", {
      durationMs: 2400,
    });

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });

    expect(button!.getAttribute("data-copy-status")).toBe("error");
    expect(announceNotice).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenLastCalledWith(
      "error",
      "Could not copy wallet address. Select and copy it manually.",
    );
  });

  it("AuditView migration button opens Stellar Lab on click and emits success/error notice only after writeText settles", async () => {
    let resolveWrite: (() => void) | null = null;
    let rejectWrite: ((err: Error) => void) | null = null;
    const writeText = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveWrite = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectWrite = reject;
          }),
      );
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const windowOpen = vi.fn();
    (globalThis.window as unknown as { open: typeof windowOpen }).open = windowOpen;

    const auditReport: ClassicAuditReport = {
      g_address: CLASSIC_G,
      network: "testnet",
      exposure_tier: "EXPOSED_ACTIVE_ED25519",
      quantum_vulnerable: true,
      master_key_weight: 1,
      thresholds: { low: 1, med: 1, high: 1 },
      ed25519_signers_count: 1,
      outbound_tx_count_sampled: 3,
      xlm_balance_stroops: "100000000",
      xlm_reserve_stroops: "10000000",
      xlm_migratable_stroops: "90000000",
      assets: [],
      recommended_action: "Migrate to a post-quantum Turq smart account.",
    };

    const announceNotice = vi.fn();
    const adapter = makeAdapter({
      searchParams: new URLSearchParams(`g=${CLASSIC_G}`),
      auditReport,
    });

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: createWalletTestSlices({ announceNotice }) },
            React.createElement(AuditView),
          ),
        ),
      );
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const copyButton = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy unsigned transfer"),
    );
    expect(copyButton).not.toBeNull();

    const stellarLabLink = findElement(
      dom.container,
      (el) => el.tagName === "A" && el.textContent.includes("Open Stellar Lab"),
    );
    expect(stellarLabLink).not.toBeNull();
    expect(stellarLabLink!.getAttribute("target")).toBe("_blank");
    expect(stellarLabLink!.getAttribute("rel")).toBe("noopener noreferrer");

    const liveRegion = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "migration-copy-status",
    );
    expect(liveRegion).not.toBeNull();
    expect(liveRegion!.getAttribute("role")).toBe("status");
    expect(liveRegion!.getAttribute("aria-live")).toBe("polite");

    // Click #1: copies without calling window.open, button stays enabled, live region updates on resolve
    await act(async () => {
      copyButton!.click();
    });

    expect(windowOpen).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("AAAA_UNSIGNED_MIGRATION_XDR");
    expect(announceNotice).not.toHaveBeenCalled();

    await act(async () => {
      resolveWrite?.();
      await Promise.resolve();
    });

    expect(copyButton!.getAttribute("disabled")).toBeNull();
    expect(copyButton!.textContent).toContain("Copied");
    expect(liveRegion!.textContent).toContain("Copied");
    expect(announceNotice).toHaveBeenCalledTimes(1);
    expect(announceNotice).toHaveBeenCalledWith(
      "success",
      "Unsigned transfer copied. Paste it in Stellar Lab to sign.",
    );

    // Click #2: writeText rejects -> button stays enabled, live region announces Copy failed,
    // error notice and inline hint point to Advanced export
    await act(async () => {
      copyButton!.click();
    });
    expect(windowOpen).not.toHaveBeenCalled();
    expect(announceNotice).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectWrite?.(new Error("Clipboard denied"));
      await Promise.resolve();
    });

    expect(copyButton!.getAttribute("disabled")).toBeNull();
    expect(copyButton!.textContent).toContain("Copy failed");
    expect(liveRegion!.textContent).toContain("Copy failed");
    expect(dom.container.textContent).toContain("Open Advanced export below");
    expect(announceNotice).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenLastCalledWith(
      "error",
      "Could not copy the unsigned transfer. Open Advanced export below to copy it manually.",
    );
  });

  it("CopyButton applies labelTranslate only to visible idle/copied label and leaves srOnlyLabel and errorLabel translatable", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(CopyButton, {
          text: WALLET_C,
          "data-testid": "translate-copy-btn",
          label: "CAAA…D2KM",
          copiedLabel: "CAAA…D2KM",
          labelTranslate: "no",
          errorLabel: "Copy failed",
          srOnlyLabel: " Copy connected wallet address",
        }),
      );
    });

    const button = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "translate-copy-btn",
    );
    expect(button).not.toBeNull();
    expect(button?.getAttribute("translate")).toBeNull();

    const spansIdle = findElements(button!, (el) => el.tagName === "SPAN");
    expect(spansIdle[0]?.textContent).toBe("CAAA…D2KM");
    expect(spansIdle[0]?.getAttribute("translate")).toBe("no");
    expect(spansIdle[1]?.textContent).toBe(" Copy connected wallet address");
    expect(spansIdle[1]?.getAttribute("translate")).toBeNull();

    // Copied state keeps translate="no" on the address label
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    const spansCopied = findElements(button!, (el) => el.tagName === "SPAN");
    expect(spansCopied[0]?.textContent).toBe("CAAA…D2KM");
    expect(spansCopied[0]?.getAttribute("translate")).toBe("no");
    expect(spansCopied[1]?.getAttribute("translate")).toBeNull();

    // Error state removes translate="no" so "Copy failed" remains translatable
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    const spansError = findElements(button!, (el) => el.tagName === "SPAN");
    expect(spansError[0]?.textContent).toBe("Copy failed");
    expect(spansError[0]?.getAttribute("translate")).toBeNull();
    expect(spansError[1]?.getAttribute("translate")).toBeNull();
  });
});
