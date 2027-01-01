import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TechDetails } from "../tech-details";

describe("TechDetails", () => {
  it("applies overflow-x-auto and overscroll-x-contain on the disclosure body without blocking vertical scroll chaining", () => {
    const html = renderToStaticMarkup(
      <TechDetails label="Technical payload" testId="tech-details-panel" defaultOpen>
        <code>CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM</code>
      </TechDetails>,
    );

    expect(html).toContain('data-testid="tech-details-panel"');
    expect(html).toContain("Technical payload");
    expect(html).toMatch(/<div class="[^"]*overflow-x-auto[^"]*overscroll-x-contain[^"]*">/);
    expect(html).not.toMatch(/<div class="[^"]*\boverscroll-contain\b/);
  });
});
