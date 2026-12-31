import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateQrMatrix } from "@turq/wallet-core/qr";
import { FullReviewScaffold } from "../../components/full-approval-screen";
import { ReceiveModal } from "../../components/receive-modal";
import { TESTNET_BADGE_DESCRIPTION, TESTNET_BADGE_TITLE } from "../../components/testnet-badge";
import { ThemeToggle } from "../../components/theme-toggle";
import { AgentsView } from "../../components/views/agents-view";
import { ExploreView } from "../../components/views/explore-view";
import { SendSignView } from "../../components/views/send-sign-view";
import { SettingsView } from "../../components/views/settings-view";
import { PlatformAdapterProvider } from "../../context/platform-adapter";
import { setupFakeDom } from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const TEST_C_ADDRESS = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) => {
      if (typeof document !== "undefined") {
        return getSnapshot();
      }
      return actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    },
  };
});

const mockAdapter = createMockPlatformAdapter({
  navigation: {
    pathname: "/settings",
    fullPath: "/settings",
    push: vi.fn(),
    replace: vi.fn(),
    approvalHref: (id: string) => `/approve?id=${id}`,
    pairingHref: (id: string) => `/agent/pair?id=${id}`,
  },
  services: {
    qr: { generateQrMatrix },
    api: {
      listDapps: vi.fn().mockResolvedValue([]),
      listTokens: vi.fn().mockResolvedValue([]),
    },
    agentPrompt: {
      buildOneLineAgentPrompt: () => "connect turq",
    },
    runtime: {
      getWebAppUrl: () => "http://127.0.0.1:3000",
    },
  },
});

const mockWallet = {
  surface: "web",
  isCompact: false,
  identity: {
    c_address: TEST_C_ADDRESS,
    public_key_sha256_hex: "ab".repeat(32),
    public_key_hex: "cd".repeat(1952),
  },
  accountInfo: { is_frozen: false, max_per_tx_stroops: null },
  balances: [],
  approvals: [],
  autoLockMinutes: 15,
  wasmVersion: "0.1.0",
  factoryContractId: "CFACTORYTEST",
  relayerGAddress: "GRELAYERTEST",
  receiveModalOpen: true,
  closeReceiveModal: vi.fn(),
  setAutoLockMinutes: vi.fn(),
  lock: vi.fn(),
  wipeVault: vi.fn(),
  openFreezeModal: vi.fn(),
  requestTxApproval: vi.fn(),
  refreshEndpoints: vi.fn(),
  refreshHealth: vi.fn(),
  refreshWalletState: vi.fn(),
  startTour: vi.fn(),
  announceNotice: vi.fn(),
} as unknown as WalletTestSlices;

function renderWithWallet(element: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      React.createElement(WalletTestProvider, { value: mockWallet }, element),
    ),
  );
}

describe("wallet-ui accessibility semantics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes explicit 3-way System, Light, and Dark radio options on ThemeToggle across color-scheme states", () => {
    const stubColorScheme = (metaContent: string, prefersDark: boolean) => {
      vi.stubGlobal("window", {
        matchMedia: () => ({
          matches: prefersDark,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });
      vi.stubGlobal("document", {
        querySelector: (selector: string) =>
          selector === 'meta[name="color-scheme"]'
            ? { getAttribute: (name: string) => (name === "content" ? metaContent : null) }
            : null,
      });
    };

    stubColorScheme("light dark", true);
    const systemDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemDarkHtml).toContain('data-testid="theme-toggle-system"');
    expect(systemDarkHtml).toContain('data-testid="theme-toggle-light"');
    expect(systemDarkHtml).toContain('data-testid="theme-toggle-dark"');
    expect(systemDarkHtml).toContain('aria-label="System (Currently dark)"');
    expect(systemDarkHtml).toMatch(/checked=""[^>]*value="system"/);

    stubColorScheme("light dark", false);
    const systemLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemLightHtml).toContain('aria-label="System (Currently light)"');
    expect(systemLightHtml).toMatch(/checked=""[^>]*value="system"/);

    stubColorScheme("dark", false);
    const pinnedDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedDarkHtml).toMatch(/checked=""[^>]*value="dark"/);

    stubColorScheme("light", true);
    const pinnedLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedLightHtml).toMatch(/checked=""[^>]*value="light"/);
  });

  it("omits ThemeToggle from FullReviewScaffold headers by default", () => {
    const defaultHtml = renderWithWallet(
      React.createElement(FullReviewScaffold, {
        headerLabel: "Transaction Review",
        title: "Confirm transaction",
        children: React.createElement("div", null, "Body"),
      }),
    );
    expect(defaultHtml).not.toContain('data-testid="theme-toggle-system"');
  });

  it("renders the interactive TestnetBadge popover in FullReviewScaffold when not compact and omits it when compact", () => {
    const defaultHtml = renderWithWallet(
      React.createElement(FullReviewScaffold, {
        headerLabel: "Transaction Review",
        title: "Confirm transaction",
        children: React.createElement("div", null, "Body"),
      }),
    );
    expect(defaultHtml).toContain('class="hidden sm:inline-flex"');
    expect(defaultHtml).toContain('data-testid="approval-testnet-badge"');
    expect(defaultHtml).toContain('data-testid="approval-testnet-badge-popover"');
    expect(defaultHtml).toContain('popover="auto"');
    expect(defaultHtml).toContain(TESTNET_BADGE_TITLE);
    expect(defaultHtml).toContain(TESTNET_BADGE_DESCRIPTION);

    const compactHtml = renderWithWallet(
      React.createElement(FullReviewScaffold, {
        headerLabel: "Transaction Review",
        title: "Confirm transaction",
        compact: true,
        children: React.createElement("div", null, "Body"),
      }),
    );
    expect(compactHtml).not.toContain('data-testid="approval-testnet-badge"');
    expect(compactHtml).not.toContain('data-testid="approval-testnet-badge-popover"');
  });

  it("keeps Generating QR fallback unmasked before QR SVG finishes loading", () => {
    const html = renderWithWallet(React.createElement(ReceiveModal));
    expect(html).toContain("Generating QR…");
    expect(html).not.toContain('data-testid="receive-qr-svg"');
  });

  it("uses sequential h1/h2 headings, 3-state appearance selector, and native details/summary disclosure for the full public key in SettingsView", () => {
    const html = renderWithWallet(React.createElement(SettingsView));

    const headingLevels = [...html.matchAll(/<(h[1-6])\b/g)].map((m) => m[1]);
    expect(headingLevels[0]).toBe("h1");
    expect(headingLevels.slice(1).every((tag) => tag === "h2")).toBe(true);
    expect(html).toMatch(/<h2[^>]*>Emergency pause<\/h2>/);
    expect(html).not.toContain("<h3");

    expect(html).toContain("System (Currently light)");
    expect(html).toContain('data-testid="theme-option-system"');
    expect(html).toContain('data-testid="theme-option-light"');
    expect(html).toContain('data-testid="theme-option-dark"');
    expect(html).toContain('data-testid="settings-upgrade-link"');
    expect(html).toContain('href="/audit"');

    expect(html).not.toContain('aria-controls="full-public-key-hex"');
    expect(html).toMatch(
      /<details\b[^>]*><summary\b[^>]*class="[^"]*touch-target-24[^"]*"[^>]*>[\s\S]*View full 1,952-byte public key hex[\s\S]*<\/summary><pre id="full-public-key-hex"/,
    );
    expect(html).toContain("cd".repeat(1952));
  });

  it("renders native search landmarks and type=search inputs in SendSignView and ExploreView", () => {
    const sendHtml = renderWithWallet(React.createElement(SendSignView));
    expect(sendHtml).toMatch(/<search\b[^>]*>/);
    expect(sendHtml).toMatch(/<input\b[^>]*id="send-token-search"[^>]*type="search"/);

    const exploreHtml = renderWithWallet(React.createElement(ExploreView));
    expect(exploreHtml).toMatch(/<search\b[^>]*aria-label="Search and open dApp site"/);
    expect(exploreHtml).not.toMatch(/<section\b[^>]*aria-label="Search and open dApp site"/);
    expect(exploreHtml).toMatch(/<input\b[^>]*id="dapp-search-input"[^>]*type="search"/);
  });

  it("renders a native meter element with accessible label for agent daily budget in AgentsView", async () => {
    const dom = setupFakeDom();
    const { container } = dom;
    const root = createRoot(container as unknown as Element);

    const agentsAdapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/agents",
        searchParams: new URLSearchParams("tab=connected"),
        fullPath: "/agents?tab=connected",
        push: vi.fn(),
        replace: vi.fn(),
        approvalHref: (id: string) => `/approve?id=${id}`,
        pairingHref: (id: string) => `/agent/pair?id=${id}`,
      },
      services: {
        qr: { generateQrMatrix },
        api: {
          listTokens: vi.fn().mockResolvedValue([
            {
              token_id: "tok_1",
              c_address: TEST_C_ADDRESS,
              label: "Claude Desktop",
              scopes: ["read:balances"],
              per_tx_limit_stroops: "250000000",
              daily_limit_stroops: "1000000000",
              daily_spent_or_pending_stroops: "350000000",
              allowed_recipients: [],
              allowed_contracts: [],
              expires_at: "2027-01-01T00:00:00Z",
              revoked_at: null,
              created_at: "2026-01-01T00:00:00Z",
            },
          ]),
        },
        agentPrompt: {
          buildOneLineAgentPrompt: () => "connect turq",
        },
        runtime: {
          getWebAppUrl: () => "http://127.0.0.1:3000",
        },
      },
    });

    try {
      await act(async () => {
        root.render(
          React.createElement(
            PlatformAdapterProvider,
            { adapter: agentsAdapter },
            React.createElement(
              WalletTestProvider,
              { value: mockWallet },
              React.createElement(AgentsView),
            ),
          ),
        );
      });

      const meters = container.findAll((el) => el.tagName === "METER");
      expect(meters).toHaveLength(1);
      expect(meters[0]!.getAttribute("min")).toBe("0");
      expect(meters[0]!.getAttribute("max")).toBe("100");
      expect(meters[0]!.getAttribute("value")).toBe("35");
      expect(meters[0]!.className).toContain("turq-meter");
      expect(meters[0]!.getAttribute("aria-label")).toBe("Claude Desktop daily limit used");
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    }
  });
});
