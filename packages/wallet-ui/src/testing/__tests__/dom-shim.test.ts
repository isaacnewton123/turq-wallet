import { describe, expect, it } from "vitest";
import {
  FakeEvent,
  FakeIFrameElement,
  FakeShadowRoot,
  findElement,
  findElements,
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
});
