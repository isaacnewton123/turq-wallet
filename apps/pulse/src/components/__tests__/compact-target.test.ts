import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CompactActionLink,
  CompactIconButton,
  CompactTextButton,
} from "../compact-target";

describe("pulse 24px hit-target compact primitives", () => {
  it("renders CompactIconButton, CompactActionLink, and CompactTextButton with touch-target-24", () => {
    const iconHtml = renderToStaticMarkup(
      createElement(CompactIconButton, { "aria-label": "Close" }, "x"),
    );
    expect(iconHtml).toContain('type="button"');
    expect(iconHtml).toContain("touch-target-24");
    expect(iconHtml).toContain("inline-flex");

    const linkHtml = renderToStaticMarkup(
      createElement(CompactActionLink, { href: "https://stellar.expert" }, "receipt"),
    );
    expect(linkHtml).toContain("<a ");
    expect(linkHtml).toContain("touch-target-24");
    expect(linkHtml).toContain("inline-flex");

    const textHtml = renderToStaticMarkup(
      createElement(
        CompactTextButton,
        { className: "-my-1 shrink-0 rounded-md px-1 font-semibold underline" },
        "Dismiss",
      ),
    );
    expect(textHtml).toContain('type="button"');
    expect(textHtml).toContain("touch-target-24");
    expect(textHtml).toContain("inline-flex items-center justify-center");
    expect(textHtml).toContain(">Dismiss</button>");
  });
});
