import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateQrSvg } from "@/lib/qr";
import { ThemeToggle } from "@/components/theme-toggle";
import { ReceiveModal } from "@/components/receive-modal";
import { SettingsView } from "@/components/views/settings-view";

const TEST_C_ADDRESS = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T,>(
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

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();
  return {
    ...actual,
    createPortal: (children: React.ReactNode) => children,
  };
});

vi.mock("@/context/router-context", () => ({
  useExtensionRouter: () => ({
    push: vi.fn(),
    searchParams: new URLSearchParams(),
  }),
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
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
  }),
}));

describe("extension accessibility semantics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks generated QR SVG with aria-hidden=\"true\"", async () => {
    const svg = await generateQrSvg(TEST_C_ADDRESS);
    expect(svg).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(svg).toContain("</svg>");
    await expect(generateQrSvg("   ")).rejects.toThrow();
  });

  it("exposes stable label and aria-pressed state on ThemeToggle in dark and light modes", () => {
    const darkHtml = renderToStaticMarkup(React.createElement(ThemeToggle));
    expect(darkHtml).toContain('aria-label="Dark mode"');
    expect(darkHtml).toContain('aria-pressed="true"');
    expect(darkHtml).toContain('title="Switch to light mode"');

    const classes = new Set<string>();
    vi.stubGlobal("document", {
      documentElement: {
        classList: {
          contains: (cls: string) => classes.has(cls),
          add: (cls: string) => classes.add(cls),
          remove: (cls: string) => classes.delete(cls),
        },
      },
    });

    const lightHtml = renderToStaticMarkup(React.createElement(ThemeToggle));
    expect(lightHtml).toContain('aria-label="Dark mode"');
    expect(lightHtml).toContain('aria-pressed="false"');
    expect(lightHtml).toContain('title="Switch to dark mode"');
  });

  it("keeps Generating QR fallback unmasked before QR SVG finishes loading", () => {
    vi.stubGlobal("document", { body: {} });
    const html = renderToStaticMarkup(React.createElement(ReceiveModal));
    expect(html).toContain("Generating QR…");
    expect(html).not.toContain('data-testid="receive-qr-svg"');
  });

  it("uses sequential h1/h2 headings and exposes aria-expanded/aria-controls on public-key disclosure in SettingsView", () => {
    const html = renderToStaticMarkup(React.createElement(SettingsView));

    const headingLevels = [...html.matchAll(/<(h[1-6])\b/g)].map((m) => m[1]);
    expect(headingLevels[0]).toBe("h1");
    expect(headingLevels.slice(1).every((tag) => tag === "h2")).toBe(true);
    expect(html).toMatch(/<h2[^>]*>Emergency pause<\/h2>/);
    expect(html).not.toContain("<h3");

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="full-public-key-hex"');
    expect(html).not.toContain('id="full-public-key-hex"');
  });
});
