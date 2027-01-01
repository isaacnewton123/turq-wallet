import { describe, expect, it } from "vitest";
import {
  FakeEvent,
  FakeIFrameElement,
  FakeShadowRoot,
  blurInput,
  createDeferred,
  findByTestId,
  findElement,
  findElements,
  findParentForm,
  getReactProps,
  setCheckboxChecked,
  setInputValue,
  setupFakeDom,
  toggleCheckbox,
} from "../dom-shim";

describe("shared Node DOM test shim", () => {
  it("installs globals and restores absent and undefined originals on cleanup", () => {
    const g = globalThis as Record<string, unknown>;
    const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");
    const hadDocument = Object.prototype.hasOwnProperty.call(g, "document");
    const hadActEnv = Object.prototype.hasOwnProperty.call(g, "IS_REACT_ACT_ENVIRONMENT");
    const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

    g.IS_REACT_ACT_ENVIRONMENT = undefined;

    const dom = setupFakeDom({
      windowOverrides: { location: { origin: "https://app.turqwallet.xyz" } },
      querySelectorAll: (selector) => (selector === '[data-test="hit"]' ? [{ ok: true }] : []),
    });

    try {
      expect(g.window).toBe(dom.win);
      expect(g.document).toBe(dom.doc);
      expect(g.HTMLIFrameElement).toBe(FakeIFrameElement);
      expect(g.ShadowRoot).toBe(FakeShadowRoot);
      expect(g.IS_REACT_ACT_ENVIRONMENT).toBe(true);
      expect((dom.win.location as { origin: string }).origin).toBe("https://app.turqwallet.xyz");
      expect(dom.doc.querySelectorAll('[data-test="hit"]')).toEqual([{ ok: true }]);
      expect(dom.doc.querySelector('[data-test="hit"]')).toEqual({ ok: true });
      expect(dom.doc.querySelector('[data-test="miss"]')).toBeNull();
    } finally {
      dom.cleanup();
      dom.cleanup();
    }

    expect(Object.prototype.hasOwnProperty.call(g, "window")).toBe(hadWindow);
    expect(Object.prototype.hasOwnProperty.call(g, "document")).toBe(hadDocument);
    expect(Object.prototype.hasOwnProperty.call(g, "IS_REACT_ACT_ENVIRONMENT")).toBe(true);
    expect(g.IS_REACT_ACT_ENVIRONMENT).toBeUndefined();

    if (hadActEnv) {
      g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    } else {
      delete g.IS_REACT_ACT_ENVIRONMENT;
    }
  });

  it("supports bubbling FakeEvent defaults, classList sync, focus tracking, and tree search", () => {
    const dom = setupFakeDom();
    try {
      const form = dom.doc.createElement("form");
      const button = dom.doc.createElement("button");
      button.id = "submit-btn";
      button.classList.add("primary", "btn");
      expect(button.getAttribute("class")).toBe("primary btn");
      expect(button.classList.contains("primary")).toBe(true);
      expect(button.classList.toggle("primary")).toBe(false);
      expect(button.className).toBe("btn");

      form.appendChild(button);
      dom.container.appendChild(form);

      expect(dom.doc.getElementById("submit-btn")).toBe(button);
      expect(form.contains(button)).toBe(true);
      expect(findElement(dom.container, (el) => el.tagName === "BUTTON")).toBe(button);
      expect(findElements(dom.container, (el) => el.tagName === "FORM")).toEqual([form]);

      button.focus();
      expect(button.focused).toBe(true);
      expect(dom.doc.activeElement).toBe(button);

      const seen: string[] = [];
      form.addEventListener("click", (ev) => {
        seen.push(`${ev.type}:${ev.target === button}`);
      });

      const defaultEvent = new FakeEvent("click");
      expect(defaultEvent.bubbles).toBe(true);
      expect(defaultEvent.cancelable).toBe(true);
      button.dispatchEvent(defaultEvent);
      expect(seen).toEqual(["click:true"]);

      button.dispatchEvent(new FakeEvent("click", { bubbles: false }));
      expect(seen).toEqual(["click:true"]);
    } finally {
      dom.cleanup();
    }
  });

  it("updates input value and dispatches __reactProps$ onChange in setInputValue, throwing when missing", () => {
    const dom = setupFakeDom();
    try {
      const input = dom.doc.createElement("input");
      expect(() => setInputValue(null, "abc")).toThrow(/input element is null/);
      expect(() => setInputValue(input, "abc")).toThrow(/missing __reactProps\$/);

      const seen: string[] = [];
      (input as unknown as Record<string, unknown>).__reactProps$test = {
        onChange: (ev: { target: { value: string } }) => seen.push(ev.target.value),
      };

      setInputValue(input, "hello");
      expect(input.value).toBe("hello");
      expect(seen).toEqual(["hello"]);
    } finally {
      dom.cleanup();
    }
  });

  it("updates checkbox state and dispatches __reactProps$ onChange in setCheckboxChecked and toggleCheckbox", () => {
    const dom = setupFakeDom();
    try {
      const checkbox = dom.doc.createElement("input");
      expect(() => setCheckboxChecked(null, true)).toThrow(/checkbox element is null/);
      expect(() => setCheckboxChecked(checkbox, true)).toThrow(/missing __reactProps\$/);
      expect(() => toggleCheckbox(null)).toThrow(/checkbox element is null/);

      const seen: boolean[] = [];
      (checkbox as unknown as Record<string, unknown>).__reactProps$test = {
        onChange: (ev: { target: { checked: boolean } }) => seen.push(ev.target.checked),
      };

      setCheckboxChecked(checkbox, true);
      expect(checkbox.checked).toBe(true);
      toggleCheckbox(checkbox);
      expect(checkbox.checked).toBe(false);
      toggleCheckbox(checkbox);
      expect(checkbox.checked).toBe(true);
      expect(seen).toEqual([true, false, true]);
    } finally {
      dom.cleanup();
    }
  });

  it("extracts __reactProps$ with getReactProps and throws on null or missing props", () => {
    const dom = setupFakeDom();
    try {
      const button = dom.doc.createElement("button");
      expect(() => getReactProps(null)).toThrow(/element is null/);
      expect(() => getReactProps(button)).toThrow(/missing __reactProps\$/);

      const onClick = () => "clicked";
      (button as unknown as Record<string, unknown>).__reactProps$unit = { onClick };

      const props = getReactProps<{ onClick: () => string }>(button);
      expect(props.onClick()).toBe("clicked");
    } finally {
      dom.cleanup();
    }
  });

  it("blurs input and dispatches __reactProps$ onBlur in blurInput, throwing on null or missing props", () => {
    const dom = setupFakeDom();
    try {
      const input = dom.doc.createElement("input");
      expect(() => blurInput(null)).toThrow(/input element is null/);
      expect(() => blurInput(input)).toThrow(/missing __reactProps\$/);

      const seen: string[] = [];
      (input as unknown as Record<string, unknown>).__reactProps$unit = {
        onBlur: (ev: { target: { value: string } }) => seen.push(ev.target.value),
      };
      input.value = "42";
      input.focus();
      expect(input.focused).toBe(true);
      expect(dom.doc.activeElement).toBe(input);

      blurInput(input);
      expect(input.focused).toBe(false);
      expect(dom.doc.activeElement).toBeNull();
      expect(seen).toEqual(["42"]);

      // Succeeds without throwing if __reactProps$ is present without an onBlur handler
      const passiveInput = dom.doc.createElement("input");
      (passiveInput as unknown as Record<string, unknown>).__reactProps$unit = {};
      expect(() => blurInput(passiveInput)).not.toThrow();
    } finally {
      dom.cleanup();
    }
  });

  it("finds enclosing form elements with findParentForm and returns null when none exists", () => {
    const dom = setupFakeDom();
    try {
      const form = dom.doc.createElement("form");
      const wrapper = dom.doc.createElement("div");
      const input = dom.doc.createElement("input");
      const standalone = dom.doc.createElement("div");

      wrapper.appendChild(input);
      form.appendChild(wrapper);
      dom.container.appendChild(form);
      dom.container.appendChild(standalone);

      expect(findParentForm(input)).toBe(form);
      expect(findParentForm(form)).toBe(form);
      expect(findParentForm(standalone)).toBeNull();
      expect(findParentForm(null)).toBeNull();
    } finally {
      dom.cleanup();
    }
  });

  it("queries data-testid attributes with findByTestId and returns null when absent", () => {
    const dom = setupFakeDom();
    try {
      const section = dom.doc.createElement("section");
      const badge = dom.doc.createElement("span");
      badge.setAttribute("data-testid", "status-badge");
      section.appendChild(badge);
      dom.container.appendChild(section);

      expect(findByTestId(dom.container, "status-badge")).toBe(badge);
      expect(findByTestId(dom.container, "missing-id")).toBeNull();
    } finally {
      dom.cleanup();
    }
  });

  it("resolves and rejects promises via createDeferred", async () => {
    const ok = createDeferred<string>();
    ok.resolve("done");
    await expect(ok.promise).resolves.toBe("done");

    const err = createDeferred<number>();
    err.reject(new Error("boom"));
    await expect(err.promise).rejects.toThrow("boom");
  });
});
