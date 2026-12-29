import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CompactActionLink,
  CompactIconButton,
  CompactTextButton,
} from "@/components/compact-target";

describe("extension 24px hit-target utility and compact primitives", () => {
  it("defines @utility touch-target-24 with 24x24px minimums in assets/globals.css", () => {
    const css = readFileSync(resolve(process.cwd(), "assets/globals.css"), "utf8");
    expect(css).toMatch(/@utility\s+touch-target-24\s*\{[\s\S]*min-width:\s*24px;[\s\S]*min-height:\s*24px;/);
  });

  it("renders CompactIconButton, CompactActionLink, and CompactTextButton with touch-target-24", () => {
    const iconHtml = renderToStaticMarkup(
      createElement(CompactIconButton, { "aria-label": "Clear token search" }, "x"),
    );
    expect(iconHtml).toContain('type="button"');
    expect(iconHtml).toContain("touch-target-24");

    const linkHtml = renderToStaticMarkup(
      createElement(
        CompactActionLink,
        { href: "https://stellar.expert", "aria-label": "Open transaction receipt" },
        "link",
      ),
    );
    expect(linkHtml).toContain("<a ");
    expect(linkHtml).toContain("touch-target-24");

    const textHtml = renderToStaticMarkup(
      createElement(CompactTextButton, { className: "px-1 text-xs" }, "Skip"),
    );
    expect(textHtml).toContain('type="button"');
    expect(textHtml).toContain("touch-target-24");
    expect(textHtml).toContain(">Skip</button>");
  });
});
