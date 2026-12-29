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
} from "@/lib/a11y-controls";

function TestTablist({
  items,
  value,
}: {
  items: readonly string[];
  value: string;
}) {
  const tabs = useRovingTablist({
    items,
    value,
    onChange: () => {},
    idPrefix: "ext-wallet",
  });

  return createElement(
    "div",
    null,
    createElement(
      "div",
      { role: "tablist", "aria-label": "Extension test tabs" },
      ...items.map((item) =>
        createElement("button", { key: item, type: "button", ...tabs.getTabProps(item) }, item),
      ),
    ),
    ...items.map((item) =>
      createElement(
        "div",
        { key: item, ...tabs.getTabPanelProps(item), hidden: item !== value },
        `Panel ${item}`,
      ),
    ),
  );
}

describe("extension a11y-controls", () => {
  it("resolves ArrowLeft, ArrowRight, Home, and End with wrap-around", () => {
    expect(resolveRovingIndex(2, 0, "ArrowRight")).toBe(1);
    expect(resolveRovingIndex(2, 1, "ArrowRight")).toBe(0);
    expect(resolveRovingIndex(2, 0, "ArrowLeft")).toBe(1);
    expect(resolveRovingIndex(3, 1, "Home")).toBe(0);
    expect(resolveRovingIndex(3, 1, "End")).toBe(2);
    expect(resolveRovingIndex(3, 1, "Space")).toBeNull();
  });

  it("handles keyboard switching and focuses the newly active tab", () => {
    const items = ["tokens", "activity"] as const;
    const onSelect = vi.fn();
    const focusItem = vi.fn();
    const preventDefault = vi.fn();

    expect(
      handleRovingTabKeyDown(
        { key: "ArrowRight", preventDefault },
        items,
        "tokens",
        onSelect,
        focusItem,
      ),
    ).toBe("activity");
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("activity");
    expect(focusItem).toHaveBeenCalledWith("activity");
  });

  it("renders roving tabIndex and paired aria-controls / aria-labelledby attributes", () => {
    const html = renderToStaticMarkup(
      createElement(TestTablist, {
        items: ["requests", "connected", "new"],
        value: "connected",
      }),
    );

    const requestsTabId = html.match(/id="([^"]*-tab-requests)"/)?.[1];
    const connectedTabId = html.match(/id="([^"]*-tab-connected)"/)?.[1];
    const connectedPanelId = html.match(/id="([^"]*-panel-connected)"/)?.[1];

    expect(requestsTabId).toBeTruthy();
    expect(connectedTabId).toBeTruthy();
    expect(connectedPanelId).toBeTruthy();

    expect(html).toContain(`id="${requestsTabId}" role="tab" aria-selected="false"`);
    expect(html).toContain(`tabindex="-1"`);
    expect(html).toContain(
      `id="${connectedTabId}" role="tab" aria-selected="true" aria-controls="${connectedPanelId}" tabindex="0"`,
    );
    expect(html).toContain(
      `id="${connectedPanelId}" role="tabpanel" aria-labelledby="${connectedTabId}" tabindex="0"`,
    );
  });

  it("exposes deterministic IDs and toggle group props", () => {
    expect(buildTabId("portfolio", "tokens")).toBe("portfolio-tab-tokens");
    expect(buildTabPanelId("portfolio", "tokens")).toBe("portfolio-panel-tokens");
    expect(getToggleGroupProps("Configuration snippet format")).toEqual({
      role: "group",
      "aria-label": "Configuration snippet format",
    });
    expect(getToggleButtonProps(true)).toEqual({ "aria-pressed": true });
    expect(getToggleButtonProps(false)).toEqual({ "aria-pressed": false });
  });
});
