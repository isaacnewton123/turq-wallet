import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../App";

describe("Native disclosure popover (pulse)", () => {
  it("renders TurqPulse Connect Wallet trigger and always-mounted popover='auto' region", () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-testid="pulse-connect-btn"');
    expect(html).toContain('data-testid="pulse-connect-dropdown"');
    expect(html).toContain('popover="auto"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/popovertarget="[^"]+-popover"/i);
    expect(html).toMatch(/aria-controls="[^"]+-popover"/);
    expect(html).toContain('role="region"');
    expect(html).toMatch(/aria-labelledby="[^"]+-trigger"/);
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain('role="menuitem"');
    expect(html).not.toContain('aria-haspopup="menu"');
    expect(html).not.toContain("z-40");

    const triggerIndex = html.indexOf('data-testid="pulse-connect-btn"');
    const popoverIndex = html.indexOf('data-testid="pulse-connect-dropdown"');
    expect(triggerIndex).toBeGreaterThan(-1);
    expect(popoverIndex).toBeGreaterThan(triggerIndex);

    // Header uses CSS container query, flex-wrap, decorative logo alt, and keeps brand title non-truncating.
    expect(html).toContain("@container/pulse-header");
    expect(html).toContain("flex-wrap");
    expect(html).toContain('alt=""');
    expect(html).toContain(
      '<span class="whitespace-nowrap text-sm font-semibold text-ink">TurqPulse</span>',
    );

    // When extension is not ready on SSR, Turq Web Wallet appears before Browser Extension in the popover.
    const webBtnIndex = html.indexOf('data-testid="pulse-connect-web-btn"');
    const extBtnIndex = html.indexOf('data-testid="pulse-connect-extension-btn"');
    expect(webBtnIndex).toBeGreaterThan(-1);
    expect(extBtnIndex).toBeGreaterThan(webBtnIndex);

    // Bottom CTA is rendered and modal dialog is closed by default.
    expect(html).toContain('data-testid="pulse-bottom-connect-btn"');
    expect(html).not.toContain('data-testid="pulse-connect-dialog"');

    // Footer Technical details summary and contract link include 24px minimum target sizing.
    expect(html).toMatch(
      /<summary[^>]*class="[^"]*\binline-flex\b[^"]*\bitems-center\b[^"]*\btouch-target-24\b[^"]*"[^>]*>Technical details<\/summary>/,
    );
    expect(html).toMatch(
      /<a[^>]*class="[^"]*\btouch-target-24\b[^"]*"[^>]*href="https:\/\/stellar\.expert\/explorer\/testnet\/contract\//,
    );
  });
});
