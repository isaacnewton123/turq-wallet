import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const baseCss = readFileSync(resolve(currentDir, "../../styles/base.css"), "utf8");
const a11yCss = readFileSync(resolve(currentDir, "../../styles/a11y.css"), "utf8");
const settingsViewTsx = readFileSync(
  resolve(currentDir, "../../components/views/settings-view.tsx"),
  "utf8",
);

function extractMediaBlock(css: string, mediaQuery: string, anchorSelector: string): string {
  const queryIdx = css.indexOf(mediaQuery);
  expect(queryIdx).toBeGreaterThanOrEqual(0);

  let searchFrom = 0;
  while (searchFrom < css.length) {
    const idx = css.indexOf(mediaQuery, searchFrom);
    if (idx === -1) break;
    const openBrace = css.indexOf("{", idx);
    if (openBrace === -1) break;

    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }

    if (closeBrace !== -1) {
      const block = css.slice(idx, closeBrace + 1);
      if (block.includes(anchorSelector)) {
        return block;
      }
      searchFrom = closeBrace + 1;
    } else {
      break;
    }
  }

  throw new Error(`Could not find ${mediaQuery} block containing ${anchorSelector}`);
}

describe("progressive CSS top-layer transitions", () => {
  it("defines reduced-motion-gated top-layer transitions for dialog.turq-dialog and ::backdrop in base.css", () => {
    const block = extractMediaBlock(
      baseCss,
      "@media (prefers-reduced-motion: no-preference)",
      "dialog.turq-dialog",
    );

    expect(block).toContain("dialog.turq-dialog");
    expect(block).toContain("dialog.turq-dialog[open]");
    expect(block).toContain("dialog.turq-dialog:modal");
    expect(block).toContain("dialog.turq-dialog[popover]:popover-open");
    expect(block).toContain("dialog.turq-dialog::backdrop");
    expect(block).toContain("transition-property: opacity, transform, display, overlay;");
    expect(block).toContain("transition-property: background-color, display, overlay;");
    expect(block).toContain("transition-behavior: allow-discrete;");
    expect(block).toContain("transition-duration: 180ms;");
    expect(block).toContain("@starting-style");

    // Ensure @starting-style appears after open-state declarations for proper cascade order
    const openStateIdx = block.indexOf("opacity: 1;");
    const startingStyleIdx = block.indexOf("@starting-style");
    expect(openStateIdx).toBeGreaterThan(-1);
    expect(startingStyleIdx).toBeGreaterThan(openStateIdx);

    // Never place allow-discrete inside the transition shorthand (Firefox 128 compatibility)
    expect(baseCss).not.toMatch(/transition\s*:[^;]*allow-discrete/);

    // Preserve overscroll-behavior: contain on modal dialog and backdrop
    expect(baseCss).toContain("overscroll-behavior: contain;");
  });

  it("defines reduced-motion-gated top-layer transitions for [popover].turq-disclosure-popover in a11y.css", () => {
    const block = extractMediaBlock(
      a11yCss,
      "@media (prefers-reduced-motion: no-preference)",
      "[popover].turq-disclosure-popover",
    );

    expect(block).toContain("[popover].turq-disclosure-popover");
    expect(block).toContain("[popover].turq-disclosure-popover:popover-open");
    expect(block).toContain("transition-property: opacity, transform, display, overlay;");
    expect(block).toContain("transition-behavior: allow-discrete;");
    expect(block).toContain("transition-duration: 180ms;");
    expect(block).toContain("@starting-style");

    const openStateIdx = block.indexOf("opacity: 1;");
    const startingStyleIdx = block.indexOf("@starting-style");
    expect(openStateIdx).toBeGreaterThan(-1);
    expect(startingStyleIdx).toBeGreaterThan(openStateIdx);

    // Never place allow-discrete inside the transition shorthand (Firefox 128 compatibility)
    expect(a11yCss).not.toMatch(/transition\s*:[^;]*allow-discrete/);

    // Preserve existing CSS Anchor Positioning guard
    expect(a11yCss).toContain("@supports (position-area: block-end)");
  });

  it("defines reduced-motion-gated progressive transitions for details::details-content in base.css", () => {
    const motionBlock = extractMediaBlock(
      baseCss,
      "@media (prefers-reduced-motion: no-preference)",
      "details::details-content",
    );

    expect(motionBlock).toContain("details::details-content");
    expect(motionBlock).toContain("details[open]::details-content");
    expect(motionBlock).toContain("transition-property: opacity, content-visibility;");
    expect(motionBlock).toContain("transition-duration: 180ms;");
    expect(motionBlock).toContain("transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);");
    expect(motionBlock).toContain("transition-behavior: allow-discrete;");

    const supportsBlock = extractMediaBlock(
      motionBlock,
      "@supports (interpolate-size: allow-keywords)",
      "interpolate-size: allow-keywords;",
    );

    expect(supportsBlock).toContain("details::details-content");
    expect(supportsBlock).toContain("interpolate-size: allow-keywords;");
    expect(supportsBlock).toContain("overflow: clip;");
    expect(supportsBlock).toContain("contain: layout;");
    expect(supportsBlock).toContain(
      "transition-property: block-size, opacity, content-visibility;",
    );
    expect(supportsBlock).toContain("details:not([open])::details-content");
    expect(supportsBlock).toContain("block-size: 0;");

    // Never place allow-discrete inside the transition shorthand (Firefox 128 compatibility)
    expect(baseCss).not.toMatch(/transition\s*:[^;]*allow-discrete/);
  });

  it("gates the public key disclosure chevron transition with motion-safe in settings-view.tsx", () => {
    const detailsMatch = settingsViewTsx.match(
      /<details className="group\/full-pk">[\s\S]*?<\/summary>/,
    );
    expect(detailsMatch).not.toBeNull();
    const summaryMarkup = detailsMatch?.[0] ?? "";
    expect(summaryMarkup).toContain("motion-safe:transition-transform");
    expect(summaryMarkup).toContain("motion-safe:duration-150");
    expect(summaryMarkup).not.toMatch(/(?<!motion-safe:)transition-transform/);
    expect(summaryMarkup).not.toMatch(/(?<!motion-safe:)duration-150/);
  });
});
