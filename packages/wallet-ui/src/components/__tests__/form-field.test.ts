import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
  type FieldsetGroupProps,
  type FormFieldProps,
} from "../form-field";

function renderFormField(props: FormFieldProps): string {
  return renderToStaticMarkup(React.createElement(FormField, props));
}

function renderFieldsetGroup(props: FieldsetGroupProps): string {
  return renderToStaticMarkup(React.createElement(FieldsetGroup, props));
}

describe("FormField", () => {
  it("associates label, hint, and valid ARIA state with the control", () => {
    const html = renderFormField({
      id: "recipient-input",
      label: "Recipient address",
      hint: "Enter a Stellar G… or C… address.",
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    expect(html).toContain('<label for="recipient-input"');
    expect(html).toContain('id="recipient-input"');
    expect(html).toContain('aria-invalid="false"');
    expect(html).toContain('aria-describedby="recipient-input-hint"');
    expect(html).toContain('id="recipient-input-hint"');
    expect(html).toContain("Enter a Stellar G… or C… address.");
    expect(html.indexOf('id="recipient-input-hint"')).toBeLessThan(html.indexOf("<input"));
    expect(html).not.toContain("required");
    expect(html).not.toContain('id="recipient-input-error"');
  });

  it("forwards required through FormFieldControlProps when configured while keeping aria-invalid false", () => {
    const requiredHtml = renderFormField({
      id: "required-input",
      label: "Token address",
      hint: "56-character Stellar token contract address.",
      required: true,
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    expect(requiredHtml).toContain('id="required-input"');
    expect(requiredHtml).toContain('aria-invalid="false"');
    expect(requiredHtml).toMatch(/<input[^>]*\srequired(?:=""|(?=\s|\/?>))/);
    expect(requiredHtml.indexOf('id="required-input-hint"')).toBeLessThan(
      requiredHtml.indexOf("<input"),
    );

    const optionalHtml = renderFormField({
      id: "optional-input",
      label: "Memo (Optional)",
      required: false,
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    expect(optionalHtml).toContain('aria-invalid="false"');
    expect(optionalHtml).not.toContain("required");
  });

  it("sets aria-invalid and links persistent inline error text without role=alert", () => {
    const html = renderFormField({
      id: "amount-input",
      label: "Amount (XLM)",
      hint: "Maximum 7 decimal places.",
      error: "Enter an amount greater than 0 XLM.",
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="amount-input-hint amount-input-error"');
    expect(html).toContain('id="amount-input-error"');
    expect(html).toContain("Enter an amount greater than 0 XLM.");
    expect(html).toMatch(/<p id="amount-input-error"[^>]*>[\s\S]*<svg[^>]*aria-hidden="true"/);
    expect(html).not.toContain('role="alert"');
  });

  it("omits aria-describedby when neither hint nor error is provided", () => {
    const html = renderFormField({
      id: "memo-input",
      label: "Memo",
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    expect(html).toContain('aria-invalid="false"');
    expect(html).not.toContain("aria-describedby=");
  });

  it("generates stable matching IDs via useId when id prop is omitted", () => {
    const html = renderFormField({
      label: "Assistant name",
      error: "Name is required.",
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });

    const forMatch = html.match(/<label for="([^"]+)"/);
    expect(forMatch).not.toBeNull();
    const generatedId = forMatch![1];
    expect(generatedId.length).toBeGreaterThan(0);
    expect(html).toContain(`id="${generatedId}"`);
    expect(html).toContain(`aria-describedby="${generatedId}-error"`);
    expect(html).toContain(`id="${generatedId}-error"`);
  });

  it("supports screen-reader-only labels and trailing label actions", () => {
    const srHtml = renderFormField({
      id: "limit-input",
      label: "Spending limit in XLM",
      srOnlyLabel: true,
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });
    expect(srHtml).toContain('<label for="limit-input" class="sr-only">');

    const trailingHtml = renderFormField({
      id: "send-amount",
      label: "Amount",
      labelTrailing: React.createElement("button", { type: "button" }, "Max"),
      children: (props) => React.createElement("input", { ...props, type: "text" }),
    });
    expect(trailingHtml).toContain('<label for="send-amount"');
    expect(trailingHtml).toContain(">Max</button>");
  });
});

describe("FieldsetGroup", () => {
  it("renders semantic fieldset/legend with CSS reset, hint/error binding, and inner flex wrapper", () => {
    const html = renderFieldsetGroup({
      id: "agent-scopes",
      legend: "Allowed permissions",
      hint: "Select at least one permission.",
      error: "Select at least one permission before creating an agent key.",
      children: React.createElement(
        "label",
        null,
        React.createElement("input", { type: "checkbox" }),
        "Send payments",
      ),
    });

    expect(html).toContain('<fieldset id="agent-scopes"');
    expect(html).toContain('aria-describedby="agent-scopes-hint agent-scopes-error"');
    expect(html).toContain("border-0");
    expect(html).toContain("min-w-0");
    expect(html).toContain("<legend");
    expect(html).toContain("Allowed permissions");
    expect(html).toContain('<div class="mt-2 flex flex-wrap gap-2">');
    expect(html).toContain('id="agent-scopes-error"');
    expect(html).toContain("Select at least one permission before creating an agent key.");
    expect(html).toMatch(/<p id="agent-scopes-error"[^>]*>[\s\S]*<svg[^>]*aria-hidden="true"/);
    expect(html).not.toContain('role="alert"');

    const errorOnlyHtml = renderFieldsetGroup({
      id: "ext-agent-scopes",
      legend: "Allowed permissions",
      error: "Select at least one permission.",
      children: React.createElement("input", { type: "checkbox" }),
    });
    expect(errorOnlyHtml).toContain('aria-describedby="ext-agent-scopes-error"');
  });
});

describe("focusFirstInvalidField", () => {
  it("focuses the first invalid field in DOM order and returns its key", () => {
    const recipientFocus = vi.fn();
    const amountFocus = vi.fn();

    const focused = focusFirstInvalidField(
      ["recipient", "amount"] as const,
      { amount: "Enter an amount.", recipient: "Invalid address." },
      {
        recipient: { current: { focus: recipientFocus } as unknown as HTMLElement },
        amount: { current: { focus: amountFocus } as unknown as HTMLElement },
      },
    );

    expect(focused).toBe("recipient");
    expect(recipientFocus).toHaveBeenCalledTimes(1);
    expect(amountFocus).not.toHaveBeenCalled();
  });

  it("skips valid fields and focuses the first invalid control", () => {
    const recipientFocus = vi.fn();
    const amountFocus = vi.fn();

    const focused = focusFirstInvalidField(
      ["recipient", "amount"] as const,
      { amount: "Enter an amount." },
      {
        recipient: { current: { focus: recipientFocus } as unknown as HTMLElement },
        amount: { current: { focus: amountFocus } as unknown as HTMLElement },
      },
    );

    expect(focused).toBe("amount");
    expect(recipientFocus).not.toHaveBeenCalled();
    expect(amountFocus).toHaveBeenCalledTimes(1);
  });

  it("returns null when there are no errors", () => {
    const focus = vi.fn();
    const focused = focusFirstInvalidField(
      ["recipient"] as const,
      {},
      { recipient: { current: { focus } as unknown as HTMLElement } },
    );

    expect(focused).toBeNull();
    expect(focus).not.toHaveBeenCalled();
  });
});
