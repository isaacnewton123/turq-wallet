import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import { PlatformAdapterProvider, SendSignView, TokenDetailSheet } from "../../index";
import { formatRelativeActivityTime } from "../token-detail-sheet";
import { FakeEvent, findElement, findElements, setInputValue } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";
import type { BalanceEntry, WalletActivityItem } from "../../types";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RECIPIENT_G = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const CUSTOM_SAC = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

const MOCK_XDR_LOADER = vi.fn(async () => ({
  encodeTypedScVal: vi.fn((_type: string, value: string) => ({ value })),
})) as unknown as ReturnType<typeof createMockPlatformAdapter>["services"]["loadStellarXdr"];

const DEFAULT_BALANCES: BalanceEntry[] = [
  {
    asset: "XLM",
    sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
    amount_stroops: "1000000000",
    display: "100.0000000",
  },
  {
    asset: "USDC",
    sac_address: stroops.USDC_SAC_TESTNET,
    amount_stroops: "0",
    display: "0.0000000",
  },
];

const DEFAULT_WALLET = createWalletTestSlices({
  accountInfo: makeAccountInfo({ c_address: WALLET_C, balances: DEFAULT_BALANCES }),
});

describe("SendSignView streamlined UX and guards", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    dom = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await dom.cleanup();
  });

  function mount(node: React.ReactNode) {
    act(() => {
      dom.root.render(node);
    });
    return dom.container;
  }

  it("removes ML-DSA-65, Soroban, and C…/G… jargon from primary headings, subtitles, labels, and placeholders", () => {
    const step1Html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(step1Html).not.toContain("ML-DSA-65");
    expect(step1Html).not.toContain("Soroban");
    expect(step1Html).not.toContain("C…");
    expect(step1Html).not.toContain("G…");

    const step2KnownHtml = renderToStaticMarkup(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(step2KnownHtml).not.toContain("ML-DSA-65");
    expect(step2KnownHtml).not.toContain("Soroban");
    expect(step2KnownHtml).toContain("Approved and signed privately on your device.");
    expect(step2KnownHtml).toContain('placeholder="Paste Stellar wallet address"');
    // Primary hint is plain language; G… and C… prefixes live inside TechDetails
    expect(step2KnownHtml).toContain("Paste any Stellar wallet address.");
    expect(step2KnownHtml).toContain('data-testid="recipient-format-details"');
    const techDetailsMatch = step2KnownHtml.match(
      /<details[^>]*data-testid="recipient-format-details"[^>]*>([\s\S]*?)<\/details>/,
    );
    expect(techDetailsMatch).not.toBeNull();
    expect(techDetailsMatch?.[1]).toContain("G…");
    expect(techDetailsMatch?.[1]).toContain("C…");
    const withoutTechDetails = step2KnownHtml.replace(
      /<details[^>]*data-testid="recipient-format-details"[^>]*>[\s\S]*?<\/details>/,
      "",
    );
    expect(withoutTechDetails).not.toContain("G…");
    expect(withoutTechDetails).not.toContain("C…");
    // Optional note helper text clarifies local-only storage
    expect(step2KnownHtml).toContain(
      "Saved only in your local wallet activity. Not sent on-chain.",
    );

    const step2CustomHtml = renderToStaticMarkup(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: { searchParams: new URLSearchParams(`asset=${CUSTOM_SAC}`) },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(step2CustomHtml).not.toContain("ML-DSA-65");
    expect(step2CustomHtml).not.toContain("Soroban");
    expect(step2CustomHtml).toContain('placeholder="Paste Stellar token address"');
    expect(step2CustomHtml).toContain("Paste the token address from the issuer or app.");
    expect(step2CustomHtml).toContain('data-testid="custom-token-format-details"');
    const customTechMatch = step2CustomHtml.match(
      /<details[^>]*data-testid="custom-token-format-details"[^>]*>([\s\S]*?)<\/details>/,
    );
    expect(customTechMatch).not.toBeNull();
    expect(customTechMatch?.[1]).toContain("56-character");
    expect(customTechMatch?.[1]).toContain("C…");
    const customWithoutTechDetails = step2CustomHtml
      .replace(
        /<details[^>]*data-testid="custom-token-format-details"[^>]*>[\s\S]*?<\/details>/,
        "",
      )
      .replace(/<details[^>]*data-testid="recipient-format-details"[^>]*>[\s\S]*?<\/details>/, "");
    expect(customWithoutTechDetails).not.toContain("56-character");
    expect(customWithoutTechDetails).not.toContain("starts with C");
    expect(customWithoutTechDetails).not.toContain("C…");
    expect(customWithoutTechDetails).not.toContain("G…");
  });

  it("renders a single token-change button and a single balance readout in Step 2", () => {
    const container = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const backButtons = findElements(
      container,
      (el) => el.getAttribute("data-testid") === "send-back-to-tokens",
    );
    expect(backButtons).toHaveLength(1);
    expect(container.textContent).not.toContain("Choose another token");
    expect(container.textContent).not.toContain("Balance:");
    expect(container.textContent).toContain("Available: 100.00 XLM");
  });

  it("shows an inline zero-balance guard with a working Get free test XLM shortcut and blocks zero-balance submission", async () => {
    const fundFromFaucet = vi.fn(async () => {});
    const requestTxApproval = vi.fn(async () => null);
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({
        c_address: WALLET_C,
        balances: [
          {
            asset: "XLM",
            sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
            amount_stroops: "0",
            display: "0.0000000",
          },
        ],
      }),
      fundFromFaucet,
      requestTxApproval,
    });

    const container = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={wallet}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const guard = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-zero-balance-guard",
    );
    expect(guard).not.toBeNull();

    const faucetBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-faucet-btn",
    );
    expect(faucetBtn).not.toBeNull();
    expect(faucetBtn?.textContent).toContain("Get free test XLM");

    // Clicking the faucet shortcut invokes fundFromFaucet
    await act(async () => {
      faucetBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(fundFromFaucet).toHaveBeenCalledTimes(1);

    // Submitting with valid recipient and amount is blocked by zero-balance guard
    const recipientInput = findElement(container, (el) => el.id === "transfer-recipient");
    const amountInput = findElement(container, (el) => el.id === "transfer-amount");
    const form = findElement(container, (el) => el.tagName === "FORM");

    act(() => {
      setInputValue(recipientInput, RECIPIENT_G);
      setInputValue(amountInput, "5");
    });

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(requestTxApproval).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Your XLM balance is 0");
  });

  it("blocks over-balance known-token transfers while allowing off-list custom contract transfers", async () => {
    const requestTxApproval = vi.fn(async () => null);
    const wallet = createWalletTestSlices({
      accountInfo: makeAccountInfo({
        c_address: WALLET_C,
        balances: [
          {
            asset: "XLM",
            sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
            amount_stroops: "50000000", // 5 XLM
            display: "5.0000000",
          },
        ],
      }),
      requestTxApproval,
    });

    const container = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={wallet}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const recipientInput = findElement(container, (el) => el.id === "transfer-recipient");
    const amountInput = findElement(container, (el) => el.id === "transfer-amount");
    const form = findElement(container, (el) => el.tagName === "FORM");

    act(() => {
      setInputValue(recipientInput, RECIPIENT_G);
      setInputValue(amountInput, "10");
    });

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(requestTxApproval).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Amount exceeds your available balance of 5.00 XLM.");

    // Unmount and verify off-list custom contract is NOT blocked by zero tracked balance
    await dom.cleanup();
    dom = createFakeDomMount({ createRoot, act });

    const customContainer = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: { searchParams: new URLSearchParams(`asset=${CUSTOM_SAC}`) },
          services: { loadStellarXdr: MOCK_XDR_LOADER },
        })}
      >
        <WalletTestProvider value={wallet}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(
      findElement(
        customContainer,
        (el) => el.getAttribute("data-testid") === "send-zero-balance-guard",
      ),
    ).toBeNull();

    const customRecipient = findElement(customContainer, (el) => el.id === "transfer-recipient");
    const customAmount = findElement(customContainer, (el) => el.id === "transfer-amount");
    const customForm = findElement(customContainer, (el) => el.tagName === "FORM");

    act(() => {
      setInputValue(customRecipient, RECIPIENT_G);
      setInputValue(customAmount, "2");
    });

    await act(async () => {
      customForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestTxApproval).toHaveBeenCalledTimes(1);
    expect(requestTxApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: CUSTOM_SAC,
        method: "transfer",
      }),
    );
  });

  it("keeps focus on send-faucet-btn with aria-disabled while busy and hands focus to recipientRef or amountRef when balance becomes positive", async () => {
    let resolveFaucet!: () => void;
    const fundFromFaucet = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFaucet = resolve;
        }),
    );
    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`) },
    });

    const renderWithBalance = (amountStroops: string) => (
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider
          value={createWalletTestSlices({
            accountInfo: makeAccountInfo({
              c_address: WALLET_C,
              balances: [
                {
                  asset: "XLM",
                  sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
                  amount_stroops: amountStroops,
                  display: amountStroops === "0" ? "0.0000000" : "100.0000000",
                },
              ],
            }),
            fundFromFaucet,
          })}
        >
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>
    );

    const container = mount(renderWithBalance("0"));

    const guard = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-zero-balance-guard",
    );
    expect(guard).not.toBeNull();
    expect(guard?.getAttribute("role")).toBe("status");
    expect(guard?.getAttribute("aria-live")).toBe("polite");
    expect(guard?.getAttribute("aria-atomic")).toBe("true");

    const faucetBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-faucet-btn",
    );
    expect(faucetBtn).not.toBeNull();
    faucetBtn!.focus();
    expect(dom.doc.activeElement).toBe(faucetBtn);

    // Activate faucet button -> uses aria-disabled (not native disabled) and retains focus while busy.
    await act(async () => {
      faucetBtn!.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    expect(fundFromFaucet).toHaveBeenCalledTimes(1);
    expect(faucetBtn!.disabled).toBe(false);
    expect(faucetBtn!.getAttribute("aria-disabled")).toBe("true");
    expect(dom.doc.activeElement).toBe(faucetBtn);

    // Duplicate click while faucetBusy is ignored.
    await act(async () => {
      faucetBtn!.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(fundFromFaucet).toHaveBeenCalledTimes(1);

    // Balance becomes positive while recipient is empty -> focus moves to recipientRef.
    await act(async () => {
      resolveFaucet();
      await Promise.resolve();
      dom.root.render(renderWithBalance("1000000000"));
    });

    const recipientInput = findElement(container, (el) => el.id === "transfer-recipient");
    const amountInput = findElement(container, (el) => el.id === "transfer-amount");
    expect(recipientInput).not.toBeNull();
    expect(amountInput).not.toBeNull();
    expect(dom.doc.activeElement).toBe(recipientInput);
    expect(guard?.className).toBe("sr-only");
    expect(guard?.getAttribute("data-testid")).toBeNull();

    // Re-enter zero balance with recipient already filled -> focus moves to amountRef when guard clears.
    await act(async () => {
      setInputValue(recipientInput, RECIPIENT_G);
      dom.root.render(renderWithBalance("0"));
    });

    const faucetBtn2 = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-faucet-btn",
    );
    expect(faucetBtn2).not.toBeNull();
    faucetBtn2!.focus();
    expect(dom.doc.activeElement).toBe(faucetBtn2);

    await act(async () => {
      dom.root.render(renderWithBalance("1000000000"));
    });
    expect(dom.doc.activeElement).toBe(amountInput);

    // If guard clears while focus is on an unrelated control, focus stays on that control.
    await act(async () => {
      dom.root.render(renderWithBalance("0"));
    });
    const backBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-back-to-tokens",
    );
    expect(backBtn).not.toBeNull();
    backBtn!.focus();
    expect(dom.doc.activeElement).toBe(backBtn);

    await act(async () => {
      dom.root.render(renderWithBalance("1000000000"));
    });
    expect(dom.doc.activeElement).toBe(backBtn);
  });

  it("shows a paused-wallet banner with Unpause wallet action and blocks transfer submission when accountInfo.is_frozen is true", async () => {
    const openFreezeModal = vi.fn();
    const requestTxApproval = vi.fn(async () => null);
    const announceNotice = vi.fn();
    const adapter = createMockPlatformAdapter({
      navigation: {
        searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
      },
      services: { loadStellarXdr: MOCK_XDR_LOADER },
    });

    const renderWithFrozen = (isFrozen: boolean) => (
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider
          value={createWalletTestSlices({
            accountInfo: makeAccountInfo({
              c_address: WALLET_C,
              is_frozen: isFrozen,
              balances: DEFAULT_BALANCES,
            }),
            openFreezeModal,
            requestTxApproval,
            announceNotice,
          })}
        >
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>
    );

    const container = mount(renderWithFrozen(true));

    const pausedGuard = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-paused-guard",
    );
    expect(pausedGuard).not.toBeNull();
    expect(pausedGuard?.getAttribute("role")).toBe("alert");
    expect(pausedGuard?.getAttribute("aria-live")).toBe("assertive");
    expect(pausedGuard?.getAttribute("aria-atomic")).toBe("true");
    expect(pausedGuard?.textContent).toContain("Outgoing transfers are paused");

    const unpauseBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-unpause-btn",
    );
    expect(unpauseBtn).not.toBeNull();
    expect(unpauseBtn?.textContent).toContain("Unpause wallet");

    await act(async () => {
      unpauseBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(openFreezeModal).toHaveBeenCalledTimes(1);

    const submitBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    expect(submitBtn).not.toBeNull();
    expect(submitBtn?.disabled).toBe(false);
    expect(submitBtn?.getAttribute("aria-disabled")).toBe("true");
    expect(submitBtn?.getAttribute("aria-describedby")).toBe("send-paused-guard-desc");

    const recipientInput = findElement(container, (el) => el.id === "transfer-recipient");
    const amountInput = findElement(container, (el) => el.id === "transfer-amount");
    const form = findElement(container, (el) => el.tagName === "FORM");

    act(() => {
      setInputValue(recipientInput, RECIPIENT_G);
      setInputValue(amountInput, "5");
    });

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(requestTxApproval).not.toHaveBeenCalled();
    expect(announceNotice).toHaveBeenCalledWith(
      "error",
      "Wallet is paused. Unpause your wallet before sending tokens.",
    );
    expect(dom.doc.activeElement).toBe(unpauseBtn);

    // Unpausing clears the banner and hands focus to amountInput (since recipient is filled)
    await act(async () => {
      dom.root.render(renderWithFrozen(false));
    });

    expect(pausedGuard?.className).toBe("sr-only");
    expect(pausedGuard?.getAttribute("data-testid")).toBeNull();
    expect(submitBtn?.getAttribute("aria-disabled")).toBeNull();
    expect(submitBtn?.getAttribute("aria-describedby")).toBeNull();
    expect(dom.doc.activeElement).toBe(amountInput);
  });

  it("omits false 0.00 balance and percentage presets for custom tokens while keeping them for known tokens", () => {
    const customContainer = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: { searchParams: new URLSearchParams(`asset=${CUSTOM_SAC}`) },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(customContainer.textContent).not.toContain("Available: 0.00");
    expect(customContainer.textContent).toContain("Balance not tracked");
    expect(
      findElements(customContainer, (el) =>
        (el.getAttribute("data-testid") ?? "").startsWith("amount-preset-"),
      ),
    ).toHaveLength(0);

    // Known token with positive balance keeps readout and enabled presets
    const knownContainer = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(knownContainer.textContent).toContain("Available: 100.00 XLM");
    const knownPresets = findElements(knownContainer, (el) =>
      (el.getAttribute("data-testid") ?? "").startsWith("amount-preset-"),
    );
    expect(knownPresets).toHaveLength(4);
    expect(knownPresets.every((btn) => btn.disabled === false)).toBe(true);

    // Known token with zero balance keeps readout and disabled presets
    const zeroKnownContainer = mount(
      <PlatformAdapterProvider
        adapter={createMockPlatformAdapter({
          navigation: {
            searchParams: new URLSearchParams(`asset=${stroops.USDC_SAC_TESTNET}`),
          },
        })}
      >
        <WalletTestProvider value={DEFAULT_WALLET}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(zeroKnownContainer.textContent).toContain("Available: 0.00 USDC");
    const zeroPresets = findElements(zeroKnownContainer, (el) =>
      (el.getAttribute("data-testid") ?? "").startsWith("amount-preset-"),
    );
    expect(zeroPresets).toHaveLength(4);
    expect(zeroPresets.every((btn) => btn.disabled === true)).toBe(true);
  });
});

describe("TokenDetailSheet progressive disclosure and activity parity", () => {
  it("collapses the 56-char contract ID inside TechDetails with Copy and Explorer actions", () => {
    const token: BalanceEntry = {
      asset: "XLM",
      sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "50000000",
      display: "5.0000000",
    };

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
        <WalletTestProvider value={DEFAULT_WALLET}>
          <TokenDetailSheet token={token} onClose={vi.fn()} />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const detailsMatch = html.match(
      /<details\b([^>]*data-testid="token-detail-tech-details"[^>]*)>([\s\S]*?)<\/details>/,
    );
    expect(detailsMatch).not.toBeNull();
    const detailsAttrs = detailsMatch?.[1] ?? "";
    const detailsInner = detailsMatch?.[2] ?? "";

    // Collapsed by default
    expect(detailsAttrs).not.toMatch(/\bopen\b/);
    // Contains contract address, Copy button, and Explorer link inside the disclosure panel
    expect(detailsInner).toContain('data-testid="token-detail-contract-address"');
    expect(detailsInner).toContain(stroops.NATIVE_XLM_SAC_TESTNET);
    expect(detailsInner).toContain('data-testid="token-detail-copy-contract"');
    expect(detailsInner).toContain(
      stroops.stellarExpertContractUrl(stroops.NATIVE_XLM_SAC_TESTNET),
    );
  });

  it("renders activity rows with signed formatted amounts, relative timestamps, and labeled Receipt links", () => {
    const token: BalanceEntry = {
      asset: "XLM",
      sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "50000000",
      display: "5.0000000",
    };
    const txOut = "a".repeat(64);
    const txIn = "b".repeat(64);
    const activity: WalletActivityItem[] = [
      {
        id: "act-out",
        kind: "transfer",
        summary: "Sent 10 XLM to Alice",
        status: "APPROVED_SETTLED",
        direction: "out",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "100000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: txOut,
        ledger: 100,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-01T12:00:00Z",
      },
      {
        id: "act-in",
        kind: "transfer",
        summary: "Received 25 XLM from Bob",
        status: "APPROVED_SETTLED",
        direction: "in",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "250000000",
        symbol: "",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: txIn,
        ledger: 101,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-02T12:00:00Z",
      },
    ];

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
        <WalletTestProvider
          value={createWalletTestSlices({
            accountInfo: makeAccountInfo({ c_address: WALLET_C, balances: DEFAULT_BALANCES }),
            activity,
          })}
        >
          <TokenDetailSheet token={token} onClose={vi.fn()} />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain("-10.00 XLM");
    expect(html).toContain("+25.00 XLM");
    expect(html).toContain('<time dateTime="2026-01-01T12:00:00Z">');
    expect(html).toContain('<time dateTime="2026-01-02T12:00:00Z">');
    expect(html).toContain(`href="${stroops.stellarExpertTxUrl(txOut)}"`);
    expect(html).toContain(`href="${stroops.stellarExpertTxUrl(txIn)}"`);
    expect(html).toContain("Receipt<span");
  });

  it("formats relative activity timestamps across units and returns empty string for invalid dates", () => {
    const now = Date.parse("2026-06-15T12:00:00Z");
    expect(formatRelativeActivityTime("2026-06-15T11:59:40Z", now)).toBe("Just now");
    expect(formatRelativeActivityTime("2026-06-15T11:55:00Z", now)).toMatch(/5/);
    expect(formatRelativeActivityTime("2026-06-15T09:00:00Z", now)).toMatch(/3/);
    expect(formatRelativeActivityTime("2026-06-13T12:00:00Z", now)).toMatch(/2/);
    expect(formatRelativeActivityTime("not-a-date", now)).toBe("");
  });

  it("keeps contract copy feedback inside the dialog without calling announceNotice and applies touch-target-24 to Receipt, Explorer, and contract Copy controls", async () => {
    vi.useFakeTimers();
    const dom = createFakeDomMount({ createRoot, act });
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();

    const token: BalanceEntry = {
      asset: "XLM",
      sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "50000000",
      display: "5.0000000",
    };
    const activity: WalletActivityItem[] = [
      {
        id: "act-out",
        kind: "transfer",
        summary: "Sent 10 XLM to Alice",
        status: "APPROVED_SETTLED",
        direction: "out",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "100000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: "a".repeat(64),
        ledger: 100,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-01T12:00:00Z",
      },
    ];

    try {
      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
            <WalletTestProvider
              value={createWalletTestSlices({
                accountInfo: makeAccountInfo({ c_address: WALLET_C, balances: DEFAULT_BALANCES }),
                activity,
                announceNotice,
              })}
            >
              <TokenDetailSheet token={token} onClose={vi.fn()} />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
        await Promise.resolve();
      });

      const dialog = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "token-detail-sheet",
      );
      expect(dialog).not.toBeNull();

      const receiptLink = findElement(
        dialog!,
        (el) => el.tagName === "A" && el.textContent.includes("Receipt"),
      );
      const explorerLink = findElement(
        dialog!,
        (el) => el.tagName === "A" && el.textContent.includes("Explorer"),
      );
      const copyButton = findElement(
        dialog!,
        (el) => el.getAttribute("data-testid") === "token-detail-copy-contract",
      );
      const liveStatus = findElement(dialog!, (el) => el.getAttribute("role") === "status");

      expect(receiptLink).not.toBeNull();
      expect(receiptLink!.className).toContain("touch-target-24");
      expect(receiptLink!.textContent.trim()).toBe("Receipt for Sent 10 XLM to Alice");

      expect(explorerLink).not.toBeNull();
      expect(explorerLink!.className).toContain("touch-target-24");
      expect(explorerLink!.textContent.trim()).toBe("Explorer");

      expect(copyButton).not.toBeNull();
      expect(copyButton!.className).toContain("touch-target-24");

      expect(liveStatus).not.toBeNull();
      expect(liveStatus!.getAttribute("aria-live")).toBe("polite");
      expect(liveStatus!.getAttribute("aria-atomic")).toBe("true");
      expect(liveStatus!.textContent).toBe("");

      // First click succeeds -> in-modal label and live region update, zero global toasts
      await act(async () => {
        copyButton!.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(stroops.NATIVE_XLM_SAC_TESTNET);
      expect(copyButton!.getAttribute("data-copy-status")).toBe("copied");
      expect(copyButton!.textContent).toContain("Copied");
      expect(liveStatus!.textContent).toBe("Token contract address copied.");
      expect(announceNotice).not.toHaveBeenCalled();

      // Repeat click toggles trailing no-break space for screen-reader re-announcement
      await act(async () => {
        copyButton!.click();
        await Promise.resolve();
      });
      expect(copyButton!.getAttribute("data-copy-status")).toBe("copied");
      expect(liveStatus!.textContent).toBe("Token contract address copied.\u00A0");
      expect(announceNotice).not.toHaveBeenCalled();

      // Clipboard denial -> in-modal error label and live region update, zero global toasts
      await act(async () => {
        copyButton!.click();
        await Promise.resolve();
      });
      expect(copyButton!.getAttribute("data-copy-status")).toBe("error");
      expect(copyButton!.textContent).toContain("Copy failed");
      expect(liveStatus!.textContent.trim()).toBe(
        "Could not copy token contract address. Select and copy it manually.",
      );
      expect(announceNotice).not.toHaveBeenCalled();
    } finally {
      await dom.cleanup();
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
