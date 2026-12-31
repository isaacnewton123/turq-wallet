import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTabId,
  buildTabPanelId,
  getToggleButtonProps,
  getToggleGroupProps,
  handleRovingTabKeyDown,
  resolveRovingIndex,
  useRovingTablist,
  type TabPanelPropsOptions,
} from "../a11y-controls";
import {
  FakeEvent,
  findElements,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
} from "../../testing/dom-shim";

function TestTablist({
  items,
  value,
  panelOptions,
}: {
  items: readonly string[];
  value: string;
  panelOptions?: Partial<Record<string, TabPanelPropsOptions>>;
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
        { key: item, ...tabs.getTabPanelProps(item, panelOptions?.[item]) },
        `Panel ${item}`,
      ),
    ),
  );
}

function InteractiveTablist({
  items,
  initialValue,
  onSelectSpy,
  panelOptions,
  withButtonInPanel,
}: {
  items: readonly string[];
  initialValue: string;
  onSelectSpy?: (next: string) => void;
  panelOptions?: Partial<Record<string, TabPanelPropsOptions>>;
  withButtonInPanel?: string;
}) {
  const [active, setActive] = useState(initialValue);
  const handleChange = (next: string) => {
    onSelectSpy?.(next);
    setActive(next);
  };
  const tabs = useRovingTablist({
    items,
    value: active,
    onChange: handleChange,
    idPrefix: "interactive",
  });

  return createElement(
    "div",
    null,
    createElement(
      "div",
      { role: "tablist", "aria-label": "Interactive tabs" },
      ...items.map((item) =>
        createElement(
          "button",
          {
            key: item,
            type: "button",
            ...tabs.getTabProps(item),
            onClick: () => handleChange(item),
          },
          item,
        ),
      ),
    ),
    ...items.map((item) =>
      createElement(
        "div",
        { key: item, ...tabs.getTabPanelProps(item, panelOptions?.[item]) },
        withButtonInPanel === item
          ? createElement("button", { type: "button" }, `Action ${item}`)
          : `Panel ${item}`,
      ),
    ),
  );
}

function ControlledTablist({
  items,
  value,
  onChange,
  panelOptions,
}: {
  items: readonly string[];
  value: string;
  onChange: (next: string) => void;
  panelOptions?: Partial<Record<string, TabPanelPropsOptions>>;
}) {
  const tabs = useRovingTablist({
    items,
    value,
    onChange,
    idPrefix: "controlled",
  });

  return createElement(
    "div",
    null,
    createElement(
      "div",
      { role: "tablist", "aria-label": "Controlled tabs" },
      ...items.map((item) =>
        createElement("button", { key: item, type: "button", ...tabs.getTabProps(item) }, item),
      ),
    ),
    ...items.map((item) =>
      createElement(
        "div",
        { key: item, ...tabs.getTabPanelProps(item, panelOptions?.[item]) },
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
        handleRovingTabKeyDown({ key: "Home", preventDefault }, items, "new", onSelect, focusItem),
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
    let dom: FakeDomEnv | null = null;
    let root: Root | null = null;

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      dom?.cleanup();
      dom = null;
    });

    it("assigns roving tabIndex, aria-selected, paired tab/tabpanel IDs, and omits tabIndex on hidden panels", () => {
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
      // Inactive panel omits tabIndex and is hidden; active panel without focusable children gets tabIndex=0
      expect(html).toContain(
        `id="${tokensPanelIdMatch?.[1]}" role="tabpanel" aria-labelledby="${tokensTabIdMatch?.[1]}" hidden=""`,
      );
      expect(html).toContain(
        `id="${activityPanelIdMatch?.[1]}" role="tabpanel" aria-labelledby="${activityTabIdMatch?.[1]}" tabindex="0">Panel activity`,
      );
    });

    it("omits tabIndex on an active panel when hasFocusableContent is true", () => {
      const html = renderToStaticMarkup(
        createElement(TestTablist, {
          items: ["tokens", "activity"],
          value: "tokens",
          panelOptions: {
            tokens: { hasFocusableContent: true },
            activity: { hasFocusableContent: false },
          },
        }),
      );

      expect(html).toMatch(
        /id="[^"]*-panel-tokens" role="tabpanel" aria-labelledby="[^"]*-tab-tokens">Panel tokens/,
      );
      expect(html).toMatch(
        /id="[^"]*-panel-activity" role="tabpanel" aria-labelledby="[^"]*-tab-activity" hidden="">Panel activity/,
      );
    });

    it('applies hidden="until-found" to inactive panels, supports plain hidden fallback, and syncs active tab on beforematch', async () => {
      dom = setupFakeDom();
      root = createRoot(dom.container as unknown as Element);
      const onSelectSpy = vi.fn();

      await act(async () => {
        root?.render(
          createElement(InteractiveTablist, {
            items: ["requests", "connected", "new"],
            initialValue: "requests",
            onSelectSpy,
            panelOptions: {
              requests: { hasFocusableContent: false },
              connected: { hasFocusableContent: true },
              new: { hasFocusableContent: true, untilFound: false },
            },
          }),
        );
      });

      const tabs = findElements(dom.container, (el) => el.getAttribute("role") === "tab");
      const panels = findElements(dom.container, (el) => el.getAttribute("role") === "tabpanel");
      expect(tabs.length).toBe(3);
      expect(panels.length).toBe(3);

      const [requestsTab, connectedTab, newTab] = tabs as [FakeElement, FakeElement, FakeElement];
      const [requestsPanel, connectedPanel, newPanel] = panels as [
        FakeElement,
        FakeElement,
        FakeElement,
      ];

      // Initial state: active requests panel has no hidden and tabIndex=0; inactive panels have hidden="until-found" (or plain hidden when untilFound: false) and no tabIndex
      expect(requestsPanel.hasAttribute("hidden")).toBe(false);
      expect(requestsPanel.getAttribute("tabindex")).toBe("0");
      expect(connectedPanel.getAttribute("hidden")).toBe("until-found");
      expect(connectedPanel.hasAttribute("tabindex")).toBe(false);
      expect(newPanel.getAttribute("hidden")).toBe("");
      expect(newPanel.hasAttribute("tabindex")).toBe(false);

      const connectedScrollSpy = vi.spyOn(connectedTab, "scrollIntoView");

      // Simulate browser Find-in-Page match firing beforematch on inactive "connected" panel
      await act(async () => {
        connectedPanel.dispatchEvent(new FakeEvent("beforematch", { bubbles: true }));
      });

      expect(onSelectSpy).toHaveBeenCalledWith("connected");
      expect(requestsTab.getAttribute("aria-selected")).toBe("false");
      expect(connectedTab.getAttribute("aria-selected")).toBe("true");
      expect(newTab.getAttribute("aria-selected")).toBe("false");
      expect(requestsPanel.getAttribute("hidden")).toBe("until-found");
      expect(requestsPanel.hasAttribute("tabindex")).toBe(false);
      expect(connectedPanel.hasAttribute("hidden")).toBe(false);
      // connected panel declares hasFocusableContent: true so it omits tabIndex
      expect(connectedPanel.hasAttribute("tabindex")).toBe(false);
      expect(connectedScrollSpy).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
        container: "nearest",
      });
    });

    it("scrolls focused and programmatically selected tabs into view inside the nearest scroll container", async () => {
      dom = setupFakeDom();
      root = createRoot(dom.container as unknown as Element);
      const onChange = vi.fn();

      await act(async () => {
        root?.render(
          createElement(ControlledTablist, {
            items: ["requests", "connected", "new"],
            value: "requests",
            onChange,
          }),
        );
      });

      const tabs = findElements(dom.container, (el) => el.getAttribute("role") === "tab");
      const [requestsTab, connectedTab, newTab] = tabs as [FakeElement, FakeElement, FakeElement];
      const connectedScrollSpy = vi.spyOn(connectedTab, "scrollIntoView");
      const newScrollSpy = vi.spyOn(newTab, "scrollIntoView");

      // Keyboard navigation via React props onKeyDown (ArrowRight -> connected)
      const propsKey = Object.keys(requestsTab).find((k) => k.startsWith("__reactProps$"));
      expect(propsKey).toBeTruthy();
      const reactProps = (requestsTab as unknown as Record<string, Record<string, unknown>>)[
        propsKey!
      ];
      const onKeyDown = reactProps?.onKeyDown as
        ((ev: { key: string; preventDefault: () => void }) => void) | undefined;
      expect(typeof onKeyDown).toBe("function");

      await act(async () => {
        onKeyDown?.({ key: "ArrowRight", preventDefault: vi.fn() });
      });

      expect(onChange).toHaveBeenCalledWith("connected");
      expect(connectedTab.focused).toBe(true);
      expect(connectedScrollSpy).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
        container: "nearest",
      });

      // Programmatic value switch to "new" scrolls newTab into view
      await act(async () => {
        root?.render(
          createElement(ControlledTablist, {
            items: ["requests", "connected", "new"],
            value: "new",
            onChange,
          }),
        );
      });

      expect(newScrollSpy).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
        container: "nearest",
      });
    });

    it("detects focusable descendants via DOM inspection when hasFocusableContent is omitted", async () => {
      dom = setupFakeDom();
      root = createRoot(dom.container as unknown as Element);

      await act(async () => {
        root?.render(
          createElement(InteractiveTablist, {
            items: ["tokens", "activity"],
            initialValue: "tokens",
            withButtonInPanel: "tokens",
          }),
        );
      });

      const panels = findElements(dom.container, (el) => el.getAttribute("role") === "tabpanel");
      const [tokensPanel, activityPanel] = panels as [FakeElement, FakeElement];
      const innerButton = findElements(tokensPanel, (el) => el.tagName === "BUTTON")[0];
      expect(innerButton).toBeTruthy();

      // Wire querySelectorAll on the fake tokens panel to return its inner button, then re-render active
      tokensPanel.querySelectorAll = () => [innerButton];

      await act(async () => {
        activityPanel.dispatchEvent(new FakeEvent("beforematch", { bubbles: true }));
      });
      // activityPanel has no focusable children -> tabIndex="0"
      expect(activityPanel.getAttribute("tabindex")).toBe("0");
      expect(tokensPanel.hasAttribute("tabindex")).toBe(false);

      await act(async () => {
        tokensPanel.dispatchEvent(new FakeEvent("beforematch", { bubbles: true }));
      });
      // tokensPanel has a focusable button -> omits tabIndex
      expect(tokensPanel.hasAttribute("tabindex")).toBe(false);
      expect(activityPanel.hasAttribute("tabindex")).toBe(false);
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
