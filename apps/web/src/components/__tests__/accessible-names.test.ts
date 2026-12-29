import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { truncateStrKey } from "@turq/wallet-core";

const TEST_C_ADDRESS = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/components/theme-toggle", () => ({
  useTurqTheme: () => ({ theme: "dark", toggleTheme: vi.fn() }),
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    identity: { c_address: TEST_C_ADDRESS },
    accountInfo: { is_frozen: false },
    openReceiveModal: vi.fn(),
    openFreezeModal: vi.fn(),
    startTour: vi.fn(),
    lock: vi.fn(),
    announceNotice: vi.fn(),
  }),
}));

import { AccountMenu } from "@/components/account-menu";
import { AddressPill } from "@/components/address-pill";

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
  const ariaLabel = ariaLabelMatch?.[1] !== undefined ? decodeHtmlEntities(ariaLabelMatch[1]) : null;
  const title = titleMatch?.[1] !== undefined ? decodeHtmlEntities(titleMatch[1]) : null;
  const visibleLabel = extractText(innerHtml, { includeSrOnly: false });
  const accessibleName = ariaLabel ?? extractText(innerHtml, { includeSrOnly: true });

  return { ariaLabel, title, accessibleName, visibleLabel };
}

describe("WCAG 2.5.3 Label in Name for web AddressPill and AccountMenu", () => {
  it("computes AddressPill accessible name containing the visible truncated address and copy action", () => {
    const markup = renderToStaticMarkup(
      createElement(AddressPill, {
        address: TEST_C_ADDRESS,
        labelPrefix: "Wallet address",
      }),
    );

    const expectedVisible = truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.title).toBe(TEST_C_ADDRESS);
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Wallet address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
  });

  it("uses default Address prefix when labelPrefix is omitted on AddressPill", () => {
    const markup = renderToStaticMarkup(
      createElement(AddressPill, { address: TEST_C_ADDRESS }),
    );

    const expectedVisible = truncateStrKey(TEST_C_ADDRESS);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Copy Address`);
    expect(button.accessibleName).toContain(button.visibleLabel);
  });

  it("hides decorative avatar initials and includes truncated address and Account menu in AccountMenu trigger", () => {
    const markup = renderToStaticMarkup(createElement(AccountMenu));
    const expectedVisible = truncateStrKey(TEST_C_ADDRESS, 4, 4);
    const button = inspectButton(markup);

    expect(button.ariaLabel).toBeNull();
    expect(button.visibleLabel).toBe(expectedVisible);
    expect(button.accessibleName).toBe(`${expectedVisible} Account menu`);
    expect(button.accessibleName).toContain(button.visibleLabel);
    expect(button.accessibleName.startsWith(button.visibleLabel)).toBe(true);
    expect(markup).not.toContain('aria-haspopup="menu"');
    expect(markup).toContain('aria-controls="');
    expect(markup).toContain('aria-expanded="false"');
  });
});
