import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const baseCss = readFileSync(
  new URL("../../../../../packages/wallet-ui/src/styles/base.css", import.meta.url),
  "utf8",
);
const appTsx = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");

describe("apps/pulse CSS scroll-padding (WCAG 2.2 SC 2.4.11 / C43)", () => {
  it("imports shared base.css instead of duplicating --pulse-scroll-pad-top", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain("--pulse-scroll-pad-top");
    expect(indexCss).not.toContain("scroll-padding-top");
  });

  it("inherits --turq-scroll-pad-top from base.css at or above the 64px (4rem) sticky header plus outline clearance", () => {
    const match = baseCss.match(/--turq-scroll-pad-top:\s*([\d.]+)rem;/);
    expect(match).not.toBeNull();
    const remValue = Number.parseFloat(match?.[1] ?? "0");
    // min-h-16 header is at least 4rem (64px); plus >= 4px outline/offset clearance -> >= 4.25rem
    expect(remValue).toBeGreaterThanOrEqual(4.5);
    expect(baseCss).toMatch(/html\s*\{[^}]*scroll-padding-top:\s*var\(--turq-scroll-pad-top\);/s);
  });

  it("keeps document-level scrolling with the min-h-16 sticky header in App.tsx", () => {
    expect(appTsx).toContain(
      'className="@container/pulse-header sticky top-0 z-30 border-b border-hairline bg-surface"',
    );
    expect(appTsx).toContain("min-h-16");
    expect(appTsx).toContain("min-h-dvh");
    expect(appTsx).not.toContain("min-h-screen");
    expect(baseCss).toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(baseCss).not.toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*hidden;/s);
  });
});
