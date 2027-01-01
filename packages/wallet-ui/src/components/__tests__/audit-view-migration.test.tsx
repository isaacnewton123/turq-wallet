import React, { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformAdapterProvider, type PlatformStellarXdr } from "../../context/platform-adapter";
import { type FakeElement, findElement, findElements, setInputValue } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import {
  MOCK_RELAYER_ADDRESS,
  createMockPlatformAdapter,
  makeAccountInfo,
} from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";
import type { ClassicAuditReport } from "../../types";
import { AuditView } from "../views/audit-view";

const FROZEN_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAuditReport(overrides?: Partial<ClassicAuditReport>): ClassicAuditReport {
  return {
    g_address: MOCK_RELAYER_ADDRESS,
    network: "stellar:testnet",
    exposure_tier: "EXPOSED_ACTIVE_ED25519",
    quantum_vulnerable: true,
    master_key_weight: 1,
    thresholds: { low: 1, med: 1, high: 1 },
    ed25519_signers_count: 1,
    outbound_tx_count_sampled: 4,
    xlm_balance_stroops: "100000000",
    xlm_reserve_stroops: "10000000",
    xlm_migratable_stroops: "90000000",
    assets: [
      {
        code: "FROZEN",
        issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        sac_address: FROZEN_SAC,
        sac_deployed: true,
        balance_stroops: "50000000",
        migratable_stroops: "0",
        flags: {
          auth_required: false,
          auth_revocable: true,
          auth_clawback_enabled: false,
          auth_immutable: false,
        },
        trustline_authorized: false,
        blocking_reasons: ["TRUSTLINE_FROZEN"],
      },
    ],
    recommended_action: "Move 9 XLM to your Turq wallet.",
    recommended_action_plain: "Move 9 XLM to your Turq wallet.",
    ...overrides,
  };
}

function blurInput(input: FakeElement | null): void {
  if (!input) {
    throw new Error("blurInput: input element is null");
  }
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) {
    throw new Error("blurInput: missing __reactProps$ handler on input element");
  }
  const onBlur = (input as unknown as Record<string, { onBlur?: () => void }>)[reactPropsKey]
    ?.onBlur;
  onBlur?.();
}

function makeMockXdr(): PlatformStellarXdr {
  return {
    encodeTypedScVal: vi.fn(),
    buildClassicMigrationXdrAndCli: vi.fn(({ amountStroops }) => ({
      unsignedXdrB64: `UNSIGNED_XDR_${amountStroops.toString()}`,
      cliCommand: `stellar contract invoke --amount ${amountStroops.toString()}`,
    })),
  } as unknown as PlatformStellarXdr;
}

describe("AuditView migration state machine & live destination balance card", () => {
  let env: FakeDomMountEnv<Root>;

  beforeEach(() => {
    env = createFakeDomMount<Root>({ createRoot, act });
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("shows active loading state for ?g= audits and disables zero-balance tokens in Step 1", async () => {
    const auditDeferred = createDeferred<ClassicAuditReport>();
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount: vi.fn(() => auditDeferred.promise) },
        loadStellarXdr: vi.fn(() => xdrDeferred.promise),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices()}>
            <AuditView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const submitBtn = findElement(
      env.container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    expect(submitBtn?.textContent).toContain("Checking…");
    expect(submitBtn?.getAttribute("disabled")).not.toBeNull();
    const auditLoadingIndicator = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "audit-loading-indicator",
    );
    expect(auditLoadingIndicator).not.toBeNull();
    expect(auditLoadingIndicator?.getAttribute("role")).toBe("status");
    expect(auditLoadingIndicator?.getAttribute("aria-live")).toBe("polite");

    // Resolve audit report -> loading indicator clears, XDR loading status is polite, zero-balance FROZEN radio is disabled
    await act(async () => {
      auditDeferred.resolve(makeAuditReport());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(submitBtn?.textContent).toContain("Check account");
    expect(submitBtn?.getAttribute("disabled")).toBeNull();
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "audit-loading-indicator",
      ),
    ).toBeNull();

    const xdrLoadingStatus = findElement(
      env.container,
      (el) =>
        el.getAttribute("role") === "status" &&
        el.textContent.includes("Preparing your unsigned transfer…"),
    );
    expect(xdrLoadingStatus).not.toBeNull();
    expect(xdrLoadingStatus?.getAttribute("aria-live")).toBe("polite");

    await act(async () => {
      xdrDeferred.resolve(makeMockXdr());
      await Promise.resolve();
      await Promise.resolve();
    });

    const radios = findElements(
      env.container,
      (el) => el.tagName === "INPUT" && el.getAttribute("type") === "radio",
    );
    const getRadioValue = (el: { value?: string; getAttribute: (name: string) => string | null }) =>
      el.value || el.getAttribute("value");
    const xlmRadio = radios.find(
      (r) => getRadioValue(r) === adapter.services.stroops.NATIVE_XLM_SAC_TESTNET,
    );
    const frozenRadio = radios.find((r) => getRadioValue(r) === FROZEN_SAC);
    expect(xlmRadio).toBeDefined();
    expect(frozenRadio).toBeDefined();
    expect(xlmRadio?.getAttribute("disabled")).toBeNull();
    expect(frozenRadio?.getAttribute("disabled")).not.toBeNull();
  });

  it("shows actionable error and working Retry button when loadStellarXdr fails", async () => {
    const loadStellarXdr = vi
      .fn()
      .mockRejectedValueOnce(new Error("WASM bundle unavailable"))
      .mockResolvedValueOnce(makeMockXdr());

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeAuditReport()) },
        loadStellarXdr,
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices()}>
            <AuditView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const errorBox = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-xdr-error",
    );
    expect(errorBox?.textContent).toContain("WASM bundle unavailable");
    expect(errorBox?.getAttribute("role")).toBe("alert");
    expect(errorBox?.getAttribute("aria-live")).toBe("assertive");

    const retryBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-retry-xdr-button",
    );
    expect(retryBtn).not.toBeNull();

    retryBtn!.focus();
    expect(env.doc.activeElement).toBe(retryBtn);

    await act(async () => {
      retryBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadStellarXdr).toHaveBeenCalledTimes(2);
    expect(
      findElement(env.container, (el) => el.getAttribute("data-testid") === "migration-xdr-error"),
    ).toBeNull();
    const copyTransferBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "copy-unsigned-transfer-button",
    );
    expect(copyTransferBtn).not.toBeNull();
    expect(env.doc.activeElement).not.toBeNull();
    expect(env.doc.activeElement).not.toBe(env.doc.body);
    expect(env.doc.activeElement?.isConnected).toBe(true);
    const amountInput = findElement(
      env.container,
      (el) => el.tagName === "INPUT" && el.getAttribute("id") === "migrate-amount-units",
    );
    expect(amountInput).not.toBeNull();
    expect(env.doc.activeElement === amountInput || env.doc.activeElement === copyTransferBtn).toBe(
      true,
    );
  });

  it("does not steal focus when leaving xdr-error from a connected control and re-announces repeated retry failures", async () => {
    const retryDeferred = createDeferred<PlatformStellarXdr>();
    const loadStellarXdr = vi
      .fn()
      .mockRejectedValueOnce(new Error("WASM bundle unavailable"))
      .mockImplementationOnce(() => retryDeferred.promise);

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeAuditReport()) },
        loadStellarXdr,
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices()}>
            <AuditView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const errorBox = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-xdr-error",
    );
    expect(errorBox).not.toBeNull();
    expect(errorBox?.getAttribute("role")).toBe("alert");
    expect(errorBox?.getAttribute("aria-live")).toBe("assertive");

    // Focus Retry button and click -> transitions through loading-xdr and restores focus to amount input
    const retryBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-retry-xdr-button",
    );
    expect(retryBtn).not.toBeNull();
    retryBtn!.focus();

    await act(async () => {
      retryBtn!.click();
      await Promise.resolve();
    });

    const amountInput = findElement(
      env.container,
      (el) => el.tagName === "INPUT" && el.getAttribute("id") === "migrate-amount-units",
    );
    expect(amountInput).not.toBeNull();
    expect(env.doc.activeElement === amountInput).toBe(true);
    expect(
      findElement(env.container, (el) => el.getAttribute("data-testid") === "migration-xdr-error"),
    ).toBeNull();
    expect(
      findElement(
        env.container,
        (el) =>
          el.getAttribute("role") === "status" &&
          el.getAttribute("aria-live") === "polite" &&
          el.textContent.includes("Preparing your unsigned transfer…"),
      ),
    ).not.toBeNull();

    // Second failure with the same message re-populates the assertive StatusMessage
    await act(async () => {
      retryDeferred.reject(new Error("WASM bundle unavailable"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const repeatedErrorBox = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-xdr-error",
    );
    expect(repeatedErrorBox).not.toBeNull();
    expect(repeatedErrorBox?.getAttribute("role")).toBe("alert");
    expect(repeatedErrorBox?.getAttribute("aria-live")).toBe("assertive");
    expect(repeatedErrorBox?.textContent).toContain("WASM bundle unavailable");

    // Leaving xdr-error while focus is on another connected control (gAddress input) must not steal focus
    const gAddressInput = findElement(
      env.container,
      (el) => el.tagName === "INPUT" && el.getAttribute("id") === "audit-g-input",
    );
    expect(gAddressInput).not.toBeNull();
    gAddressInput!.focus();
    expect(env.doc.activeElement === gAddressInput).toBe(true);

    const amountPropsKey = Object.keys(amountInput!).find((k) => k.startsWith("__reactProps$"));
    const amountOnChange = amountPropsKey
      ? (
          amountInput as unknown as Record<
            string,
            { onChange?: (e: { target: { value: string } }) => void }
          >
        )[amountPropsKey]?.onChange
      : undefined;
    expect(amountOnChange).toBeTypeOf("function");

    await act(async () => {
      amountOnChange!({ target: { value: "" } });
      await Promise.resolve();
    });

    expect(
      findElement(env.container, (el) => el.getAttribute("data-testid") === "migration-xdr-error"),
    ).toBeNull();
    expect(env.doc.activeElement === gAddressInput).toBe(true);
  });

  it("refreshes both Turq wallet state and classic audit with spin state, toast, and live MigrationDestinationCard without re-rendering AuditView on unrelated WalletDataContext updates", async () => {
    const refreshWalletDeferred = createDeferred<void>();
    const reauditDeferred = createDeferred<ClassicAuditReport>();
    const announceNotice = vi.fn();
    const refreshWalletState = vi.fn(() => refreshWalletDeferred.promise);
    const auditClassicAccount = vi
      .fn()
      .mockResolvedValueOnce(makeAuditReport())
      .mockReturnValueOnce(reauditDeferred.promise);

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount },
        loadStellarXdr: vi.fn(async () => makeMockXdr()),
      },
    });

    const nativeXlmSac = adapter.services.stroops.NATIVE_XLM_SAC_TESTNET;
    const baseSlices = createWalletTestSlices({
      refreshWalletState,
      announceNotice,
    });
    const initialAccountInfo = makeAccountInfo({
      balances: [
        {
          asset: "XLM",
          sac_address: nativeXlmSac,
          amount_stroops: "50000000",
          display: "5.0000000 XLM",
        },
      ],
    });

    let auditViewRenders = 0;
    const TrackedAuditView = memo(function TrackedAuditView() {
      auditViewRenders += 1;
      return AuditView();
    });

    const renderWithData = (accountInfo = initialAccountInfo, pendingCount = 0) => (
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider
          auth={baseSlices}
          ui={baseSlices}
          actions={baseSlices}
          data={{ accountInfo, approvals: [], pendingCount, activity: [] }}
        >
          <TrackedAuditView />
        </WalletTestProvider>
      </PlatformAdapterProvider>
    );

    await act(async () => {
      env.root.render(renderWithData(initialAccountInfo, 0));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Destination card displays initial Turq XLM balance
    const destBalance = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-balance",
    );
    expect(destBalance?.textContent).toBe("5.00 XLM");

    // Unrelated WalletDataContext update updates MigrationDestinationCard without re-rendering AuditView
    const rendersBeforeDataUpdate = auditViewRenders;
    const updatedAccountInfo = makeAccountInfo({
      balances: [
        {
          asset: "XLM",
          sac_address: nativeXlmSac,
          amount_stroops: "140000000",
          display: "14.0000000 XLM",
        },
      ],
    });
    await act(async () => {
      env.root.render(renderWithData(updatedAccountInfo, 2));
    });
    expect(auditViewRenders).toBe(rendersBeforeDataUpdate);
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-destination-balance",
      )?.textContent,
    ).toBe("14.00 XLM");

    // Click Refresh balance -> button disabled with motion-safe:animate-spin
    const refreshBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-refresh-balance-button",
    );
    expect(refreshBtn).not.toBeNull();

    await act(async () => {
      refreshBtn!.click();
      await Promise.resolve();
    });

    expect(refreshBtn?.getAttribute("disabled")).not.toBeNull();
    expect(refreshBtn?.getAttribute("aria-busy")).toBe("true");
    expect(refreshBtn?.textContent).toContain("Refreshing…");
    const refreshIcon = findElement(refreshBtn!, (el) => el.tagName === "SVG");
    expect(refreshIcon?.getAttribute("class") ?? "").toContain("motion-safe:animate-spin");

    // Complete refresh -> button re-enabled, classic audit updated, toast emitted
    await act(async () => {
      refreshWalletDeferred.resolve();
      reauditDeferred.resolve(makeAuditReport({ xlm_migratable_stroops: "0" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenCalledWith("success", "Balances refreshed.", {
      durationMs: 2400,
    });
  });

  it("keeps Step 3 mounted with disabled copy action during empty-draft editing and validates empty drafts on blur", async () => {
    const xdrMod = makeMockXdr();
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeAuditReport()) },
        loadStellarXdr: vi.fn(async () => xdrMod),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices()}>
            <AuditView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const amountInput = findElement(env.container, (el) => el.id === "migrate-amount-units");
    expect(amountInput).not.toBeNull();
    expect(xdrMod.buildClassicMigrationXdrAndCli).toHaveBeenCalledTimes(1);

    // Clear amount while focused -> Step 3, destination card, and Refresh balance stay mounted
    act(() => {
      setInputValue(amountInput, "");
    });

    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-step3-panel",
      ),
    ).not.toBeNull();
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-destination-card",
      ),
    ).not.toBeNull();
    const refreshBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-refresh-balance-button",
    );
    expect(refreshBtn).not.toBeNull();
    expect(refreshBtn?.getAttribute("disabled")).toBeNull();

    // Empty focused draft suppresses premature error border/message and disables transfer copy
    expect(amountInput?.getAttribute("aria-invalid")).toBe("false");
    expect(amountInput?.getAttribute("aria-describedby")).toBeNull();
    expect(amountInput?.getAttribute("class") ?? "").not.toContain("border-danger");
    expect(findElement(env.container, (el) => el.id === "migrate-amount-units-error")).toBeNull();

    const copyBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "copy-unsigned-transfer-button",
    );
    expect(copyBtn).not.toBeNull();
    expect(copyBtn?.getAttribute("disabled")).not.toBeNull();
    expect(
      findElement(env.container, (el) => el.getAttribute("data-testid") === "migration-idle-hint")
        ?.textContent,
    ).toContain("Enter a valid amount in Step 2");
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-cli-command",
      ),
    ).toBeNull();
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-unsigned-xdr",
      ),
    ).toBeNull();

    // Blurring empty draft shows required error with ARIA linkage
    act(() => {
      blurInput(amountInput);
    });
    expect(amountInput?.getAttribute("aria-invalid")).toBe("true");
    expect(amountInput?.getAttribute("aria-describedby")).toBe("migrate-amount-units-error");
    expect(amountInput?.getAttribute("class") ?? "").toContain("border-danger");
    expect(
      findElement(env.container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter an amount to move.");

    // Did not call buildClassicMigrationXdrAndCli while amount was null
    expect(xdrMod.buildClassicMigrationXdrAndCli).toHaveBeenCalledTimes(1);
  });

  it("shows immediate inline errors for over-balance and malformed typing, clears stale copy state, and restores actions on valid input", async () => {
    const writeText = vi.fn(async () => {});
    const originalNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText } },
      configurable: true,
    });

    try {
      const xdrMod = makeMockXdr();
      const adapter = createMockPlatformAdapter({
        navigation: {
          pathname: "/audit",
          searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
        },
        services: {
          api: { auditClassicAccount: vi.fn(async () => makeAuditReport()) },
          loadStellarXdr: vi.fn(async () => xdrMod),
        },
      });

      await act(async () => {
        env.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={createWalletTestSlices()}>
              <AuditView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const amountInput = findElement(env.container, (el) => el.id === "migrate-amount-units");
      const copyBtn = findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "copy-unsigned-transfer-button",
      );
      expect(copyBtn?.getAttribute("disabled")).toBeNull();

      // Copy initial transfer so status becomes "copied"
      await act(async () => {
        copyBtn!.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith("UNSIGNED_XDR_90000000");
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("copied");

      // Typing an over-balance amount immediately shows error while keeping Step 3 mounted and clearing stale copy state
      await act(async () => {
        setInputValue(amountInput, "999");
        await Promise.resolve();
      });
      expect(amountInput?.getAttribute("aria-invalid")).toBe("true");
      expect(amountInput?.getAttribute("aria-describedby")).toBe("migrate-amount-units-error");
      expect(amountInput?.getAttribute("class") ?? "").toContain("border-danger");
      expect(
        findElement(env.container, (el) => el.id === "migrate-amount-units-error")?.textContent,
      ).toContain("exceeds the migratable balance");
      expect(
        findElement(
          env.container,
          (el) => el.getAttribute("data-testid") === "migration-step3-panel",
        ),
      ).not.toBeNull();
      expect(copyBtn?.getAttribute("disabled")).not.toBeNull();
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("idle");
      expect(
        findElement(
          env.container,
          (el) => el.getAttribute("data-testid") === "migration-idle-hint",
        ),
      ).not.toBeNull();
      expect(
        findElement(
          env.container,
          (el) => el.getAttribute("data-testid") === "migration-unsigned-xdr",
        ),
      ).toBeNull();

      // Typing a malformed non-empty amount immediately shows error without blur
      act(() => {
        setInputValue(amountInput, "abc");
      });
      expect(amountInput?.getAttribute("aria-invalid")).toBe("true");
      expect(
        findElement(env.container, (el) => el.id === "migrate-amount-units-error")?.textContent,
      ).toContain("Enter a valid number");
      expect(copyBtn?.getAttribute("disabled")).not.toBeNull();

      // Entering a valid amount clears error, re-enables Copy (still idle, not stale "copied"), and restores Advanced export
      act(() => {
        setInputValue(amountInput, "4");
      });
      expect(amountInput?.getAttribute("aria-invalid")).toBe("false");
      expect(amountInput?.getAttribute("aria-describedby")).toBeNull();
      expect(findElement(env.container, (el) => el.id === "migrate-amount-units-error")).toBeNull();
      expect(copyBtn?.getAttribute("disabled")).toBeNull();
      expect(copyBtn?.getAttribute("data-copy-status")).toBe("idle");
      expect(
        findElement(
          env.container,
          (el) => el.getAttribute("data-testid") === "migration-idle-hint",
        ),
      ).toBeNull();
      expect(
        findElement(
          env.container,
          (el) => el.getAttribute("data-testid") === "migration-unsigned-xdr",
        )?.textContent,
      ).toContain("UNSIGNED_XDR_40000000");
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
      });
    }
  });

  it("refreshes balances from Step 3 while amount is empty (idle) without unmounting Step 3", async () => {
    const refreshWalletDeferred = createDeferred<void>();
    const reauditDeferred = createDeferred<ClassicAuditReport>();
    const announceNotice = vi.fn();
    const refreshWalletState = vi.fn(() => refreshWalletDeferred.promise);
    const auditClassicAccount = vi
      .fn()
      .mockResolvedValueOnce(makeAuditReport())
      .mockReturnValueOnce(reauditDeferred.promise);

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/audit",
        searchParams: new URLSearchParams(`g=${MOCK_RELAYER_ADDRESS}`),
      },
      services: {
        api: { auditClassicAccount },
        loadStellarXdr: vi.fn(async () => makeMockXdr()),
      },
    });

    await act(async () => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider
            value={createWalletTestSlices({ refreshWalletState, announceNotice })}
          >
            <AuditView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const amountInput = findElement(env.container, (el) => el.id === "migrate-amount-units");
    act(() => {
      setInputValue(amountInput, "");
    });

    const refreshBtn = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-refresh-balance-button",
    );
    expect(refreshBtn).not.toBeNull();
    expect(refreshBtn?.getAttribute("disabled")).toBeNull();

    // Trigger refresh while transferState === "idle" and migrationPlan === null
    await act(async () => {
      refreshBtn!.click();
      await Promise.resolve();
    });

    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-step3-panel",
      ),
    ).not.toBeNull();
    expect(refreshBtn?.getAttribute("disabled")).not.toBeNull();
    expect(refreshBtn?.getAttribute("aria-busy")).toBe("true");
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "copy-unsigned-transfer-button",
      )?.getAttribute("disabled"),
    ).not.toBeNull();

    // Complete refresh -> restores refreshed migratable amount and ready state
    await act(async () => {
      refreshWalletDeferred.resolve();
      reauditDeferred.resolve(makeAuditReport({ xlm_migratable_stroops: "50000000" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);
    expect(announceNotice).toHaveBeenCalledWith("success", "Balances refreshed.", {
      durationMs: 2400,
    });
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "copy-unsigned-transfer-button",
      )?.getAttribute("disabled"),
    ).toBeNull();
    expect(
      findElement(
        env.container,
        (el) => el.getAttribute("data-testid") === "migration-unsigned-xdr",
      )?.textContent,
    ).toContain("UNSIGNED_XDR_50000000");
  });
});
