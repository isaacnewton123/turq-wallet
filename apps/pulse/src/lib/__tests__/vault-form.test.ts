/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../App";
import appSource from "../../App.tsx?raw";

describe("TurqPulse vault form hardening", () => {
  it("renders mobile input hints and semantic attributes on the vault amount input", () => {
    const html = renderToStaticMarkup(React.createElement(App));

    expect(html).toContain('id="pulse-vault-amount"');
    expect(html).toContain('name="amount"');
    expect(html).toContain('inputMode="decimal"');
    expect(html).toContain('autoCapitalize="none"');
    expect(html).toContain('spellCheck="false"');
    expect(html).toContain('autoCorrect="off"');
    expect(html).toContain('enterKeyHint="done"');
    expect(html).toContain("required");
    expect(html).toContain("<form noValidate");
  });

  it("keeps the vault submit button enabled when amountInput is empty so inline validation runs", () => {
    const testIdIdx = appSource.indexOf('data-testid="pulse-submit-btn"');
    expect(testIdIdx).toBeGreaterThan(-1);
    const buttonStart = appSource.lastIndexOf("<button", testIdIdx);
    const buttonEnd = appSource.indexOf(">", testIdIdx);
    const buttonTag = appSource.slice(buttonStart, buttonEnd + 1);

    expect(buttonTag).toContain("disabled={Boolean(txStep)}");
    expect(buttonTag).not.toContain("!amountInput.trim()");
  });

  it('inherits [aria-invalid="true"] error borders, theme-matched :autofill rules, and coarse-pointer 1rem input font floor from shared base.css', () => {
    const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const baseCss = readFileSync(
      new URL("../../../../../packages/wallet-ui/src/styles/base.css", import.meta.url),
      "utf8",
    );

    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain('input[aria-invalid="true"]');
    expect(indexCss).not.toContain(":autofill");
    expect(indexCss).not.toContain("@media (pointer: coarse)");

    expect(baseCss).toContain('input[aria-invalid="true"]');
    expect(baseCss).toContain('textarea[aria-invalid="true"]');
    expect(baseCss).toContain('select[aria-invalid="true"]');
    expect(baseCss).toContain("border-color: var(--error)");
    expect(baseCss).not.toContain(":user-invalid");
    expect(baseCss).not.toMatch(/:invalid\b/);
    expect(baseCss).toContain("input:is(:autofill, :-webkit-autofill)");
    expect(baseCss).toContain("var(--surface-well)");
    expect(baseCss).toContain("-webkit-text-fill-color: var(--on-surface)");
    expect(baseCss).toContain("-webkit-text-fill-color: FieldText");
    expect(baseCss).toContain("@media (pointer: coarse)");
    expect(baseCss).toContain("font-size: max(1rem, 1em)");
  });
});
