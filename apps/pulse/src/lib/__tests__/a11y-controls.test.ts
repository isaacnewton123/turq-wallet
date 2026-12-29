import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildTabId,
  buildTabPanelId,
  getToggleButtonProps,
  getToggleGroupProps,
  handleRovingTabKeyDown,
  resolveRovingIndex,
  useRovingTablist,
} from "../a11y-controls";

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

function TestPulseTablist({ active }: { active: "deposit" | "withdraw" }) {
  const tabs = useRovingTablist({
    items: ["deposit", "withdraw"] as const,
    value: active,
    onChange: () => {},
    idPrefix: "pulse",
  });
  return createElement(
    "div",
    null,
    createElement(
      "div",
      { role: "tablist", "aria-label": "Vault mode" },
      createElement("button", { type: "button", ...tabs.getTabProps("deposit") }, "Deposit"),
      createElement("button", { type: "button", ...tabs.getTabProps("withdraw") }, "Withdraw"),
    ),
    createElement("div", tabs.getTabPanelProps("deposit"), "Deposit form"),
    createElement("div", { ...tabs.getTabPanelProps("withdraw"), hidden: true }, "Withdraw form"),
  );
}

describe("pulse a11y-controls", () => {
  it("resolves ArrowLeft, ArrowRight, Home, and End navigation", () => {
    expect(resolveRovingIndex(2, 0, "ArrowRight")).toBe(1);
    expect(resolveRovingIndex(2, 1, "ArrowRight")).toBe(0);
    expect(resolveRovingIndex(2, 0, "ArrowLeft")).toBe(1);
    expect(resolveRovingIndex(2, 1, "Home")).toBe(0);
    expect(resolveRovingIndex(2, 0, "End")).toBe(1);
  });

  it("invokes onSelect and focusItem on arrow key navigation", () => {
    const onSelect = vi.fn();
    const focusItem = vi.fn();
    const preventDefault = vi.fn();

    expect(
      handleRovingTabKeyDown(
        { key: "ArrowRight", preventDefault },
        ["deposit", "withdraw"] as const,
        "deposit",
        onSelect,
        focusItem,
      ),
    ).toBe("withdraw");
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("withdraw");
    expect(focusItem).toHaveBeenCalledWith("withdraw");
  });

  it("renders named role='group' and aria-pressed states for toggle controls", () => {
    const html = renderToStaticMarkup(createElement(TestPulseToggleGroup, { active: "xlm" }));
    expect(html).toContain('role="group" aria-label="Select vault asset"');
    expect(html).toContain('aria-pressed="true">XLM</button>');
    expect(html).toContain('aria-pressed="false">USDC</button>');
  });

  it("renders roving tablist attributes and paired IDs", () => {
    expect(buildTabId("pulse", "deposit")).toBe("pulse-tab-deposit");
    expect(buildTabPanelId("pulse", "deposit")).toBe("pulse-panel-deposit");

    const html = renderToStaticMarkup(createElement(TestPulseTablist, { active: "deposit" }));
    expect(html).toContain('role="tab" aria-selected="true"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="tab" aria-selected="false"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('role="tabpanel"');
  });
});
