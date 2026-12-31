/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../App";
import appSource from "../../App.tsx?raw";

async function readCssFile(relativePath: string): Promise<string> {
  const fsModule = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (path: URL, encoding: string) => string;
  };
  return fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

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

  it('defines [aria-invalid="true"] danger borders, theme-matched :autofill rules, and coarse-pointer 1rem input font floor in index.css', async () => {
    const css = await readCssFile("../../index.css");

    expect(css).toContain('input[aria-invalid="true"]');
    expect(css).toContain('textarea[aria-invalid="true"]');
    expect(css).toContain('select[aria-invalid="true"]');
    expect(css).toContain("border-color: var(--danger)");
    expect(css).not.toContain(":user-invalid");
    expect(css).not.toMatch(/:invalid\b/);
    expect(css).toContain("input:is(:autofill, :-webkit-autofill)");
    expect(css).toContain("var(--well)");
    expect(css).toContain("-webkit-text-fill-color: var(--ink)");
    expect(css).toContain("-webkit-text-fill-color: FieldText");
    expect(css).toContain("@media (pointer: coarse)");
    expect(css).toContain("font-size: max(1rem, 1em)");
  });
});
