import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateQrMatrix, generateQrSvg } from "@turq/wallet-core/qr";
import * as stroops from "@turq/wallet-core/stroops";
import {
  PlatformAdapterProvider,
  ReceiveModal,
  SettingsView,
  ThemeToggle,
  WalletContext,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type WalletContextValue,
} from "@turq/wallet-ui";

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

const mockAdapter = {
  navigation: {
    pathname: "/settings",
    searchParams: new URLSearchParams(),
    fullPath: "/settings",
    params: {},
    push: vi.fn(),
    replace: vi.fn(),
    Link: ({ href, children, ...rest }: PlatformLinkProps) =>
      React.createElement("a", { href, ...rest }, children),
    approvalHref: (id: string) => `/approve?id=${id}`,
    pairingHref: (id: string) => `/agent/pair?id=${id}`,
  },
  surface: { surface: "tab", isCompact: false },
  assets: {
    resolveAssetUrl: (p: string) => p,
    Image: ({ alt, ...rest }: PlatformImageProps) => React.createElement("img", { alt, ...rest }),
  },
  services: {
    qr: { generateQrMatrix, generateQrSvg },
    stroops,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getWebAppUrl: () => "http://127.0.0.1:3000",
    },
  },
} as unknown as PlatformAdapter;

const mockWallet = {
  surface: "tab",
  isCompact: false,
  identity: {
    c_address: TEST_C_ADDRESS,
    public_key_sha256_hex: "ab".repeat(32),
    public_key_hex: "cd".repeat(1952),
  },
  accountInfo: { is_frozen: false, max_per_tx_stroops: null },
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
  startTour: vi.fn(),
  announceNotice: vi.fn(),
} as unknown as WalletContextValue;

function renderWithWallet(element: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      React.createElement(WalletContext, { value: mockWallet }, element),
    ),
  );
}

describe("extension accessibility semantics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks generated QR SVG with aria-hidden="true"', async () => {
    const svg = await generateQrSvg(TEST_C_ADDRESS);
    expect(svg).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(svg).toContain("</svg>");
    await expect(generateQrSvg("   ")).rejects.toThrow();
  });

  it("exposes stable label and aria-pressed state on ThemeToggle across system, dark, and light color-scheme states", () => {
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

    // System mode with OS dark preference
    stubColorScheme("light dark", true);
    const systemDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemDarkHtml).toContain('aria-label="Dark mode"');
    expect(systemDarkHtml).toContain('aria-pressed="true"');
    expect(systemDarkHtml).toContain('title="Switch to light mode"');

    // System mode with OS light preference
    stubColorScheme("light dark", false);
    const systemLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(systemLightHtml).toContain('aria-label="Dark mode"');
    expect(systemLightHtml).toContain('aria-pressed="false"');
    expect(systemLightHtml).toContain('title="Switch to dark mode"');

    // Explicit dark override even when OS is light
    stubColorScheme("dark", false);
    const pinnedDarkHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedDarkHtml).toContain('aria-pressed="true"');
    expect(pinnedDarkHtml).toContain('title="Switch to light mode"');

    // Explicit light override even when OS is dark
    stubColorScheme("light", true);
    const pinnedLightHtml = renderWithWallet(React.createElement(ThemeToggle));
    expect(pinnedLightHtml).toContain('aria-pressed="false"');
    expect(pinnedLightHtml).toContain('title="Switch to dark mode"');
  });

  it("keeps Generating QR fallback unmasked before QR SVG finishes loading", () => {
    const html = renderWithWallet(React.createElement(ReceiveModal));
    expect(html).toContain("Generating QR…");
    expect(html).not.toContain('data-testid="receive-qr-svg"');
  });

  it("uses sequential h1/h2 headings, 3-state appearance selector, and public-key disclosure in SettingsView", () => {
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

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="full-public-key-hex"');
    expect(html).not.toContain('id="full-public-key-hex"');
  });
});
