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

    // Header uses CSS container query and keeps brand title non-truncating.
    expect(html).toContain("@container/pulse-header");
    expect(html).toContain(
      '<span class="whitespace-nowrap text-sm font-semibold text-ink">TurqPulse</span>',
    );
  });
});
