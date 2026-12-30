import {
  getToggleButtonProps,
  getToggleGroupProps,
} from "@turq/wallet-ui/primitives";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

function TestPulseToggleGroup({ active }: { active: "xlm" | "usdc" }) {
  return createElement(
    "div",
    getToggleGroupProps("Select vault asset"),
    createElement(
      "button",
      { type: "button", ...getToggleButtonProps(active === "xlm") },
      "XLM",
    ),
    createElement(
      "button",
      { type: "button", ...getToggleButtonProps(active === "usdc") },
      "USDC",
    ),
  );
}

describe("pulse a11y-controls", () => {
  it("renders named role='group' and aria-pressed states for toggle controls", () => {
    const html = renderToStaticMarkup(createElement(TestPulseToggleGroup, { active: "xlm" }));
    expect(html).toContain('role="group" aria-label="Select vault asset"');
    expect(html).toContain('aria-pressed="true">XLM</button>');
    expect(html).toContain('aria-pressed="false">USDC</button>');
  });
});
