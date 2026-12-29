import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
} from "../components/form-field";

describe("FormField (extension)", () => {
  it("associates label, hint, and valid ARIA state with the control", () => {
    const html = renderToStaticMarkup(
      React.createElement(FormField, {
        id: "ext-recipient-input",
        label: "Recipient address",
        hint: "Enter a Stellar G… or C… address.",
        children: (props) => React.createElement("input", { ...props, type: "text" }),
      }),
    );

    expect(html).toContain('<label for="ext-recipient-input"');
    expect(html).toContain('id="ext-recipient-input"');
    expect(html).toContain('aria-invalid="false"');
    expect(html).toContain('aria-describedby="ext-recipient-input-hint"');
    expect(html).not.toContain('id="ext-recipient-input-error"');
  });

  it("sets aria-invalid and links persistent inline error text without role=alert", () => {
    const html = renderToStaticMarkup(
      React.createElement(FormField, {
        id: "ext-amount-input",
        label: "Amount (XLM)",
        hint: "Up to 7 decimal places.",
        error: "Enter an amount greater than 0 XLM.",
        children: (props) => React.createElement("input", { ...props, type: "text" }),
      }),
    );

    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(
      'aria-describedby="ext-amount-input-hint ext-amount-input-error"',
    );
    expect(html).toContain('id="ext-amount-input-error"');
    expect(html).toContain("Enter an amount greater than 0 XLM.");
    expect(html).not.toContain('role="alert"');
  });

  it("generates stable matching IDs via useId when id prop is omitted", () => {
    const html = renderToStaticMarkup(
      React.createElement(FormField, {
        label: "Pairing link",
        error: "Paste a valid pairing link.",
        children: (props) => React.createElement("input", { ...props, type: "text" }),
      }),
    );

    const forMatch = html.match(/<label for="([^"]+)"/);
    expect(forMatch).not.toBeNull();
    const generatedId = forMatch![1];
    expect(html).toContain(`id="${generatedId}"`);
    expect(html).toContain(`aria-describedby="${generatedId}-error"`);
    expect(html).toContain(`id="${generatedId}-error"`);
  });
});

describe("FieldsetGroup (extension)", () => {
  it("renders semantic fieldset/legend with CSS reset and group error binding", () => {
    const html = renderToStaticMarkup(
      React.createElement(FieldsetGroup, {
        id: "ext-agent-scopes",
        legend: "Allowed permissions",
        error: "Select at least one permission.",
        children: React.createElement(
          "label",
          null,
          React.createElement("input", { type: "checkbox" }),
          "Send payments",
        ),
      }),
    );

    expect(html).toContain('<fieldset id="ext-agent-scopes"');
    expect(html).toContain('aria-describedby="ext-agent-scopes-error"');
    expect(html).toContain("border-0");
    expect(html).toContain("min-w-0");
    expect(html).toContain("<legend");
    expect(html).toContain("Allowed permissions");
    expect(html).toContain('<div class="mt-2 flex flex-wrap gap-2">');
    expect(html).toContain('id="ext-agent-scopes-error"');
    expect(html).not.toContain('role="alert"');
  });
});

describe("focusFirstInvalidField (extension)", () => {
  it("focuses the first invalid field in order and returns its key", () => {
    const firstFocus = vi.fn();
    const secondFocus = vi.fn();

    const focused = focusFirstInvalidField(
      ["rotatePkHex", "rotateAck"] as const,
      { rotateAck: "Confirm backup.", rotatePkHex: "Invalid key length." },
      {
        rotatePkHex: { current: { focus: firstFocus } as unknown as HTMLElement },
        rotateAck: { current: { focus: secondFocus } as unknown as HTMLElement },
      },
    );

    expect(focused).toBe("rotatePkHex");
    expect(firstFocus).toHaveBeenCalledTimes(1);
    expect(secondFocus).not.toHaveBeenCalled();
  });

  it("returns null when no fields have errors", () => {
    const focus = vi.fn();
    expect(
      focusFirstInvalidField(
        ["maxPerTx"] as const,
        {},
        { maxPerTx: { current: { focus } as unknown as HTMLElement } },
      ),
    ).toBeNull();
    expect(focus).not.toHaveBeenCalled();
  });
});
