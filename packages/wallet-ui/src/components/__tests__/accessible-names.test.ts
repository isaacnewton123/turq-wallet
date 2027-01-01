import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AccountMenu,
  AddressPill,
  AgentsView,
  ExploreView,
  PlatformAdapterProvider,
  PortfolioView,
  ReviewRow,
  ReviewSummaryWell,
  SettingsView,
  TechDetailsList,
  TechDetailsRow,
  TokenDetailSheet,
  type ApprovalRecord,
  type BalanceEntry,
  type ScopedTokenSummary,
  type WalletActivityItem,
} from "../../index";
import {
  FakeElement,
  FakeEvent,
  FakeText,
  findElement,
  findElements,
  setupFakeDom,
  type FakeNode,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const TEST_C_ADDRESS = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const mockAdapter = createMockPlatformAdapter({
  navigation: {
    push: vi.fn(),
    replace: vi.fn(),
  },
  services: {
    runtime: {
      getWebAppUrl: () => "http://127.0.0.1:3000",
    },
  },
});

const mockWallet = {
  surface: "web",
  isCompact: false,
  identity: { c_address: TEST_C_ADDRESS },
  accountInfo: { is_frozen: false },
  openReceiveModal: vi.fn(),
  openFreezeModal: vi.fn(),
  startTour: vi.fn(),
  lock: vi.fn(),
  announceNotice: vi.fn(),
} as unknown as WalletTestSlices;

function renderWithWallet(node: ReactNode): string {
  return renderToStaticMarkup(
    createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      createElement(WalletTestProvider, { value: mockWallet }, node),
    ),
  );
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
}

/**
 * Extracts text from a rendered HTML fragment while respecting `aria-hidden="true"`
 * and optionally excluding Tailwind `sr-only` nodes.
 */
function extractText(html: string, options: { includeSrOnly: boolean }): string {
  const tokenRegex = /(<\/?[a-zA-Z0-9-]+(?:\s+[^<>]*)?\/?>)|([^<]+)/g;
  const hiddenStack: boolean[] = [];
  const srOnlyStack: boolean[] = [];
  const chunks: string[] = [];

  for (const match of html.matchAll(tokenRegex)) {
    const [, tag, text] = match;
    if (tag) {
      const isClosing = tag.startsWith("</");
      const isSelfClosing = tag.endsWith("/>");
      if (isClosing) {
        hiddenStack.pop();
        srOnlyStack.pop();
      } else if (!isSelfClosing) {
        const isAriaHidden = /\baria-hidden="true"/.test(tag);
        const isSrOnly = /\bclass="[^"]*\bsr-only\b[^"]*"/.test(tag);
        hiddenStack.push(isAriaHidden);
        srOnlyStack.push(isSrOnly);
      }
      continue;
    }

    if (text) {
      const inHidden = hiddenStack.some(Boolean);
      const inSrOnly = srOnlyStack.some(Boolean);
      if (!inHidden && (options.includeSrOnly || !inSrOnly)) {
        chunks.push(decodeHtmlEntities(text));
      }
    }
  }

  return normalizeWhitespace(chunks.join(""));
}

function inspectButton(markup: string): {
  ariaLabel: string | null;
  title: string | null;
  accessibleName: string;
  visibleLabel: string;
} {
  const buttonMatch = markup.match(/<button\b([^>]*)>([\s\S]*?)<\/button>/);
  if (!buttonMatch) {
    throw new Error(`Expected a <button> in markup: ${markup}`);
  }
  const attrs = buttonMatch[1] ?? "";
  const innerHtml = buttonMatch[2] ?? "";
  const ariaLabelMatch = attrs.match(/\baria-label="([^"]*)"/);
  const titleMatch = attrs.match(/\btitle="([^"]*)"/);
  const ariaLabel =
    ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
  const title = titleMatch?.[1] !== undefined ? decodeHtmlEntities(titleMatch[1]) : null;
  const visibleLabel = extractText(innerHtml, { includeSrOnly: false });
  const accessibleName = ariaLabel ?? extractText(innerHtml, { includeSrOnly: true });

  return { ariaLabel, title, accessibleName, visibleLabel };
}

function extractNodeText(node: FakeNode, includeSrOnly: boolean): string {
  if (node instanceof FakeText) return node.nodeValue;
  if (node instanceof FakeElement) {
    if (node.getAttribute("aria-hidden") === "true") return "";
    const cls = node.getAttribute("class") ?? "";
    if (!includeSrOnly && /\bsr-only\b/.test(cls)) return "";
  }
  return node.childNodes.map((child) => extractNodeText(child, includeSrOnly)).join("");
}

function inspectElement(el: FakeElement) {
  const ariaLabel = el.getAttribute("aria-label");
  const visibleLabel = normalizeWhitespace(extractNodeText(el, false));
  const accessibleName = ariaLabel ?? normalizeWhitespace(extractNodeText(el, true));
  return { ariaLabel, visibleLabel, accessibleName };
}

describe("WCAG 2.5.3 Label in Name for AddressPill and AccountMenu", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("computes AddressPill accessible name containing the visible truncated address and copy action without a hover-only title", () => {
    const markup = renderWithWallet(
      createElement(AddressPill, {
        address: TEST_C_ADDRESS,
        labelPrefix: "Wallet address",
      }),
    );

    const expectedVisible = stroops.truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.title).toBeNull();
    expect(markup).not.toContain(`title="${TEST_C_ADDRESS}"`);
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Wallet address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
  });

  it("uses default Address prefix when labelPrefix is omitted on AddressPill", () => {
    const markup = renderWithWallet(createElement(AddressPill, { address: TEST_C_ADDRESS }));

    const expectedVisible = stroops.truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.title).toBeNull();
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(markup).toContain('aria-label="Show full Address"');
  });

  it("toggles an inline full-address disclosure panel with aria-expanded and aria-controls on AddressPill", async () => {
    const dom = setupFakeDom();
    let root: Root | null = null;
    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          createElement(
            PlatformAdapterProvider,
            { adapter: mockAdapter },
            createElement(
              WalletTestProvider,
              { value: mockWallet },
              createElement(AddressPill, {
                address: TEST_C_ADDRESS,
                labelPrefix: "Wallet address",
              }),
            ),
          ),
        );
      });

      const buttons = dom.container.findAll((el) => el.tagName === "BUTTON");
      expect(buttons).toHaveLength(2);

      const copyButton = buttons[0]!;
      const disclosureButton = buttons[1]!;

      expect(copyButton.getAttribute("title")).toBeNull();
      expect(disclosureButton.getAttribute("type")).toBe("button");
      expect(disclosureButton.getAttribute("aria-expanded")).toBe("false");
      expect(disclosureButton.getAttribute("aria-controls")).toBeNull();
      expect(disclosureButton.getAttribute("aria-label")).toBe("Show full Wallet address");
      expect(dom.container.textContent).not.toContain(TEST_C_ADDRESS);

      await act(async () => {
        disclosureButton.click();
      });

      const panelId = disclosureButton.getAttribute("aria-controls");
      expect(disclosureButton.getAttribute("aria-expanded")).toBe("true");
      expect(disclosureButton.getAttribute("aria-label")).toBe("Hide full Wallet address");
      expect(panelId).not.toBeNull();

      const panel = findElement(dom.container, (el) => el.id === panelId);
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toBe(TEST_C_ADDRESS);

      const addressSpan = findElement(
        panel!,
        (el) => el !== panel && el.tagName === "SPAN" && el.textContent === TEST_C_ADDRESS,
      );
      expect(addressSpan).not.toBeNull();
      expect(addressSpan?.getAttribute("translate")).toBe("no");
      expect(addressSpan?.className).toContain("select-text");
      expect(addressSpan?.className).toContain("break-all");
      expect(addressSpan?.className).toContain("font-mono");

      await act(async () => {
        disclosureButton.click();
      });

      expect(disclosureButton.getAttribute("aria-expanded")).toBe("false");
      expect(disclosureButton.getAttribute("aria-controls")).toBeNull();
      expect(disclosureButton.getAttribute("aria-label")).toBe("Show full Wallet address");
      expect(dom.container.textContent).not.toContain(TEST_C_ADDRESS);
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it("supports popover placement on AddressPill with native toggle syncing and focus restoration on close", async () => {
    const dom = setupFakeDom();
    let root: Root | null = null;
    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          createElement(
            PlatformAdapterProvider,
            { adapter: mockAdapter },
            createElement(
              WalletTestProvider,
              { value: mockWallet },
              createElement(AddressPill, {
                address: TEST_C_ADDRESS,
                labelPrefix: "Wallet address",
                panelPlacement: "popover",
                className: "hidden sm:inline-flex",
              }),
            ),
          ),
        );
      });

      const buttons = dom.container.findAll((el) => el.tagName === "BUTTON");
      expect(buttons).toHaveLength(2);

      const disclosureButton = buttons[1]!;
      const panelId = disclosureButton.getAttribute("aria-controls");
      expect(panelId).not.toBeNull();
      expect(disclosureButton.getAttribute("popovertarget")).toBe(panelId);
      expect(disclosureButton.getAttribute("aria-expanded")).toBe("false");
      expect(disclosureButton.getAttribute("aria-label")).toBe("Show full Wallet address");

      const popover = findElement(dom.container, (el) => el.id === panelId);
      expect(popover).not.toBeNull();
      expect(popover?.getAttribute("popover")).toBe("auto");
      expect(popover?.className).toContain("turq-disclosure-popover");
      expect(popover?.textContent).toContain(TEST_C_ADDRESS);

      const focusSpy = vi.spyOn(disclosureButton, "focus");

      await act(async () => {
        popover?.dispatchEvent({
          type: "toggle",
          newState: "open",
        } as unknown as Parameters<FakeElement["dispatchEvent"]>[0]);
      });

      expect(disclosureButton.getAttribute("aria-expanded")).toBe("true");
      expect(disclosureButton.getAttribute("aria-label")).toBe("Hide full Wallet address");

      await act(async () => {
        popover?.dispatchEvent({
          type: "toggle",
          newState: "closed",
        } as unknown as Parameters<FakeElement["dispatchEvent"]>[0]);
      });

      expect(disclosureButton.getAttribute("aria-expanded")).toBe("false");
      expect(disclosureButton.getAttribute("aria-label")).toBe("Show full Wallet address");
      expect(focusSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it("hides decorative avatar initials and includes Main Wallet and Account menu in AccountMenu trigger", () => {
    const markup = renderWithWallet(createElement(AccountMenu));
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.visibleLabel).toBe("Main Wallet");
    expect(button.accessibleName).toBe("Main Wallet Account menu");
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
    expect(markup).not.toContain('aria-haspopup="menu"');
    expect(markup).toContain('aria-controls="');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('data-testid="menu-upgrade-link"');
    expect(markup).toContain('href="/audit"');
    expect(markup).toContain('data-testid="menu-theme-option-system"');
    expect(markup).toContain('data-testid="menu-theme-option-light"');
    expect(markup).toContain('data-testid="menu-theme-option-dark"');
    expect(markup).toContain("max-h-[calc(100dvh-4.5rem)]");
  });

  it("exposes Label in Name compliant accessible names for open AccountMenu Explorer link and Copy/Copied button", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    let root: Root | null = null;
    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          createElement(
            PlatformAdapterProvider,
            { adapter: mockAdapter },
            createElement(WalletTestProvider, { value: mockWallet }, createElement(AccountMenu)),
          ),
        );
      });

      const trigger = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "account-menu-trigger",
      );
      expect(trigger).not.toBeNull();

      await act(async () => {
        trigger?.click();
      });

      const dropdown = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "account-menu-dropdown",
      );
      expect(dropdown).not.toBeNull();

      const explorerLink = findElement(
        dropdown!,
        (el) => el.tagName === "A" && (el.getAttribute("href") ?? "").includes("stellar.expert"),
      );
      expect(explorerLink).not.toBeNull();
      const explorerInfo = inspectElement(explorerLink!);
      expect(explorerInfo.ariaLabel).toBeNull();
      expect(explorerInfo.visibleLabel).toBe("Explorer");
      expect(explorerInfo.accessibleName.startsWith("Explorer")).toBe(true);
      expect(explorerInfo.accessibleName).toContain("StellarExpert");

      const copyButton = findElement(
        dropdown!,
        (el) => el.getAttribute("data-testid") === "account-menu-copy",
      );
      expect(copyButton).not.toBeNull();
      const copyBefore = inspectElement(copyButton!);
      expect(copyBefore.ariaLabel).toBeNull();
      expect(copyBefore.visibleLabel).toBe("Copy");
      expect(copyBefore.accessibleName).toBe(`Copy wallet address ${TEST_C_ADDRESS}`);
      expect(copyBefore.accessibleName.startsWith(copyBefore.visibleLabel)).toBe(true);

      await act(async () => {
        copyButton?.click();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith(TEST_C_ADDRESS);
      const copyAfter = inspectElement(copyButton!);
      expect(copyAfter.ariaLabel).toBeNull();
      expect(copyAfter.visibleLabel).toBe("Copied");
      expect(copyAfter.accessibleName).toBe(`Copied wallet address ${TEST_C_ADDRESS}`);
      expect(copyAfter.accessibleName.startsWith(copyAfter.visibleLabel)).toBe(true);
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      dom.cleanup();
      vi.clearAllTimers();
    }
  });
});

interface InspectedLink {
  href: string | null;
  ariaLabel: string | null;
  accessibleName: string;
  visibleLabel: string;
}

function inspectLinks(markup: string): InspectedLink[] {
  const links: InspectedLink[] = [];
  for (const match of markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = match[1] ?? "";
    const innerHtml = match[2] ?? "";
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/);
    const ariaLabelMatch = attrs.match(/\baria-label="([^"]*)"/);
    const href = hrefMatch?.[1] !== undefined ? decodeHtmlEntities(hrefMatch[1]) : null;
    const ariaLabel =
      ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
    const visibleLabel = extractText(innerHtml, { includeSrOnly: false });
    const accessibleName = ariaLabel ?? extractText(innerHtml, { includeSrOnly: true });
    links.push({ href, ariaLabel, accessibleName, visibleLabel });
  }
  return links;
}

function renderWithCustomWallet(node: ReactNode, walletOverrides: WalletTestSlices = {}): string {
  return renderToStaticMarkup(
    createElement(
      PlatformAdapterProvider,
      { adapter: mockAdapter },
      createElement(WalletTestProvider, { value: { ...mockWallet, ...walletOverrides } }, node),
    ),
  );
}

describe("WCAG 2.4.4 / 2.5.3 semantic lists and accessible link context for shared views", () => {
  it("renders TokenDetailSheet recent activity as a semantic list with unique receipt link labels", () => {
    const token: BalanceEntry = {
      asset: "XLM",
      sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "50000000",
      display: "5 XLM",
    };
    const activity: WalletActivityItem[] = [
      {
        id: "act-1",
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
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "act-2",
        kind: "transfer",
        summary: "Received 25 XLM from Bob",
        status: "APPROVED_SETTLED",
        direction: "in",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "250000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: "b".repeat(64),
        ledger: 101,
        approval_id: null,
        on_chain: true,
        created_at: "2026-01-02T00:00:00Z",
      },
    ];

    const markup = renderWithCustomWallet(
      createElement(TokenDetailSheet, { token, onClose: vi.fn() }),
      { activity },
    );

    const listMatch = markup.match(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/);
    expect(listMatch).not.toBeNull();
    const listAttrs = listMatch?.[1] ?? "";
    const listInner = listMatch?.[2] ?? "";
    expect(listAttrs).toMatch(/\blist-none\b/);
    expect(listAttrs).toMatch(/\bm-0\b/);
    expect(listAttrs).toMatch(/\bp-0\b/);

    const listItems = [...listInner.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)];
    expect(listItems).toHaveLength(2);

    const receiptLinks = inspectLinks(listInner);
    expect(receiptLinks.map((l) => l.accessibleName)).toEqual([
      "Receipt for Sent 10 XLM to Alice",
      "Receipt for Received 25 XLM from Bob",
    ]);
    expect(new Set(receiptLinks.map((l) => l.accessibleName)).size).toBe(2);
  });

  it("renders AgentsView Past requests as a semantic list with distinct, WCAG 2.5.3-compliant Receipt links", () => {
    const approvals: ApprovalRecord[] = [
      {
        approval_id: "apr_1",
        c_address: TEST_C_ADDRESS,
        token_id: "tok_1",
        kind: "transfer",
        status: "APPROVED_SETTLED",
        asset_or_contract: stroops.NATIVE_XLM_SAC_TESTNET,
        method: "transfer",
        recipient: "CDEST1",
        amount_stroops: "50000000",
        args_json: {},
        unsigned_xdr: "",
        risk_flags: [],
        summary: "Transfer 5 XLM to Alice",
        tx_hash: "c".repeat(64),
        error_message: null,
        expires_at: "2026-01-02T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:01:00Z",
      },
      {
        approval_id: "apr_2",
        c_address: TEST_C_ADDRESS,
        token_id: "tok_1",
        kind: "contract_call",
        status: "APPROVED_SETTLED",
        asset_or_contract: stroops.USDC_SAC_TESTNET,
        method: "deposit",
        recipient: "CDEST2",
        amount_stroops: "120000000",
        args_json: {},
        unsigned_xdr: "",
        risk_flags: [],
        summary: "Deposit 12 USDC to TurqPulse",
        tx_hash: "d".repeat(64),
        error_message: null,
        expires_at: "2026-01-04T00:00:00Z",
        created_at: "2026-01-03T00:00:00Z",
        updated_at: "2026-01-03T00:01:00Z",
      },
    ];

    const markup = renderWithCustomWallet(createElement(AgentsView), {
      approvals,
      refreshWalletState: vi.fn(),
    });

    const pastSectionMatch = markup.match(/Past requests<\/h2>([\s\S]*?)<\/section>/);
    expect(pastSectionMatch).not.toBeNull();
    const pastSection = pastSectionMatch?.[1] ?? "";

    const listMatch = pastSection.match(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/);
    expect(listMatch).not.toBeNull();
    expect(listMatch?.[1]).toMatch(/\blist-none\b/);
    expect(listMatch?.[1]).toMatch(/\bm-0\b/);
    expect(listMatch?.[1]).toMatch(/\bp-0\b/);

    expect(pastSection).toContain('<li data-testid="history-approval-apr_1"');
    expect(pastSection).toContain('<li data-testid="history-approval-apr_2"');

    const links = inspectLinks(pastSection);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.ariaLabel).toBeNull();
      expect(link.visibleLabel).toBe("Receipt");
      expect(link.accessibleName.startsWith(link.visibleLabel)).toBe(true);
    }
    expect(links.map((l) => l.accessibleName)).toEqual([
      "Receipt for Transfer 5 XLM to Alice",
      "Receipt for Deposit 12 USDC to TurqPulse",
    ]);
  });

  it("gives ExploreView TurqPulse featured card links destination context while preserving Label in Name", () => {
    const markup = renderWithCustomWallet(createElement(ExploreView), {
      pulseContractId: "CPULSETEST123",
    });

    const cardMatch = markup.match(
      /<section\b[^>]*data-testid="turq-pulse-featured-card"[^>]*>([\s\S]*?)<\/section>/,
    );
    expect(cardMatch).not.toBeNull();
    const links = inspectLinks(cardMatch?.[1] ?? "");
    expect(links).toHaveLength(2);

    const [openLink, explorerLink] = links;
    expect(openLink).toBeDefined();
    expect(explorerLink).toBeDefined();

    expect(openLink?.ariaLabel).toBeNull();
    expect(openLink?.visibleLabel).toBe("Open");
    expect(openLink?.accessibleName).toBe("Open TurqPulse");
    expect(openLink?.accessibleName.startsWith(openLink.visibleLabel)).toBe(true);

    expect(explorerLink?.ariaLabel).toBeNull();
    expect(explorerLink?.visibleLabel).toBe("View on StellarExpert");
    expect(explorerLink?.accessibleName).toBe("View on StellarExpert for TurqPulse");
    expect(explorerLink?.accessibleName.startsWith(explorerLink.visibleLabel)).toBe(true);
  });

  it("renders PortfolioView activity rows as a semantic list with sr-only Receipt context", () => {
    const source = readFileSync(new URL("../views/portfolio-view.tsx", import.meta.url), "utf8");

    const listBlocks = [...source.matchAll(/<ul\b[^>]*className="([^"]*)"[^>]*>([\s\S]*?)<\/ul>/g)];
    const activityListMatch = listBlocks.find((match) =>
      (match[2] ?? "").includes('data-testid="activity-row"'),
    );
    expect(activityListMatch).toBeDefined();
    const ulClasses = activityListMatch?.[1] ?? "";
    const ulBody = activityListMatch?.[2] ?? "";

    expect(ulClasses).toMatch(/\blist-none\b/);
    expect(ulClasses).toMatch(/\bm-0\b/);
    expect(ulClasses).toMatch(/\bp-0\b/);
    expect(ulBody).toContain("<li");
    expect(ulBody).toContain('data-testid="activity-row"');

    const anchorMatch = ulBody.match(/<a\b([\s\S]*?)>([\s\S]*?)<\/a>/);
    expect(anchorMatch).not.toBeNull();
    expect(anchorMatch?.[1]).not.toContain("aria-label=");
    expect(anchorMatch?.[1]).toContain('rel="noopener noreferrer"');
    const anchorBody = anchorMatch?.[2] ?? "";
    expect(anchorBody).toContain("Receipt");
    expect(anchorBody).toContain('<span className="sr-only"> for {row.summary}</span>');
    expect(anchorBody.indexOf("Receipt")).toBeLessThan(
      anchorBody.indexOf('<span className="sr-only"> for {row.summary}</span>'),
    );
  });

  it("appends StellarExpert sr-only context to the AuditView truncated account link", () => {
    const source = readFileSync(new URL("../views/audit-view.tsx", import.meta.url), "utf8");

    const anchorMatch = source.match(
      /<a\b[^>]*stellarExpertAccountUrl\(report\.g_address\)([\s\S]*?)<\/a>/,
    );
    expect(anchorMatch).not.toBeNull();
    const anchor = anchorMatch?.[0] ?? "";
    expect(anchor).not.toContain("aria-label=");
    expect(anchor).toContain('rel="noopener noreferrer"');
    expect(anchor).toContain(
      "<span>{services.stroops.truncateStrKey(report.g_address, 6, 6)}</span>",
    );
    expect(anchor).toContain('<span className="sr-only"> on StellarExpert</span>');
    expect(anchor.indexOf("truncateStrKey(report.g_address, 6, 6)")).toBeLessThan(
      anchor.indexOf('<span className="sr-only"> on StellarExpert</span>'),
    );
  });
});

function getDirectChildTags(innerHtml: string): string[] {
  const tokenRegex = /<\/?([a-zA-Z0-9-]+)(?:\s+[^<>]*)?\/?>/g;
  const voidTags = new Set(["br", "hr", "img", "input", "meta", "link", "source", "track", "wbr"]);
  const directChildren: string[] = [];
  let depth = 0;

  for (const match of innerHtml.matchAll(tokenRegex)) {
    const full = match[0];
    const tagName = (match[1] ?? "").toLowerCase();
    const isClosing = full.startsWith("</");
    const isSelfClosing = full.endsWith("/>") || voidTags.has(tagName);

    if (isClosing) {
      depth = Math.max(0, depth - 1);
    } else {
      if (depth === 0) {
        directChildren.push(tagName);
      }
      if (!isSelfClosing) {
        depth += 1;
      }
    }
  }

  return directChildren;
}

describe("Semantic <time> and <dl>/<dt>/<dd> markup", () => {
  it("renders PortfolioView activity timestamps in <time dateTime> and omits <time> for invalid dates", async () => {
    const dom = setupFakeDom();
    const activity: WalletActivityItem[] = [
      {
        id: "act-valid",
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
        created_at: "2026-01-15T14:30:00Z",
      },
      {
        id: "act-invalid",
        kind: "transfer",
        summary: "Pending transfer with bad timestamp",
        status: "PENDING_APPROVAL",
        direction: "out",
        source: "on_chain",
        asset_sac: stroops.NATIVE_XLM_SAC_TESTNET,
        amount_stroops: "50000000",
        symbol: "XLM",
        contract_id: null,
        method: null,
        counterparty: null,
        tx_hash: null,
        ledger: null,
        approval_id: "apr_invalid_ts",
        on_chain: false,
        created_at: "not-a-valid-date",
      },
    ];

    const walletValue = {
      ...mockWallet,
      accountInfo: { is_frozen: false, deployed: true, balances: [] },
      activity,
      fundFromFaucet: vi.fn(),
      deployCurrentAccount: vi.fn(),
      refreshWalletState: vi.fn(),
    } as unknown as WalletTestSlices;

    let root: Root | null = null;
    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          createElement(
            PlatformAdapterProvider,
            { adapter: mockAdapter },
            createElement(WalletTestProvider, { value: walletValue }, createElement(PortfolioView)),
          ),
        );
      });

      const activityTab = findElement(
        dom.container,
        (el) =>
          el.tagName === "BUTTON" &&
          el.getAttribute("role") === "tab" &&
          normalizeWhitespace(extractNodeText(el, false)).startsWith("Activity"),
      );
      expect(activityTab).not.toBeNull();

      await act(async () => {
        activityTab?.click();
      });

      const rows: FakeElement[] = [];
      const collectRows = (node: FakeNode) => {
        if (node instanceof FakeElement) {
          if (node.getAttribute("data-testid") === "activity-row") {
            rows.push(node);
          }
          for (const child of node.childNodes) collectRows(child);
        }
      };
      collectRows(dom.container);

      expect(rows).toHaveLength(2);

      const validTime = findElement(rows[0]!, (el) => el.tagName === "TIME");
      expect(validTime).not.toBeNull();
      expect(validTime?.getAttribute("datetime")).toBe("2026-01-15T14:30:00Z");
      expect(normalizeWhitespace(extractNodeText(validTime!, false)).length).toBeGreaterThan(0);

      const invalidTime = findElement(rows[1]!, (el) => el.tagName === "TIME");
      expect(invalidTime).toBeNull();
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it("renders ReviewSummaryWell with <dl>/<dt>/<dd> and keeps header/footer <p> outside <dl>", () => {
    const markup = renderWithWallet(
      createElement(ReviewSummaryWell, {
        header: createElement("p", { className: "py-2.5" }, "Transfer 10 XLM to Alice"),
        footer: createElement("p", { className: "py-2" }, "Truncated note"),
        children: [
          createElement(ReviewRow, { key: "r1", label: "Recipient", value: "CDEST1", mono: true }),
          createElement(ReviewRow, {
            key: "r2",
            label: "Network fee",
            value: "Free (Sponsored)",
          }),
        ],
      }),
    );

    const dlMatch = markup.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(dlMatch).not.toBeNull();
    const dlAttrs = dlMatch?.[1] ?? "";
    const dlInner = dlMatch?.[2] ?? "";

    expect(dlAttrs).toMatch(/\bm-0\b/);
    const directChildren = getDirectChildTags(dlInner);
    expect(directChildren.length).toBeGreaterThan(0);
    expect(directChildren).not.toContain("p");
    expect(directChildren.every((tag) => tag === "div" || tag === "dt" || tag === "dd")).toBe(true);

    expect(dlInner).toContain("<dt ");
    expect(dlInner).toMatch(/<dd\b[^>]*class="[^"]*\bm-0\b[^"]*"/);
    expect(markup).toContain('<p class="py-2.5">Transfer 10 XLM to Alice</p><dl');
    expect(markup).toContain('</dl><p class="py-2">Truncated note</p>');
  });

  it("uses semantic <dl>/<dt>/<dd> in AuditView security details and AgentPairView limits", () => {
    const auditSource = readFileSync(new URL("../views/audit-view.tsx", import.meta.url), "utf8");
    const auditTechMatch = auditSource.match(
      /<TechDetails\s+label="Account security details"[^>]*>([\s\S]*?)<\/TechDetails>/,
    );
    expect(auditTechMatch).not.toBeNull();
    const auditDlMatch = (auditTechMatch?.[1] ?? "").match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(auditDlMatch).not.toBeNull();
    expect(auditDlMatch?.[1]).toMatch(/\bm-0\b/);
    const auditDlInner = auditDlMatch?.[2] ?? "";
    expect(getDirectChildTags(auditDlInner)).toEqual(["div", "div", "div", "div"]);
    expect(auditDlInner).toContain('<dt className="text-muted">Classification</dt>');
    expect(auditDlInner).toContain('<dt className="text-muted">Master key weight</dt>');
    expect(auditDlInner).toContain('<dt className="text-muted">Ed25519 signers</dt>');
    expect(auditDlInner).toContain('<dt className="text-muted">Thresholds (L/M/H)</dt>');
    expect(auditDlInner).toMatch(/<dd\b[^>]*\bm-0\b/);

    const pairSource = readFileSync(
      new URL("../views/agent-pair-view.tsx", import.meta.url),
      "utf8",
    );
    const pairDlMatch = pairSource.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(pairDlMatch).not.toBeNull();
    expect(pairDlMatch?.[1]).toMatch(/\bm-0\b/);
    const pairDlInner = pairDlMatch?.[2] ?? "";
    expect(getDirectChildTags(pairDlInner)).toEqual(["div"]);
    expect(pairDlInner).not.toContain("Daily limit");
    expect(pairDlInner).not.toContain("Max per request");
    expect(pairDlInner).toContain('<dt className="text-muted">Network</dt>');
    expect(pairDlInner).toMatch(/<dd\b[^>]*\bm-0\b/);
  });

  it("keeps <p> elements out of ReviewSummaryWell children in approval views", () => {
    const extractSummaryWellChildren = (source: string): string[] => {
      const blocks: string[] = [];
      const openMarker = "<ReviewSummaryWell";
      const closeMarker = "</ReviewSummaryWell>";
      let searchFrom = 0;

      while (true) {
        const start = source.indexOf(openMarker, searchFrom);
        if (start === -1) break;

        let pos = start + openMarker.length;
        let braceDepth = 0;
        while (pos < source.length) {
          const ch = source[pos];
          if (ch === "{") braceDepth += 1;
          else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
          else if (ch === ">" && braceDepth === 0) {
            pos += 1;
            break;
          }
          pos += 1;
        }

        const end = source.indexOf(closeMarker, pos);
        if (end === -1) break;
        blocks.push(source.slice(pos, end));
        searchFrom = end + closeMarker.length;
      }

      return blocks;
    };

    const files = ["../approval-review-shell.tsx", "../soroban-auth-review.tsx"];
    for (const relPath of files) {
      const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
      const childBlocks = extractSummaryWellChildren(source);
      expect(childBlocks.length, `${relPath} should render ReviewSummaryWell`).toBeGreaterThan(0);
      for (const inner of childBlocks) {
        const directChildren = getDirectChildTags(inner);
        expect(
          directChildren,
          `${relPath} should not place <p> directly inside ReviewSummaryWell`,
        ).not.toContain("p");
      }
    }
  });

  it("renders TechDetailsList and TechDetailsRow with <dl>/<dt>/<dd>, layouts, auto translate='no', testId, and trailing actions", () => {
    const stackedMarkup = renderWithWallet(
      createElement(TechDetailsList, {
        layout: "stacked",
        children: [
          createElement(TechDetailsRow, {
            key: "contract",
            label: "Token contract",
            value: TEST_C_ADDRESS,
            code: true,
            breakAll: true,
            testId: "token-detail-contract-address",
            actions: createElement("button", { type: "button" }, "Copy"),
          }),
          createElement(TechDetailsRow, {
            key: "plain",
            label: "Status",
            value: "Metered on confirmation",
          }),
        ],
      }),
    );

    const stackedDl = stackedMarkup.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(stackedDl).not.toBeNull();
    expect(stackedDl?.[1]).toMatch(/\bm-0\b/);
    const stackedInner = stackedDl?.[2] ?? "";
    expect(getDirectChildTags(stackedInner)).toEqual(["div", "div"]);
    expect(stackedInner).toContain("<dt ");
    expect(stackedInner).toMatch(/<dd\b[^>]*class="[^"]*\bm-0\b[^"]*"/);
    expect(stackedInner).toMatch(
      /<code\b[^>]*data-testid="token-detail-contract-address"[^>]*translate="no"[^>]*>/,
    );
    expect(stackedInner).toContain(">Copy</button>");
    expect(stackedInner).toContain(">Metered on confirmation</dd>");
    expect(stackedInner).not.toMatch(/<dd\b[^>]*translate="no"[^>]*>Metered on confirmation/);

    const inlineMarkup = renderWithWallet(
      createElement(TechDetailsList, {
        layout: "inline",
        children: [
          createElement(TechDetailsRow, {
            key: "sig",
            label: "Signature",
            value: "CAP-0087, ML-DSA-65",
            mono: true,
          }),
          createElement(TechDetailsRow, {
            key: "entries",
            label: "Auth Entries",
            value: "2 (1 matching your Smart Account)",
            mono: true,
            translateNo: false,
          }),
        ],
      }),
    );

    const inlineDl = inlineMarkup.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(inlineDl).not.toBeNull();
    expect(inlineDl?.[1]).toMatch(/\bm-0\b/);
    const inlineInner = inlineDl?.[2] ?? "";
    expect(getDirectChildTags(inlineInner)).toEqual(["div", "div"]);
    expect(inlineInner).toMatch(/<dd\b[^>]*translate="no"[^>]*>CAP-0087, ML-DSA-65<\/dd>/);
    expect(inlineInner).not.toMatch(
      /<dd\b[^>]*translate="no"[^>]*>2 \(1 matching your Smart Account\)/,
    );

    const gridMarkup = renderWithWallet(
      createElement(TechDetailsList, {
        layout: "grid",
        children: [
          createElement(TechDetailsRow, {
            key: "method",
            label: "Method",
            value: "transfer",
            code: true,
            breakAll: true,
          }),
        ],
      }),
    );

    const gridDl = gridMarkup.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(gridDl).not.toBeNull();
    expect(gridDl?.[1]).toMatch(/\bm-0\b/);
    expect(gridDl?.[1]).toContain("@sm/wallet:grid-cols-2");
    expect(gridDl?.[2]).toMatch(/<code\b[^>]*translate="no"[^>]*>transfer<\/code>/);
  });

  it("uses TechDetailsList (<dl>/<dt>/<dd>) and translate='no' across all five migrated TechDetails panels and mismatch addresses", () => {
    const extractTechDetailsListBlocks = (source: string): string[] =>
      [...source.matchAll(/<TechDetailsList\b[^>]*>([\s\S]*?)<\/TechDetailsList>/g)].map(
        (match) => match[1] ?? "",
      );

    // 1. DappApprovalReview
    const dappSource = readFileSync(
      new URL("../dapp-approval-review.tsx", import.meta.url),
      "utf8",
    );
    const dappLists = extractTechDetailsListBlocks(dappSource);
    expect(dappLists.length).toBeGreaterThan(0);
    const dappListInner = dappLists[0] ?? "";
    expect(getDirectChildTags(dappListInner)).not.toContain("p");
    expect(dappListInner).not.toContain("<ScrollableRegion");
    expect(dappListInner).toContain('label="Method"');
    expect(dappListInner).toContain('label="Signature"');
    expect(dappListInner).toContain('label="Payload SHA-256"');
    expect(dappListInner).toContain('testId="soroban-auth-payload-hex"');
    expect(dappListInner).toContain('label="Network ID"');
    expect(dappListInner).toContain('label="Network Passphrase"');
    expect(dappListInner).toContain('label="Auth Entries"');

    // 2. ApproveDetailView (TechDetails + wallet mismatch addresses)
    const approveSource = readFileSync(
      new URL("../views/approve-detail-view.tsx", import.meta.url),
      "utf8",
    );
    expect(approveSource).toMatch(/<InspectableAddress[\s\S]*?value=\{item\.c_address\}/);
    expect(approveSource).toMatch(/<InspectableAddress[\s\S]*?value=\{identity\.c_address\}/);
    const approveLists = extractTechDetailsListBlocks(approveSource);
    expect(approveLists.length).toBeGreaterThan(0);
    const approveListInner = approveLists[0] ?? "";
    expect(getDirectChildTags(approveListInner)).not.toContain("p");
    expect(approveListInner).not.toContain("<ScrollableRegion");
    expect(approveListInner).toContain('label="Request ID"');
    expect(approveListInner).toContain('label="Contract / Method"');
    expect(approveListInner).toContain('label="Verification"');

    // 3. FullTxApprovalView (full-approval-screen.tsx)
    const fullApprovalSource = readFileSync(
      new URL("../full-approval-screen.tsx", import.meta.url),
      "utf8",
    );
    expect(fullApprovalSource).toContain('<TechDetailsList layout="grid">');
    const fullLists = extractTechDetailsListBlocks(fullApprovalSource);
    expect(fullLists.length).toBeGreaterThan(0);
    const fullListInner = fullLists[0] ?? "";
    expect(getDirectChildTags(fullListInner)).not.toContain("p");
    expect(fullListInner).toContain('label="Contract"');
    expect(fullListInner).toContain('label="Method"');
    expect(fullListInner).toContain('label="Verification"');
    expect(fullListInner).toContain('label="Sponsored resource fee"');

    // 4. TokenDetailSheet
    const tokenSheetSource = readFileSync(
      new URL("../token-detail-sheet.tsx", import.meta.url),
      "utf8",
    );
    expect(tokenSheetSource).toContain('<TechDetailsList layout="stacked">');
    const tokenLists = extractTechDetailsListBlocks(tokenSheetSource);
    expect(tokenLists.length).toBeGreaterThan(0);
    const tokenListInner = tokenLists[0] ?? "";
    expect(getDirectChildTags(tokenListInner)).not.toContain("p");
    expect(tokenListInner).toContain('label="Token contract"');
    expect(tokenListInner).toContain('testId="token-detail-contract-address"');
    expect(tokenListInner).toMatch(/\bcode\b/);

    // 5. SettingsView TechDetails
    const settingsSource = readFileSync(
      new URL("../views/settings-view.tsx", import.meta.url),
      "utf8",
    );
    const settingsLists = extractTechDetailsListBlocks(settingsSource);
    expect(settingsLists.length).toBeGreaterThan(0);
    const settingsListInner = settingsLists[0] ?? "";
    expect(getDirectChildTags(settingsListInner)).not.toContain("p");
    expect(settingsListInner).not.toContain("<details");
    expect(settingsListInner).toContain('label="Smart Account (C…)"');
    expect(settingsListInner).toContain('label="TurqFactory"');
    expect(settingsListInner).toContain('label="ML-DSA-65 PK SHA-256"');
    expect(settingsListInner).toMatch(/<InspectableAddress[\s\S]*?value=\{identity\.c_address\}/);
    expect(settingsListInner).toMatch(/<InspectableAddress[\s\S]*?value=\{factoryContractId\}/);
  });

  it("renders SendSignView, PortfolioView, ExploreView, and SettingsView interactive lists as <ul>/<li> with m-0 list-none p-0 and translate='no' on site origins", () => {
    const assertSemanticUl = (source: string, marker: string, label: string): string => {
      const matches = [...source.matchAll(/<ul\b[^>]*className="([^"]*)"[^>]*>([\s\S]*?)<\/ul>/g)];
      const match = matches.find((entry) => (entry[2] ?? "").includes(marker));
      expect(match, `${label} should render a <ul> containing ${marker}`).toBeDefined();
      const ulClasses = match?.[1] ?? "";
      const ulBody = match?.[2] ?? "";
      expect(ulClasses, `${label} <ul> should include m-0`).toMatch(/\bm-0\b/);
      expect(ulClasses, `${label} <ul> should include list-none`).toMatch(/\blist-none\b/);
      expect(ulClasses, `${label} <ul> should include p-0`).toMatch(/\bp-0\b/);
      expect(ulBody, `${label} <ul> should contain <li> items`).toContain("<li");
      return ulBody;
    };

    const sendSource = readFileSync(
      new URL("../views/send-sign-view.tsx", import.meta.url),
      "utf8",
    );
    assertSemanticUl(sendSource, "select-token-${entry.sac_address}", "SendSignView token picker");

    const portfolioSource = readFileSync(
      new URL("../views/portfolio-view.tsx", import.meta.url),
      "utf8",
    );
    assertSemanticUl(
      portfolioSource,
      "balance-card-${entry.sac_address}",
      "PortfolioView token balances",
    );

    const exploreSource = readFileSync(
      new URL("../views/explore-view.tsx", import.meta.url),
      "utf8",
    );
    assertSemanticUl(exploreSource, "filteredDapps.map", "ExploreView dApp directory");

    const settingsSource = readFileSync(
      new URL("../views/settings-view.tsx", import.meta.url),
      "utf8",
    );
    const sitesListBody = assertSemanticUl(
      settingsSource,
      "sites.map",
      "SettingsView connected websites",
    );
    expect(sitesListBody).toMatch(/<p\b[^>]*translate="no"[^>]*>\s*\{site\.origin\}\s*<\/p>/);
  });

  it("disambiguates connected site Disconnect buttons in SettingsView while preserving WCAG 2.5.3 Label in Name", async () => {
    const fakeDom = setupFakeDom();
    let root: Root | null = null;
    try {
      const sites = [
        {
          origin: "https://pulse.turqwallet.xyz",
          appName: "TurqPulse",
          connectedAt: "2026-01-01T00:00:00Z",
          cAddress: TEST_C_ADDRESS,
        },
        {
          origin: "https://dex.example.com",
          appName: "",
          connectedAt: "2026-01-02T00:00:00Z",
          cAddress: TEST_C_ADDRESS,
        },
      ];
      const adapter = createMockPlatformAdapter({
        extension: {
          connectedSites: {
            list: vi.fn(async () => sites),
            disconnect: vi.fn(async () => []),
            disconnectAll: vi.fn(async () => undefined),
          },
        },
      });
      const wallet = {
        ...mockWallet,
        identity: {
          c_address: TEST_C_ADDRESS,
          public_key_hex: "ab".repeat(32),
          public_key_sha256_hex: "cd".repeat(32),
        },
        autoLockMinutes: 15,
        wasmVersion: "1.0.0",
        factoryContractId: "CBFACTORYCONTRACTADDRESS000000000000000000000000000000AA",
        relayerGAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      } as unknown as WalletTestSlices;

      root = createRoot(fakeDom.container as unknown as Element);
      await act(async () => {
        root!.render(
          createElement(
            PlatformAdapterProvider,
            { adapter },
            createElement(WalletTestProvider, { value: wallet }, createElement(SettingsView)),
          ),
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const disconnectButtons = findElements(
        fakeDom.container,
        (el) => el.tagName === "BUTTON" && inspectElement(el).visibleLabel === "Disconnect",
      );
      expect(disconnectButtons).toHaveLength(2);

      const inspected = disconnectButtons.map((btn) => inspectElement(btn));
      expect(inspected[0]).toEqual({
        ariaLabel: null,
        visibleLabel: "Disconnect",
        accessibleName: "Disconnect TurqPulse",
      });
      expect(inspected[1]).toEqual({
        ariaLabel: null,
        visibleLabel: "Disconnect",
        accessibleName: "Disconnect https://dex.example.com",
      });
      for (const item of inspected) {
        expect(item.accessibleName.startsWith(item.visibleLabel)).toBe(true);
      }
      expect(new Set(inspected.map((i) => i.accessibleName)).size).toBe(2);
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      fakeDom.cleanup();
    }
  });

  it("disambiguates assistant Manage buttons in AgentsView while preserving WCAG 2.5.3 Label in Name", async () => {
    const fakeDom = setupFakeDom();
    let root: Root | null = null;
    try {
      const tokens: ScopedTokenSummary[] = [
        {
          token_id: "tok-1",
          c_address: TEST_C_ADDRESS,
          label: "Claude Desktop",
          scopes: ["read:balances"],
          per_tx_limit_stroops: "50000000",
          daily_limit_stroops: "200000000",
          daily_spent_or_pending_stroops: "0",
          allowed_recipients: [],
          allowed_contracts: [],
          created_at: "2026-01-01T00:00:00Z",
          expires_at: "2099-01-01T00:00:00Z",
          revoked_at: null,
          status: "active",
        },
        {
          token_id: "tok-2",
          c_address: TEST_C_ADDRESS,
          label: "Cursor Agent",
          scopes: ["read:balances", "propose:transfer"],
          per_tx_limit_stroops: "50000000",
          daily_limit_stroops: "200000000",
          daily_spent_or_pending_stroops: "0",
          allowed_recipients: [],
          allowed_contracts: [],
          created_at: "2026-01-02T00:00:00Z",
          expires_at: "2099-01-02T00:00:00Z",
          revoked_at: null,
          status: "active",
        },
      ];
      const adapter = createMockPlatformAdapter({
        services: {
          api: {
            listTokens: vi.fn(async () => tokens),
          },
        },
      });
      const wallet = {
        ...mockWallet,
        approvals: [],
        pendingApprovals: [],
        historyApprovals: [],
        refreshApprovals: vi.fn(async () => undefined),
      } as unknown as WalletTestSlices;

      root = createRoot(fakeDom.container as unknown as Element);
      await act(async () => {
        root!.render(
          createElement(
            PlatformAdapterProvider,
            { adapter },
            createElement(WalletTestProvider, { value: wallet }, createElement(AgentsView)),
          ),
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const manageButtons = findElements(
        fakeDom.container,
        (el) =>
          el.tagName === "BUTTON" &&
          (el.getAttribute("data-testid") ?? "").startsWith("manage-token-"),
      );
      expect(manageButtons).toHaveLength(2);

      const inspected = manageButtons.map((btn) => inspectElement(btn));
      expect(inspected[0]).toEqual({
        ariaLabel: null,
        visibleLabel: "Manage",
        accessibleName: "Manage Claude Desktop",
      });
      expect(inspected[1]).toEqual({
        ariaLabel: null,
        visibleLabel: "Manage",
        accessibleName: "Manage Cursor Agent",
      });
      for (const item of inspected) {
        expect(item.accessibleName.startsWith(item.visibleLabel)).toBe(true);
      }
      expect(new Set(inspected.map((i) => i.accessibleName)).size).toBe(2);
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      fakeDom.cleanup();
    }
  });

  it("renders semantic <h3> headings and expandable InspectableAddress disclosures in SettingsView advanced details", async () => {
    const fakeDom = setupFakeDom();
    let root: Root | null = null;
    try {
      const factoryAddress = "CBFACTORYCONTRACTADDRESS000000000000000000000000000000AA";
      const defaultEndpointConfig = {
        apiUrl: "https://api.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      };
      const adapter = createMockPlatformAdapter({
        extension: {
          endpoints: {
            defaults: {
              prodApiUrl: "https://api.turqwallet.xyz",
              localApiUrl: "http://127.0.0.1:4000",
              testnetRpcUrl: "https://soroban-testnet.stellar.org",
            },
            load: async () => defaultEndpointConfig,
            save: async () => defaultEndpointConfig,
            getCached: () => defaultEndpointConfig,
            subscribeChanged: () => () => {},
          },
        },
      });
      const wallet = {
        ...mockWallet,
        identity: {
          c_address: TEST_C_ADDRESS,
          public_key_hex: "ab".repeat(32),
          public_key_sha256_hex: "cd".repeat(32),
        },
        autoLockMinutes: 15,
        wasmVersion: "1.0.0",
        factoryContractId: factoryAddress,
        relayerGAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      } as unknown as WalletTestSlices;

      root = createRoot(fakeDom.container as unknown as Element);
      await act(async () => {
        root!.render(
          createElement(
            PlatformAdapterProvider,
            { adapter },
            createElement(WalletTestProvider, { value: wallet }, createElement(SettingsView)),
          ),
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const endpointsHeading = findElement(
        fakeDom.container,
        (el) => el.id === "settings-network-endpoints-heading",
      );
      expect(endpointsHeading).not.toBeNull();
      expect(endpointsHeading?.tagName).toBe("H3");

      const rotateHeading = findElement(
        fakeDom.container,
        (el) => el.id === "settings-rotate-signer-heading",
      );
      expect(rotateHeading).not.toBeNull();
      expect(rotateHeading?.tagName).toBe("H3");

      const smartAccountTrigger = findElement(
        fakeDom.container,
        (el) =>
          el.tagName === "BUTTON" &&
          el.getAttribute("aria-expanded") !== null &&
          el.textContent.includes(stroops.truncateStrKey(TEST_C_ADDRESS, 6, 5)),
      );
      const factoryTrigger = findElement(
        fakeDom.container,
        (el) =>
          el.tagName === "BUTTON" &&
          el.getAttribute("aria-expanded") !== null &&
          el.textContent.includes(stroops.truncateStrKey(factoryAddress, 6, 5)),
      );
      expect(smartAccountTrigger).not.toBeNull();
      expect(factoryTrigger).not.toBeNull();
      expect(smartAccountTrigger?.getAttribute("aria-expanded")).toBe("false");
      expect(factoryTrigger?.getAttribute("aria-expanded")).toBe("false");
      expect(smartAccountTrigger?.getAttribute("title")).toBeNull();
      expect(factoryTrigger?.getAttribute("title")).toBeNull();

      // Expand Smart Account InspectableAddress
      await act(async () => {
        smartAccountTrigger!.dispatchEvent(new FakeEvent("click"));
      });
      expect(smartAccountTrigger?.getAttribute("aria-expanded")).toBe("true");
      const smartPanelId = smartAccountTrigger?.getAttribute("aria-controls");
      expect(smartPanelId).toBeTruthy();
      const smartPanel = findElement(fakeDom.container, (el) => el.id === smartPanelId);
      expect(smartPanel?.textContent).toContain(TEST_C_ADDRESS);
      const smartCopyBtn = findElement(smartPanel!, (el) => el.tagName === "BUTTON");
      expect(inspectElement(smartCopyBtn!)).toEqual({
        ariaLabel: null,
        visibleLabel: "Copy",
        accessibleName: "Copy smart account address",
      });

      // Expand TurqFactory InspectableAddress
      await act(async () => {
        factoryTrigger!.dispatchEvent(new FakeEvent("click"));
      });
      expect(factoryTrigger?.getAttribute("aria-expanded")).toBe("true");
      const factoryPanelId = factoryTrigger?.getAttribute("aria-controls");
      expect(factoryPanelId).toBeTruthy();
      const factoryPanel = findElement(fakeDom.container, (el) => el.id === factoryPanelId);
      expect(factoryPanel?.textContent).toContain(factoryAddress);
      const factoryCopyBtn = findElement(factoryPanel!, (el) => el.tagName === "BUTTON");
      expect(inspectElement(factoryCopyBtn!)).toEqual({
        ariaLabel: null,
        visibleLabel: "Copy",
        accessibleName: "Copy turqfactory contract address",
      });

      // Collapse Smart Account InspectableAddress
      await act(async () => {
        smartAccountTrigger!.dispatchEvent(new FakeEvent("click"));
      });
      expect(smartAccountTrigger?.getAttribute("aria-expanded")).toBe("false");
      expect(findElement(fakeDom.container, (el) => el.id === smartPanelId)).toBeNull();
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      fakeDom.cleanup();
    }
  });

  it("uses zero hover-only HTML title attributes on DOM elements across packages/wallet-ui/src", () => {
    const srcRoot = resolve(import.meta.dirname, "../..");
    const violations: string[] = [];

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "__tests__" || entry.name === "testing") continue;
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.(?:ts|tsx)$/.test(entry.name)) {
          const content = readFileSync(fullPath, "utf8");
          const matches = content.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\btitle\s*=/g);
          for (const match of matches) {
            violations.push(`${fullPath}: <${match[1]} ... title=...>`);
          }
        }
      }
    };

    walk(srcRoot);
    expect(violations).toEqual([]);
  });
});
