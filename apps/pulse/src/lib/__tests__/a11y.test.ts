/// <reference types="vite/client" />
import { CopyButton } from "@turq/wallet-ui/primitives";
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
    const copyBtnStart = appSource.lastIndexOf("<CopyButton", testIdIdx);
    const copyBtnEnd = appSource.indexOf("<a", testIdIdx);
    expect(copyBtnStart).toBeGreaterThan(-1);
    expect(copyBtnEnd).toBeGreaterThan(copyBtnStart);

    const copyBtnSource = appSource.slice(copyBtnStart, copyBtnEnd);
    expect(copyBtnSource).not.toContain("aria-label=");
    expect(copyBtnSource).toContain("label={truncateAddress(account.cAddress, 4, 4)}");
    expect(copyBtnSource).toContain('srOnlyLabel=" Copy connected wallet address"');
    expect(copyBtnSource).toContain('copiedMessage: "Connected wallet address copied"');
    expect(copyBtnSource).toContain(
      'errorMessage: "Could not copy connected wallet address. Copy it manually."',
    );
    expect(copyBtnSource).toContain('testId: "pulse-copy-status"');

    // Render CopyButton with the same props to verify accessible markup and external live region
    const idleHtml = renderToStaticMarkup(
      React.createElement(CopyButton, {
        text: "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z",
        "data-testid": "pulse-connected-address",
        label: "CC7F…CB2Z",
        copiedLabel: "CC7F…CB2Z",
        errorLabel: "Copy failed",
        srOnlyLabel: " Copy connected wallet address",
        iconPosition: "end",
        liveStatus: {
          copiedMessage: "Connected wallet address copied",
          errorMessage: "Could not copy connected wallet address. Copy it manually.",
          testId: "pulse-copy-status",
        },
      }),
    );

    const buttonMatch = idleHtml.match(/<button\b([^>]*)>([\s\S]*?)<\/button>/);
    expect(buttonMatch).not.toBeNull();
    const buttonAttrs = buttonMatch?.[1] ?? "";
    const buttonInner = buttonMatch?.[2] ?? "";
    expect(buttonAttrs).not.toMatch(/\baria-label=/);
    expect(buttonInner).not.toContain("aria-live=");

    const visibleLabel = extractText(buttonInner, { includeSrOnly: false });
    const accessibleName = extractText(buttonInner, { includeSrOnly: true });
    expect(visibleLabel).toBe("CC7F…CB2Z");
    expect(accessibleName).toBe("CC7F…CB2Z Copy connected wallet address");
    expect(accessibleName.startsWith(visibleLabel)).toBe(true);

    // Sibling polite live region is outside <button> and updates for copied and error states
    const afterButton = idleHtml.slice((buttonMatch?.index ?? 0) + (buttonMatch?.[0].length ?? 0));
    expect(afterButton).toContain('role="status"');
    expect(afterButton).toContain('aria-live="polite"');
    expect(afterButton).toContain('aria-atomic="true"');
    expect(afterButton).toContain('data-testid="pulse-copy-status"');
    expect(afterButton).toContain('class="sr-only"');

    const errorHtml = renderToStaticMarkup(
      React.createElement(CopyButton, {
        status: "error",
        "data-testid": "pulse-connected-address",
        label: "CC7F…CB2Z",
        errorLabel: "Copy failed",
        srOnlyLabel: " Copy connected wallet address",
        liveStatus: {
          copiedMessage: "Connected wallet address copied",
          errorMessage: "Could not copy connected wallet address. Copy it manually.",
          testId: "pulse-copy-status",
        },
      }),
    );
    expect(errorHtml).toContain("Copy failed");
    expect(errorHtml).toContain("Could not copy connected wallet address. Copy it manually.");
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
    const anchorMatch = receiptsSection.match(
      /<CompactTextLink\b([\s\S]*?)>([\s\S]*?)<\/CompactTextLink>/,
    );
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
    expect(dlInner).toContain('<dd class="m-0 font-semibold text-success">Free on Testnet</dd>');
    expect(dlInner).toContain('<dt class="text-muted">Approval</dt>');
    expect(dlInner).toContain('<dd class="m-0 font-medium text-ink">Sign in Turq Wallet</dd>');
  });

  it("renders TestnetBadge disclosure without role=status or unexplained sponsored wording", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-testid="pulse-testnet-badge"');
    expect(html).toContain('data-testid="pulse-testnet-badge-popover"');
    expect(html).toContain("Practice mode (Testnet)");
    expect(html).toContain("free practice tokens with no real-world value and no network fees");
    expect(html).not.toContain("Sponsored on Testnet");

    const badgeButtonMatch = html.match(/<button\b[^>]*data-testid="pulse-testnet-badge"[^>]*>/);
    expect(badgeButtonMatch).not.toBeNull();
    expect(badgeButtonMatch?.[0]).not.toContain('role="status"');
    expect(badgeButtonMatch?.[0]).toMatch(/popovertarget=/i);
  });

  it("omits hover-only title attributes on header icon controls and applies translate=no to connected address and token symbols", () => {
    expect(appSource).not.toContain('title="View account on StellarExpert"');
    expect(appSource).not.toContain('title="Disconnect wallet"');
    expect(appSource).toContain('aria-label="View account on StellarExpert"');
    expect(appSource).toContain('aria-label="Disconnect wallet"');
    expect(appSource).toContain('labelTranslate="no"');

    // CopyButton with labelTranslate="no" wraps only the address text and keeps srOnlyLabel translatable
    const translatedCopyHtml = renderToStaticMarkup(
      React.createElement(CopyButton, {
        text: "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z",
        "data-testid": "pulse-connected-address",
        label: "CC7F…CB2Z",
        copiedLabel: "CC7F…CB2Z",
        labelTranslate: "no",
        errorLabel: "Copy failed",
        srOnlyLabel: " Copy connected wallet address",
      }),
    );
    expect(translatedCopyHtml).toContain('<span translate="no">CC7F…CB2Z</span>');
    expect(translatedCopyHtml).toContain(
      '<span class="sr-only"> Copy connected wallet address</span>',
    );

    // Token symbols in vault cards and available balance carry translate="no"
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain(
      '<span class="text-xs font-medium text-muted" translate="no">XLM</span>',
    );
    expect(html).toContain(
      '<span class="text-xs font-medium text-muted" translate="no">USDC</span>',
    );
    expect(appSource).toContain('<span translate="no">{cfg.symbol}</span>');
    expect(appSource).toContain('<span translate="no">{activeAsset.symbol}</span>');
  });
});
