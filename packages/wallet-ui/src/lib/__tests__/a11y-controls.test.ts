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
    idPrefix: "wallet",
  });

  return createElement(
    "div",
    null,
    createElement(
      "div",
      { role: "tablist", "aria-label": "Test tabs" },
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

describe("a11y-controls", () => {
  describe("resolveRovingIndex", () => {
    it("moves right and wraps from last to first", () => {
      expect(resolveRovingIndex(3, 0, "ArrowRight")).toBe(1);
      expect(resolveRovingIndex(3, 1, "ArrowRight")).toBe(2);
      expect(resolveRovingIndex(3, 2, "ArrowRight")).toBe(0);
    });

    it("moves left and wraps from first to last", () => {
      expect(resolveRovingIndex(3, 2, "ArrowLeft")).toBe(1);
      expect(resolveRovingIndex(3, 1, "ArrowLeft")).toBe(0);
      expect(resolveRovingIndex(3, 0, "ArrowLeft")).toBe(2);
    });

    it("jumps to first on Home and last on End", () => {
      expect(resolveRovingIndex(3, 2, "Home")).toBe(0);
      expect(resolveRovingIndex(3, 0, "End")).toBe(2);
    });

    it("ignores unrelated keys and empty lists", () => {
      expect(resolveRovingIndex(3, 0, "Enter")).toBeNull();
      expect(resolveRovingIndex(3, 0, "Tab")).toBeNull();
      expect(resolveRovingIndex(3, 1, "Space")).toBeNull();
      expect(resolveRovingIndex(0, 0, "ArrowRight")).toBeNull();
    });
  });

  describe("handleRovingTabKeyDown", () => {
    const items = ["requests", "connected", "new"] as const;

    it("selects and focuses the target tab on ArrowRight, ArrowLeft, Home, and End", () => {
      const onSelect = vi.fn();
      const focusItem = vi.fn();
      const preventDefault = vi.fn();

      expect(
        handleRovingTabKeyDown(
          { key: "ArrowRight", preventDefault },
          items,
          "requests",
          onSelect,
          focusItem,
        ),
      ).toBe("connected");
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith("connected");
      expect(focusItem).toHaveBeenCalledWith("connected");

      expect(
        handleRovingTabKeyDown(
          { key: "ArrowLeft", preventDefault },
          items,
          "requests",
          onSelect,
          focusItem,
        ),
      ).toBe("new");
      expect(onSelect).toHaveBeenCalledWith("new");
      expect(focusItem).toHaveBeenCalledWith("new");

      expect(
        handleRovingTabKeyDown(
          { key: "End", preventDefault },
          items,
          "requests",
          onSelect,
          focusItem,
        ),
      ).toBe("new");

      expect(
        handleRovingTabKeyDown(
          { key: "Home", preventDefault },
          items,
          "new",
          onSelect,
          focusItem,
        ),
      ).toBe("requests");
    });

    it("ignores modified shortcuts like Alt+ArrowLeft", () => {
      const onSelect = vi.fn();
      const focusItem = vi.fn();
      const preventDefault = vi.fn();

      expect(
        handleRovingTabKeyDown(
          { key: "ArrowLeft", altKey: true, preventDefault },
          items,
          "connected",
          onSelect,
          focusItem,
        ),
      ).toBeNull();
      expect(preventDefault).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(focusItem).not.toHaveBeenCalled();
    });
  });

  describe("useRovingTablist", () => {
    it("assigns roving tabIndex, aria-selected, and paired tab/tabpanel IDs", () => {
      const html = renderToStaticMarkup(
        createElement(TestTablist, {
          items: ["tokens", "activity"],
          value: "activity",
        }),
      );

      // Extract tab IDs and aria-controls / aria-labelledby pairings
      const tokensTabIdMatch = html.match(/id="([^"]*-tab-tokens)"/);
      const activityTabIdMatch = html.match(/id="([^"]*-tab-activity)"/);
      const tokensPanelIdMatch = html.match(/id="([^"]*-panel-tokens)"/);
      const activityPanelIdMatch = html.match(/id="([^"]*-panel-activity)"/);

      expect(tokensTabIdMatch?.[1]).toBeTruthy();
      expect(activityTabIdMatch?.[1]).toBeTruthy();
      expect(tokensPanelIdMatch?.[1]).toBeTruthy();
      expect(activityPanelIdMatch?.[1]).toBeTruthy();

      // Inactive tokens tab: aria-selected="false", tabIndex=-1, links to tokens panel
      expect(html).toContain(
        `id="${tokensTabIdMatch?.[1]}" role="tab" aria-selected="false" aria-controls="${tokensPanelIdMatch?.[1]}" tabindex="-1"`,
      );
      // Active activity tab: aria-selected="true", tabIndex=0, links to activity panel
      expect(html).toContain(
        `id="${activityTabIdMatch?.[1]}" role="tab" aria-selected="true" aria-controls="${activityPanelIdMatch?.[1]}" tabindex="0"`,
      );
      // Panels link back via aria-labelledby
      expect(html).toContain(
        `id="${tokensPanelIdMatch?.[1]}" role="tabpanel" aria-labelledby="${tokensTabIdMatch?.[1]}" tabindex="0" hidden=""`,
      );
      expect(html).toContain(
        `id="${activityPanelIdMatch?.[1]}" role="tabpanel" aria-labelledby="${activityTabIdMatch?.[1]}" tabindex="0">Panel activity`,
      );
    });

    it("generates deterministic tab and panel IDs from a base ID", () => {
      expect(buildTabId("agents", "requests")).toBe("agents-tab-requests");
      expect(buildTabPanelId("agents", "requests")).toBe("agents-panel-requests");
    });
  });

  describe("toggle group helpers", () => {
    it("exposes named group and aria-pressed state", () => {
      expect(getToggleGroupProps("Configuration snippet format")).toEqual({
        role: "group",
        "aria-label": "Configuration snippet format",
      });
      expect(getToggleButtonProps(true)).toEqual({ "aria-pressed": true });
      expect(getToggleButtonProps(false)).toEqual({ "aria-pressed": false });
    });
  });
});
