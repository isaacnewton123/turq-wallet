import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = path.resolve(import.meta.dirname, "../../..");

const eslint = new ESLint({
  cwd: PACKAGE_ROOT,
  overrideConfigFile: path.join(PACKAGE_ROOT, "eslint.config.mjs"),
});

async function lintSnippet(code: string, relativePath: string) {
  const results = await eslint.lintText(code, {
    filePath: path.join(PACKAGE_ROOT, relativePath),
  });
  const first = results[0];
  return first ? first.messages : [];
}

describe("wallet-ui barrel import guardrail", () => {
  it("rejects root @turq/wallet-core imports in production components", async () => {
    const messages = await lintSnippet(
      'import { formatStroops } from "@turq/wallet-core";\nexport const value = formatStroops(1n);\n',
      "src/components/example.tsx",
    );

    const restricted = messages.filter((m) => m.ruleId === "no-restricted-imports");
    expect(restricted).toHaveLength(1);
    expect(restricted[0]?.severity).toBe(2);
  });

  it("rejects root @turq/wallet-ui imports in production components", async () => {
    const messages = await lintSnippet(
      'import { BrandLogoPicture } from "@turq/wallet-ui";\nexport const Logo = BrandLogoPicture;\n',
      "src/components/example.tsx",
    );

    const restricted = messages.filter((m) => m.ruleId === "no-restricted-imports");
    expect(restricted).toHaveLength(1);
    expect(restricted[0]?.severity).toBe(2);
  });

  it("allows granular subpath imports in production components", async () => {
    const messages = await lintSnippet(
      [
        'import { formatStroops } from "@turq/wallet-core/stroops-format";',
        'import { getThemeBootstrapScript } from "@turq/wallet-ui/theme-bootstrap";',
        "export const result = [formatStroops(1n), getThemeBootstrapScript()];",
        "",
      ].join("\n"),
      "src/components/example.tsx",
    );

    const restricted = messages.filter((m) => m.ruleId === "no-restricted-imports");
    expect(restricted).toEqual([]);
  });

  it("allows root barrel imports in src/testing/, src/test-utils/, and test files", async () => {
    const code = [
      'import { formatStroops } from "@turq/wallet-core";',
      'import { BrandLogoPicture } from "@turq/wallet-ui";',
      "export const fixture = { formatStroops, BrandLogoPicture };",
      "",
    ].join("\n");

    const allowedPaths = [
      "src/testing/example-fixture.ts",
      "src/test-utils/example-helper.ts",
      "src/components/__tests__/example.test.tsx",
      "src/components/example.test.ts",
    ];

    for (const relativePath of allowedPaths) {
      const messages = await lintSnippet(code, relativePath);
      const restricted = messages.filter((m) => m.ruleId === "no-restricted-imports");
      expect(restricted, `Expected no restricted imports error in ${relativePath}`).toEqual([]);
    }
  });
});
