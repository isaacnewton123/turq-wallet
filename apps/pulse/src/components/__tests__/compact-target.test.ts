import { CompactTextButton } from "@turq/wallet-ui/primitives";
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
});
