import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  AuditView,
  OnboardingStudio,
  PlatformAdapterProvider,
  PortfolioView,
  SendSignView,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type ScopedTokenSummary,
} from "../../index";
import {
  FakeEvent,
  findElement,
  findElements,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const currentDir = dirname(fileURLToPath(import.meta.url));
const baseCss = readFileSync(resolve(currentDir, "../../styles/base.css"), "utf8");

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function makeAdapter(overrides?: {
  api?: Partial<PlatformApiClient>;
  cryptoWorker?: Partial<PlatformCryptoWorker>;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/",
      fullPath: "/",
      push: vi.fn(),
      replace: vi.fn(),
    },
    services: {
      api: overrides?.api,
      cryptoWorker: overrides?.cryptoWorker,
      runtime: {
        getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
        getWebAppUrl: () => "https://app.turqwallet.xyz",
      },
      agentPrompt: {
        buildOneLineAgentPrompt: (origin) => origin,
      },
    },
  });
}

function makeWalletContext(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    surface: "web",
    isCompact: false,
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
      balances: [
        {
          asset: "XLM",
          sac_address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
          amount_stroops: "1000000000",
          display: "100.00",
        },
      ],
      network: "testnet",
      ml_dsa_public_key_hex: "aa".repeat(32),
      max_per_tx_stroops: null,
    },
    approvals: [],
    pendingCount: 0,
    activity: [],
    announceNotice: vi.fn(),
    refreshHealth: vi.fn(async () => null),
    refreshWalletState: vi.fn(async () => {}),
    ...overrides,
  };
}

function setInputValue(input: FakeElement, value: string): void {
  input.value = value;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
  )[reactPropsKey!]?.onChange;
  onChange?.({ target: { value } });
}

describe("Semantic HTML and control regression checks", () => {
  let dom: FakeDomEnv;
  let container: FakeElement;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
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

  function mount(element: React.ReactElement): void {
    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(element);
    });
  }

  it("defines .turq-meter styles and Forced Colors Mode rules in base.css", () => {
    expect(baseCss).toMatch(/\.turq-meter\s*\{[^}]*appearance:\s*none;/s);
    expect(baseCss).toContain(".turq-meter::-webkit-meter-bar");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-optimum-value");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-suboptimum-value");
    expect(baseCss).toContain(".turq-meter::-webkit-meter-even-less-good-value");
    expect(baseCss).toContain(".turq-meter::-moz-meter-bar");

    const forcedColorsMatch = baseCss.match(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*?)\n\s*\}\n\n\s*\.turq-scroll/,
    );
    expect(forcedColorsMatch).not.toBeNull();
    const forcedColorsBlock = forcedColorsMatch?.[1] ?? "";
    expect(forcedColorsBlock).toContain(".turq-meter");
    expect(forcedColorsBlock).toContain("Canvas");
    expect(forcedColorsBlock).toContain("ButtonBorder");
    expect(forcedColorsBlock).toContain("Highlight");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-bar");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-optimum-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-suboptimum-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-webkit-meter-even-less-good-value");
    expect(forcedColorsBlock).toContain(".turq-meter::-moz-meter-bar");
  });

  it("renders a native <meter> with turq-meter for daily spending quota in AgentsView", async () => {
    const token: ScopedTokenSummary = {
      token_id: "tok-1",
      c_address: WALLET_C,
      label: "Research Assistant",
      scopes: ["read:balances", "propose:transfer"],
      per_tx_limit_stroops: "50000000",
      daily_limit_stroops: "200000000",
      daily_spent_or_pending_stroops: "50000000",
      allowed_recipients: [],
      allowed_contracts: [],
      created_at: "2026-01-01T00:00:00Z",
      expires_at: "2027-01-01T00:00:00Z",
      revoked_at: null,
    };

    const adapter = makeAdapter({
      api: {
        listTokens: vi.fn(async () => [token]),
      },
    });
    const wallet = makeWalletContext();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AgentsView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const meter = findElement(container, (el) => el.tagName === "METER");
    expect(meter).not.toBeNull();
    expect(meter?.getAttribute("min")).toBe("0");
    expect(meter?.getAttribute("max")).toBe("100");
    expect(meter?.getAttribute("value")).toBe("25");
    expect(meter?.getAttribute("aria-label")).toBe("Research Assistant daily budget used");
    expect(meter?.className).toContain("turq-meter");
    expect(findElement(container, (el) => el.tagName === "PROGRESS")).toBeNull();
  });

  it("wraps the classic Stellar account lookup form in a named <search> landmark in AuditView", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <AuditView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toMatch(
      /<search aria-label="Check classic Stellar account"><form[^>]*>[\s\S]*id="audit-g-input"[\s\S]*<\/form><\/search>/,
    );
  });

  it("renders OnboardingStudio recovery phrase as a semantic <ol> with <li> items and aria-hidden index numbers", async () => {
    const words = Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`);
    const adapter = makeAdapter({
      cryptoWorker: {
        generateMnemonic: vi.fn(async () => words.join(" ")),
      },
    });
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const createBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const pwInput = findElement(container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(container, (el) => el.id === "onboard-password-confirm");
    const pwForm = findElement(container, (el) => el.tagName === "FORM");
    act(() => {
      setInputValue(pwInput!, "strongpass123");
      setInputValue(confirmInput!, "strongpass123");
    });
    await act(async () => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const grid = findElement(container, (el) => el.getAttribute("data-testid") === "mnemonic-grid");
    expect(grid).not.toBeNull();
    expect(grid?.tagName).toBe("OL");
    expect(grid?.className).toContain("list-none");

    const items = findElements(grid!, (el) => el.tagName === "LI");
    expect(items).toHaveLength(24);
    expect(items[0]?.getAttribute("translate")).toBe("no");

    const firstIndexSpan = findElement(items[0]!, (el) => el.tagName === "SPAN");
    expect(firstIndexSpan?.getAttribute("aria-hidden")).toBe("true");
    expect(firstIndexSpan?.textContent.trim()).toBe("1.");
  });

  it("applies NON_PROSE_INPUT_PROPS to #transfer-amount in SendSignView", async () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    const xlmRow = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("XLM"),
    );
    expect(xlmRow).not.toBeNull();
    await act(async () => {
      xlmRow?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const amountInput = findElement(container, (el) => el.id === "transfer-amount");
    expect(amountInput).not.toBeNull();
    expect(amountInput?.getAttribute("autocorrect")).toBe("off");
    expect(amountInput?.getAttribute("autocapitalize")).toBe("none");
    expect(amountInput?.getAttribute("spellcheck")).toBe("false");
  });

  it('omits role="status" from the static Testnet pill in PortfolioView', () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={wallet}>
          <PortfolioView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain("Testnet");
    expect(html).not.toMatch(/<span[^>]*role="status"[^>]*>[\s\S]*?Testnet/);
  });
});
