import {
  COMPACT_TEXT_LINK_CLASS,
  CompactTextButton,
  CompactTextLink,
  compactTextLinkClassName,
} from "@turq/wallet-ui/primitives";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("pulse 24px hit-target compact primitives", () => {
  it("renders CompactTextButton with touch-target-24", () => {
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

  it("renders CompactTextLink with touch-target-24 and without forced rounded-full icon styling", () => {
    expect(COMPACT_TEXT_LINK_CLASS).toContain("touch-target-24");
    expect(compactTextLinkClassName("hover:text-ink")).toBe(
      `${COMPACT_TEXT_LINK_CLASS} hover:text-ink`,
    );

    const html = renderToStaticMarkup(
      createElement(
        CompactTextLink,
        {
          href: "https://turqwallet.xyz",
          target: "_blank",
          rel: "noopener noreferrer",
          className: "hover:text-ink",
        },
        "turqwallet.xyz",
      ),
    );
    expect(html).toContain("<a ");
    expect(html).toContain('href="https://turqwallet.xyz"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("inline-flex items-center touch-target-24");
    expect(html).toContain("hover:text-ink");
    expect(html).not.toContain("rounded-full");
    expect(html).toContain(">turqwallet.xyz</a>");
  });
});
