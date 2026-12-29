import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
} from "../form-field";

describe("FormField (pulse)", () => {
  it("associates label, hint, and valid ARIA state with the control", () => {
    const html = renderToStaticMarkup(
      React.createElement(FormField, {
        id: "pulse-recipient",
        label: "Recipient address",
        hint: "Stellar G… or C… address.",
        children: (props) => React.createElement("input", { ...props, type: "text" }),
      }),
    );

    expect(html).toContain('<label for="pulse-recipient"');
    expect(html).toContain('id="pulse-recipient"');
    expect(html).toContain('aria-invalid="false"');
    expect(html).toContain('aria-describedby="pulse-recipient-hint"');
  });

  it("sets aria-invalid and links persistent inline error text without role=alert", () => {
    const html = renderToStaticMarkup(
      React.createElement(FormField, {
        id: "pulse-amount",
        label: "Amount (XLM)",
        error: "Enter a positive amount in XLM.",
        children: (props) => React.createElement("input", { ...props, type: "text" }),
      }),
    );

    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="pulse-amount-error"');
    expect(html).toContain('id="pulse-amount-error"');
    expect(html).toContain("Enter a positive amount in XLM.");
    expect(html).not.toContain('role="alert"');
  });
});

describe("FieldsetGroup (pulse)", () => {
  it("renders semantic fieldset/legend with CSS reset and group error binding", () => {
    const html = renderToStaticMarkup(
      React.createElement(FieldsetGroup, {
        id: "pulse-options",
        legend: "Payment options",
        error: "Select an option.",
        children: React.createElement("span", null, "Option A"),
      }),
    );

    expect(html).toContain('<fieldset id="pulse-options"');
    expect(html).toContain('aria-describedby="pulse-options-error"');
    expect(html).toContain("<legend");
    expect(html).toContain("Payment options");
    expect(html).toContain('id="pulse-options-error"');
    expect(html).not.toContain('role="alert"');
  });
});

describe("focusFirstInvalidField (pulse)", () => {
  it("focuses the first invalid field in order", () => {
    const firstFocus = vi.fn();
    const secondFocus = vi.fn();

    const focused = focusFirstInvalidField(
      ["recipient", "amount"] as const,
      { amount: "Invalid amount." },
      {
        recipient: { current: { focus: firstFocus } as unknown as HTMLElement },
        amount: { current: { focus: secondFocus } as unknown as HTMLElement },
      },
    );

    expect(focused).toBe("amount");
    expect(firstFocus).not.toHaveBeenCalled();
    expect(secondFocus).toHaveBeenCalledTimes(1);
  });
});
