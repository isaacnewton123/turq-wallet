import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import { PlatformAdapterProvider, SendSignView, TokenDetailSheet } from "../../index";
import { formatRelativeActivityTime } from "../token-detail-sheet";
import {
  FakeElement,
  FakeEvent,
  findElement,
  findElements,
  setupFakeDom,
  type FakeDomEnv,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";
import type { BalanceEntry, WalletActivityItem } from "../../types";

function setInputValue(input: FakeElement | null, nextValue: string) {
  expect(input).not.toBeNull();
  if (!input) return;
  input.value = nextValue;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  expect(reactPropsKey).toBeTruthy();
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
  )[reactPropsKey!]?.onChange;
  onChange?.({ target: { value: nextValue } });
}

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RECIPIENT_G = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const CUSTOM_SAC = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

function makeAdapter(searchParams?: URLSearchParams) {
  return createMockPlatformAdapter({
    navigation: {
      searchParams: searchParams ?? new URLSearchParams(),
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      loadStellarXdr: vi.fn(async () => ({
        encodeTypedScVal: vi.fn((_type: string, value: string) => ({ value })),
      })) as unknown as ReturnType<typeof createMockPlatformAdapter>["services"]["loadStellarXdr"],
    },
  });
}

function makeWallet(overrides?: {
  balances?: BalanceEntry[];
  activity?: WalletActivityItem[];
  fundFromFaucet?: () => Promise<void>;
  requestTxApproval?: WalletTestSlices["requestTxApproval"];
}): WalletTestSlices {
  const balances: BalanceEntry[] = overrides?.balances ?? [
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

  return {
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    accountInfo: {
      c_address: WALLET_C,
      deployed: true,
      is_frozen: false,
      network: "testnet",
      ml_dsa_public_key_hex: "aa".repeat(32),
      max_per_tx_stroops: null,
      balances,
    },
    approvals: [],
    pendingCount: 0,
    activity: overrides?.activity ?? [],
    fundFromFaucet: overrides?.fundFromFaucet ?? vi.fn(async () => {}),
    requestTxApproval: overrides?.requestTxApproval ?? vi.fn(async () => null),
    announceNotice: vi.fn(),
  };
}

describe("SendSignView streamlined UX and guards", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
  });

  function mount(node: React.ReactNode) {
    const container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(node);
    });
    return container;
  }

  it("removes ML-DSA-65, Soroban, and C…/G… jargon from primary headings, subtitles, labels, and placeholders", () => {
    const step1Html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={makeAdapter()}>
        <WalletTestProvider value={makeWallet()}>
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
        adapter={makeAdapter(new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`))}
      >
        <WalletTestProvider value={makeWallet()}>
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
      <PlatformAdapterProvider adapter={makeAdapter(new URLSearchParams(`asset=${CUSTOM_SAC}`))}>
        <WalletTestProvider value={makeWallet()}>
          <SendSignView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(step2CustomHtml).not.toContain("ML-DSA-65");
    expect(step2CustomHtml).not.toContain("Soroban");
    expect(step2CustomHtml).toContain('placeholder="Paste Stellar token address"');
    expect(step2CustomHtml).toContain(
      "56-character Stellar token contract address (starts with C).",
    );
  });

  it("renders a single token-change button and a single balance readout in Step 2", () => {
    const container = mount(
      <PlatformAdapterProvider
        adapter={makeAdapter(new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`))}
      >
        <WalletTestProvider value={makeWallet()}>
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
    const wallet = makeWallet({
      balances: [
        {
          asset: "XLM",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "0",
          display: "0.0000000",
        },
      ],
      fundFromFaucet,
      requestTxApproval,
    });

    const container = mount(
      <PlatformAdapterProvider
        adapter={makeAdapter(new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`))}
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
    const wallet = makeWallet({
      balances: [
        {
          asset: "XLM",
          sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
          amount_stroops: "50000000", // 5 XLM
          display: "5.0000000",
        },
      ],
      requestTxApproval,
    });

    const container = mount(
      <PlatformAdapterProvider
        adapter={makeAdapter(new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`))}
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
    act(() => {
      root?.unmount();
    });
    root = null;

    const customContainer = mount(
      <PlatformAdapterProvider adapter={makeAdapter(new URLSearchParams(`asset=${CUSTOM_SAC}`))}>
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
    const adapter = makeAdapter(new URLSearchParams(`asset=${stroops.NATIVE_XLM_SAC_TESTNET}`));

    const renderWithBalance = (amountStroops: string) => (
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider
          value={makeWallet({
            balances: [
              {
                asset: "XLM",
                sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
                amount_stroops: amountStroops,
                display: amountStroops === "0" ? "0.0000000" : "100.0000000",
              },
            ],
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
      root?.render(renderWithBalance("1000000000"));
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
      root?.render(renderWithBalance("0"));
    });

    const faucetBtn2 = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-faucet-btn",
    );
    expect(faucetBtn2).not.toBeNull();
    faucetBtn2!.focus();
    expect(dom.doc.activeElement).toBe(faucetBtn2);

    await act(async () => {
      root?.render(renderWithBalance("1000000000"));
    });
    expect(dom.doc.activeElement).toBe(amountInput);

    // If guard clears while focus is on an unrelated control, focus stays on that control.
    await act(async () => {
      root?.render(renderWithBalance("0"));
    });
    const backBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-back-to-tokens",
    );
    expect(backBtn).not.toBeNull();
    backBtn!.focus();
    expect(dom.doc.activeElement).toBe(backBtn);

    await act(async () => {
      root?.render(renderWithBalance("1000000000"));
    });
    expect(dom.doc.activeElement).toBe(backBtn);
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
      <PlatformAdapterProvider adapter={makeAdapter()}>
        <WalletTestProvider value={makeWallet()}>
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
      <PlatformAdapterProvider adapter={makeAdapter()}>
        <WalletTestProvider value={makeWallet({ activity })}>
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
});
