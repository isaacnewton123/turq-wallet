/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../App";
import appSource from "../../App.tsx?raw";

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

describe("TurqPulse accessibility semantics", () => {
  it("labels the contract link via visible address plus sr-only context and hides decorative icons", () => {
    const html = renderToStaticMarkup(React.createElement(App));

    // Contract link starts with visible truncated contract ID and appends sr-only StellarExpert context
    const contractLinkMatch = html.match(
      /<a\b([^>]*href="https:\/\/stellar\.expert\/explorer\/testnet\/contract\/[^"]*"[^>]*)>([\s\S]*?)<\/a>/,
    );
    expect(contractLinkMatch).not.toBeNull();
    const contractLinkAttrs = contractLinkMatch?.[1] ?? "";
    const contractLinkInner = contractLinkMatch?.[2] ?? "";
    expect(contractLinkAttrs).not.toMatch(/\baria-label=/);

    const visibleLabel = extractText(contractLinkInner, { includeSrOnly: false });
    const accessibleName = extractText(contractLinkInner, { includeSrOnly: true });
    expect(visibleLabel.length).toBeGreaterThan(0);
    expect(accessibleName).toBe(`${visibleLabel} View TurqPulse contract on StellarExpert`);
    expect(accessibleName.startsWith(visibleLabel)).toBe(true);
    expect(contractLinkInner).toContain(
      '<span class="sr-only"> View TurqPulse contract on StellarExpert</span>',
    );

    // Theme toggle button icon is hidden from assistive technology
    const themeBtnMatch = html.match(
      /<button[^>]*aria-label="Switch to (?:light|dark) theme"[^>]*>([\s\S]*?)<\/button>/,
    );
    expect(themeBtnMatch).not.toBeNull();
    expect(themeBtnMatch?.[1]).toMatch(/<svg\b[^>]*aria-hidden="true"/);

    // Refresh balances button icon is hidden from assistive technology
    const refreshBtnMatch = html.match(
      /<button[^>]*aria-label="Refresh vault balances"[^>]*>([\s\S]*?)<\/button>/,
    );
    expect(refreshBtnMatch).not.toBeNull();
    expect(refreshBtnMatch?.[1]).toMatch(/<svg\b[^>]*aria-hidden="true"/);
  });

  it("appends sr-only copy context after the visible connected address and preserves the polite live region", () => {
    const testIdIdx = appSource.indexOf('data-testid="pulse-connected-address"');
    expect(testIdIdx).toBeGreaterThan(-1);
    const buttonStart = appSource.lastIndexOf("<button", testIdIdx);
    const buttonEnd = appSource.indexOf("</button>", testIdIdx);
    expect(buttonStart).toBeGreaterThan(-1);
    expect(buttonEnd).toBeGreaterThan(buttonStart);

    const buttonMarkup = appSource.slice(buttonStart, buttonEnd + "</button>".length);
    const openingTagEnd = buttonMarkup.indexOf('className="');
    const classAttrEnd = buttonMarkup.indexOf(">", openingTagEnd);
    const buttonAttrs = buttonMarkup.slice(0, classAttrEnd);
    const buttonBody = buttonMarkup.slice(classAttrEnd + 1);

    // No overriding aria-label; visible truncated address precedes leading-space sr-only copy context
    expect(buttonAttrs).not.toContain("aria-label=");
    expect(buttonBody).toContain("<span>{truncateAddress(account.cAddress, 4, 4)}</span>");
    expect(buttonBody).toContain(
      '<span className="sr-only">{" Copy connected wallet address"}</span>',
    );
    expect(buttonBody.indexOf("truncateAddress(account.cAddress, 4, 4)")).toBeLessThan(
      buttonBody.indexOf('className="sr-only"'),
    );

    // Polite status live region remains intact
    expect(appSource).toContain('role="status"');
    expect(appSource).toContain('aria-live="polite"');
    expect(appSource).toContain('aria-atomic="true"');
    expect(appSource).toContain('data-testid="pulse-copy-status"');
    expect(appSource).toContain('className="sr-only"');
    expect(appSource).toContain("Connected wallet address copied");
  });

  it("renders Confirmed transactions as a semantic list with distinct, WCAG 2.5.3-compliant StellarExpert links", () => {
    const receiptsSectionMatch = appSource.match(
      /Confirmed transactions<\/h2>([\s\S]*?)<\/section>/,
    );
    expect(receiptsSectionMatch).not.toBeNull();
    const receiptsSection = receiptsSectionMatch?.[1] ?? "";

    // Semantic ul/li container with list-none m-0 p-0 reset
    expect(receiptsSection).toMatch(
      /<ul\s+className="[^"]*\blist-none\b[^"]*\bm-0\b[^"]*\bp-0\b[^"]*"/,
    );
    expect(receiptsSection).toContain("<li");
    expect(receiptsSection).toContain("</li>");
    expect(receiptsSection).toContain("</ul>");

    // Link keeps visible "View on StellarExpert" text first and appends sr-only row label context
    const anchorMatch = receiptsSection.match(/<a\b([\s\S]*?)>([\s\S]*?)<\/a>/);
    expect(anchorMatch).not.toBeNull();
    const anchorAttrs = anchorMatch?.[1] ?? "";
    const anchorBody = anchorMatch?.[2] ?? "";

    expect(anchorAttrs).not.toContain("aria-label=");
    expect(anchorAttrs).toContain('rel="noopener noreferrer"');
    expect(anchorBody).toContain("View on StellarExpert");
    expect(anchorBody).toContain('<span className="sr-only"> for {item.label}</span>');
    expect(anchorBody.indexOf("View on StellarExpert")).toBeLessThan(
      anchorBody.indexOf('<span className="sr-only"> for {item.label}</span>'),
    );
  });

  it("renders vault summary rows as a semantic description list without direct <p> children", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    const dlMatch = html.match(/<dl\b([^>]*)>([\s\S]*?)<\/dl>/);
    expect(dlMatch).not.toBeNull();

    const dlAttrs = dlMatch?.[1] ?? "";
    const dlInner = dlMatch?.[2] ?? "";
    expect(dlAttrs).toMatch(/\bm-0\b/);

    // Verify only grouped <div> children sit directly inside <dl> (no direct <p>)
    const tokenRegex = /<\/?([a-zA-Z0-9-]+)(?:\s+[^<>]*)?\/?>/g;
    const directChildren: string[] = [];
    let depth = 0;
    for (const match of dlInner.matchAll(tokenRegex)) {
      const full = match[0];
      const tag = (match[1] ?? "").toLowerCase();
      if (full.startsWith("</")) {
        depth = Math.max(0, depth - 1);
      } else {
        if (depth === 0) directChildren.push(tag);
        if (!full.endsWith("/>")) depth += 1;
      }
    }
    expect(directChildren).toEqual(["div", "div"]);
    expect(directChildren).not.toContain("p");

    expect(dlInner).toContain('<dt class="text-muted">Network fee</dt>');
    expect(dlInner).toContain(
      '<dd class="m-0 font-semibold text-success">Free (Sponsored on Testnet)</dd>',
    );
    expect(dlInner).toContain('<dt class="text-muted">Authorization</dt>');
    expect(dlInner).toContain('<dd class="m-0 font-mono text-ink">ML-DSA-65</dd>');
  });
});
