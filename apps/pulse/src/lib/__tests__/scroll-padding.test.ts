import { describe, expect, it } from "vitest";

async function readTextFile(relativePath: string): Promise<string> {
  const fsModule = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (path: URL, encoding: string) => string;
  };
  return fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const indexCss = await readTextFile("../../index.css");
const appTsx = await readTextFile("../../App.tsx");

describe("apps/pulse CSS scroll-padding (WCAG 2.2 SC 2.4.11 / C43)", () => {
  it("defines --pulse-scroll-pad-top in :root at or above the 64px (4rem) sticky header plus outline clearance", () => {
    const match = indexCss.match(/--pulse-scroll-pad-top:\s*([\d.]+)rem;/);
    expect(match).not.toBeNull();
    const remValue = Number.parseFloat(match?.[1] ?? "0");
    // h-16 header is 4rem (64px); plus >= 4px outline/offset clearance -> >= 4.25rem
    expect(remValue).toBeGreaterThanOrEqual(4.5);
  });

  it("applies scroll-padding-top: var(--pulse-scroll-pad-top) on html", () => {
    expect(indexCss).toMatch(/html\s*\{[^}]*scroll-padding-top:\s*var\(--pulse-scroll-pad-top\);/s);
  });

  it("keeps document-level scrolling with the h-16 sticky header in App.tsx", () => {
    expect(appTsx).toContain('className="sticky top-0 z-30 border-b border-hairline bg-surface"');
    expect(appTsx).toContain("h-16");
    expect(appTsx).toContain("min-h-dvh");
    expect(appTsx).not.toContain("min-h-screen");
    expect(indexCss).toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(indexCss).not.toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*hidden;/s);
  });
});
