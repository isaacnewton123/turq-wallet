import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  COMPACT_TEXT_LINK_CLASS,
  CompactActionLink,
  CompactCheckbox,
  CompactIconButton,
  CompactTextButton,
  CompactTextLink,
  compactTextLinkClassName,
} from "@turq/wallet-ui";

describe("web 24px hit-target utility and compact primitives", () => {
  it("defines @utility touch-target-24 in shared a11y.css imported by base.css and globals.css", () => {
    const globalsCss = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(globalsCss).toContain('@import "@turq/wallet-ui/styles/base.css"');
    const baseCss = readFileSync(
      resolve(process.cwd(), "../../packages/wallet-ui/src/styles/base.css"),
      "utf8",
    );
    expect(baseCss).toContain('@import "./a11y.css"');
    const a11yCss = readFileSync(
      resolve(process.cwd(), "../../packages/wallet-ui/src/styles/a11y.css"),
      "utf8",
    );
    expect(a11yCss).toMatch(
      /@utility\s+touch-target-24\s*\{[\s\S]*min-width:\s*24px;[\s\S]*min-height:\s*24px;/,
    );
  });

  it("renders CompactIconButton with touch-target-24 and button defaults", () => {
    const html = renderToStaticMarkup(
      createElement(
        CompactIconButton,
        { "aria-label": "Dismiss notification", className: "p-1 text-muted" },
        "x",
      ),
    );
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Dismiss notification"');
    expect(html).toContain("touch-target-24");
    expect(html).toContain("inline-flex");
    expect(html).toContain("items-center");
    expect(html).toContain("justify-center");
    expect(html).toContain("p-1 text-muted");
  });

  it("renders CompactActionLink with touch-target-24 and anchor attributes", () => {
    const html = renderToStaticMarkup(
      createElement(
        CompactActionLink,
        {
          href: "https://stellar.expert/explorer/testnet/tx/abc",
          target: "_blank",
          rel: "noopener noreferrer",
          "aria-label": "Open transaction receipt",
          className: "-my-1 -mr-1.5 text-primary",
        },
        "receipt",
      ),
    );
    expect(html).toContain("<a ");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('aria-label="Open transaction receipt"');
    expect(html).toContain("touch-target-24");
    expect(html).toContain("-my-1 -mr-1.5 text-primary");
  });

  it("renders CompactTextButton with touch-target-24, centered alignment, and disclosure ARIA props", () => {
    const html = renderToStaticMarkup(
      createElement(
        CompactTextButton,
        {
          className: "rounded-full bg-well px-2.5 py-0.5 text-[11px]",
          "aria-expanded": false,
          "aria-controls": "full-public-key-hex",
        },
        "Max",
      ),
    );
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="full-public-key-hex"');
    expect(html).toContain("touch-target-24");
    expect(html).toContain("inline-flex items-center justify-center");
    expect(html).toContain(">Max</button>");
  });

  it("renders CompactTextLink with touch-target-24 and without forced rounded-full icon styling", () => {
    expect(COMPACT_TEXT_LINK_CLASS).toContain("touch-target-24");
    expect(compactTextLinkClassName("gap-1.5 text-xs font-semibold")).toBe(
      `${COMPACT_TEXT_LINK_CLASS} gap-1.5 text-xs font-semibold`,
    );

    const html = renderToStaticMarkup(
      createElement(
        CompactTextLink,
        {
          href: "/agents",
          className: "gap-1.5 text-xs font-semibold text-primary hover:underline",
        },
        "Back to AI Assistants",
      ),
    );
    expect(html).toContain("<a ");
    expect(html).toContain('href="/agents"');
    expect(html).toContain("inline-flex items-center touch-target-24");
    expect(html).toContain("gap-1.5 text-xs font-semibold text-primary hover:underline");
    expect(html).not.toContain("rounded-full");
    expect(html).toContain(">Back to AI Assistants</a>");
  });

  it("renders CompactCheckbox with a 24px label hit area and forwarded checkbox ARIA attributes", () => {
    const html = renderToStaticMarkup(
      createElement(
        CompactCheckbox,
        {
          id: "rotate-ack",
          checked: true,
          onChange: () => {},
          "aria-invalid": true,
          "aria-describedby": "rotate-ack-error",
          labelClassName: "text-[11px] text-muted",
        },
        "I hold the recovery phrase for this replacement key.",
      ),
    );
    expect(html).toContain('<label for="rotate-ack"');
    expect(html).toContain("touch-target-24");
    expect(html).toContain("text-[11px] text-muted");
    expect(html).toContain('<input id="rotate-ack" type="checkbox"');
    expect(html).toContain("h-4 w-4");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="rotate-ack-error"');
    expect(html).toContain("checked");
    expect(html).toContain("I hold the recovery phrase for this replacement key.");
  });
});
