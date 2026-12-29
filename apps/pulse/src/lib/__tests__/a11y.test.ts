/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../App";
import appSource from "../../App.tsx?raw";

describe("TurqPulse accessibility semantics", () => {
  it("labels the contract link and hides decorative Sun/Moon and RefreshCw icons", () => {
    const html = renderToStaticMarkup(React.createElement(App));

    // Contract link has descriptive aria-label
    expect(html).toContain('aria-label="View TurqPulse contract on StellarExpert"');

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

  it("exposes a descriptive aria-label and polite live region for the connected address copy button", () => {
    expect(appSource).toContain('aria-label="Copy connected wallet address"');
    expect(appSource).toContain('data-testid="pulse-connected-address"');
    expect(appSource).toContain('role="status"');
    expect(appSource).toContain('aria-live="polite"');
    expect(appSource).toContain('aria-atomic="true"');
    expect(appSource).toContain('data-testid="pulse-copy-status"');
    expect(appSource).toContain('className="sr-only"');
    expect(appSource).toContain("Connected wallet address copied");
  });
});
