import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  collectStaticEsmGraph,
  verifyExtension,
  verifyPulse,
  verifyWeb,
} from "./verify-bundle-guardrails.mjs";

const tempDirs = [];

function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-bundle-guardrails-"));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root, relPath, content) {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

function createValidWebFixture(root) {
  const html =
    '<!doctype html><html><head><script src="/_next/static/chunks/main.js"></script><script src="/_next/static/chunks/vendor.js"></script></head><body></body></html>';
  writeFile(root, "apps/web/.next/server/app/index.html", html);
  writeFile(root, "apps/web/.next/server/app/connect.html", html);
  writeFile(root, "apps/web/.next/server/app/sign.html", html);
  writeFile(root, "apps/web/.next/static/chunks/main.js", 'console.log("main");\n');
  writeFile(root, "apps/web/.next/static/chunks/vendor.js", 'console.log("vendor");\n');
  writeFile(root, "apps/web/.next/static/chunks/app.css", "body { color: #000; }\n");
}

function createValidExtensionFixture(root) {
  const out = "apps/extension/.output/chrome-mv3";
  writeFile(root, `${out}/background.js`, 'console.log("bg");\n');
  writeFile(root, `${out}/assets/style.css`, "body { margin: 0; }\n");
  writeFile(root, `${out}/chunks/shared.js`, 'export const shared = "ok";\n');

  for (const page of ["popup", "sidepanel", "wallet", "confirm"]) {
    writeFile(
      root,
      `${out}/${page}.html`,
      `<!doctype html><html><body><script type="module" src="/chunks/${page}.js"></script></body></html>`,
    );
    writeFile(
      root,
      `${out}/chunks/${page}.js`,
      `import { shared } from "./shared.js";\nconsole.log("${page}", shared);\n`,
    );
  }

  for (const view of [
    "agent-pair-view",
    "agents-view",
    "approve-detail-view",
    "audit-view",
    "explore-view",
    "send-sign-view",
    "settings-view",
  ]) {
    writeFile(root, `${out}/chunks/${view}-abc123.js`, `export const view = "${view}";\n`);
  }
}

function createValidPulseFixture(root) {
  writeFile(
    root,
    "apps/pulse/dist/index.html",
    '<!doctype html><html><body><script type="module" src="/assets/index-123.js"></script></body></html>',
  );
  writeFile(
    root,
    "apps/pulse/dist/assets/index-123.js",
    'import { util } from "./shared-456.js";\nconsole.log(util);\n',
  );
  writeFile(root, "apps/pulse/dist/assets/shared-456.js", 'export const util = "pulse";\n');
  writeFile(root, "apps/pulse/dist/assets/pulse-chain-789.js", 'export const chain = "lazy";\n');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("collectStaticEsmGraph", () => {
  it("walks transitive static ESM imports and handles circular imports without looping", () => {
    const root = createTempRepo();
    const aPath = writeFile(
      root,
      "a.js",
      'import { b } from "./b.js";\nimport { b as b2 } from "./b.js";\nexport const a = b;\n',
    );
    const bPath = writeFile(root, "b.js", 'import { a } from "./a.js";\nexport const b = a;\n');

    const { files, missing } = collectStaticEsmGraph(aPath);

    assert.deepEqual([...files].sort(), [aPath, bPath].sort());
    assert.equal(missing.size, 0);
  });

  it("records missing entry and missing transitive static ESM imports", () => {
    const root = createTempRepo();
    const missingEntry = path.join(root, "nonexistent.js");
    const entryResult = collectStaticEsmGraph(missingEntry);

    assert.equal(entryResult.files.size, 0);
    assert.deepEqual([...entryResult.missing], [missingEntry]);

    const aPath = writeFile(
      root,
      "a.js",
      'import "./b.js";\nimport "./missing.js";\nimport "./missing.js";\n',
    );
    const bPath = writeFile(root, "b.js", 'import "./nested-missing.js";\n');

    const graph = collectStaticEsmGraph(aPath);

    assert.deepEqual([...graph.files].sort(), [aPath, bPath].sort());
    assert.deepEqual(
      [...graph.missing].sort(),
      [path.join(root, "missing.js"), path.join(root, "nested-missing.js")].sort(),
    );
  });
});

describe("verifyWeb", () => {
  it("passes on a valid web fixture build", () => {
    const root = createTempRepo();
    createValidWebFixture(root);

    const errors = [];
    verifyWeb(errors, root);

    assert.deepEqual(errors, []);
  });

  it("passes on a valid dynamic fallback manifest fixture", () => {
    const root = createTempRepo();
    writeFile(
      root,
      "apps/web/.next/build-manifest.json",
      JSON.stringify({
        polyfillFiles: ["static/chunks/polyfills.js"],
        rootMainFiles: ["static/chunks/root-main.js"],
      }),
    );
    for (const rel of [
      "apps/web/.next/server/app/page_client-reference-manifest.js",
      "apps/web/.next/server/app/connect/page_client-reference-manifest.js",
      "apps/web/.next/server/app/sign/page_client-reference-manifest.js",
    ]) {
      writeFile(root, rel, 'self.__RSC_MANIFEST = { s: "static/chunks/route.js" };\n');
    }
    writeFile(root, "apps/web/.next/static/chunks/polyfills.js", "/* polyfills */\n");
    writeFile(root, "apps/web/.next/static/chunks/root-main.js", "/* root */\n");
    writeFile(root, "apps/web/.next/static/chunks/route.js", "/* route */\n");
    writeFile(root, "apps/web/.next/static/chunks/styles.css", "html { color: #111; }\n");

    const errors = [];
    verifyWeb(errors, root);

    assert.deepEqual(errors, []);
  });

  it("fails when a referenced web chunk is missing", () => {
    const root = createTempRepo();
    createValidWebFixture(root);
    fs.rmSync(path.join(root, "apps/web/.next/static/chunks/vendor.js"));

    const errors = [];
    verifyWeb(errors, root);

    assert.ok(
      errors.some((err) => err.includes("missing startup chunk") && err.includes("vendor.js")),
      `Expected missing startup chunk error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("reports structured errors without throwing ENOENT when .next/static/chunks is missing", () => {
    const root = createTempRepo();
    createValidWebFixture(root);
    fs.rmSync(path.join(root, "apps/web/.next/static/chunks"), { recursive: true, force: true });

    const errors = [];
    assert.doesNotThrow(() => verifyWeb(errors, root));

    assert.ok(
      errors.some((err) => err.includes("missing startup chunk")),
      `Expected missing startup chunk error, got: ${JSON.stringify(errors)}`,
    );
    assert.ok(
      errors.some((err) => err.includes("measured 0 startup chunk(s)")),
      `Expected zero measured chunks error, got: ${JSON.stringify(errors)}`,
    );
    assert.ok(
      errors.some((err) => err.includes("Missing non-empty CSS bundle")),
      `Expected missing CSS bundle error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when all startup chunks for a web route are zero bytes", () => {
    const root = createTempRepo();
    createValidWebFixture(root);
    writeFile(root, "apps/web/.next/static/chunks/main.js", "");
    writeFile(root, "apps/web/.next/static/chunks/vendor.js", "");

    const errors = [];
    verifyWeb(errors, root);

    assert.ok(
      errors.some((err) => err.includes("0.0 kB") && err.includes("expected non-empty startup JS")),
      `Expected zero-byte startup JS error, got: ${JSON.stringify(errors)}`,
    );
  });
});

describe("verifyExtension", () => {
  it("passes on a valid extension fixture build", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);

    const errors = [];
    verifyExtension(errors, root);

    assert.deepEqual(errors, []);
  });

  it("fails when background.js is zero bytes", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);
    writeFile(root, "apps/extension/.output/chrome-mv3/background.js", "");

    const errors = [];
    verifyExtension(errors, root);

    assert.ok(
      errors.some((err) => err.includes("background.js is empty")),
      `Expected empty background.js error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when an extension HTML page has no script src tag", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);
    writeFile(
      root,
      "apps/extension/.output/chrome-mv3/popup.html",
      "<!doctype html><html><body><div>no scripts</div></body></html>",
    );

    const errors = [];
    verifyExtension(errors, root);

    assert.ok(
      errors.some((err) => err.includes("No startup JS script found in popup.html")),
      `Expected missing script tag error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when an extension entry script is missing", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);
    fs.rmSync(path.join(root, "apps/extension/.output/chrome-mv3/chunks/popup.js"));

    const errors = [];
    verifyExtension(errors, root);

    assert.ok(
      errors.some(
        (err) => err.includes("popup.html missing startup chunk") && err.includes("popup.js"),
      ),
      `Expected missing entry chunk error, got: ${JSON.stringify(errors)}`,
    );
    assert.ok(
      errors.some((err) => err.includes("popup.html measured 0 startup chunk(s)")),
      `Expected zero measured chunks error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when a transitive static ESM import is missing", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);
    fs.rmSync(path.join(root, "apps/extension/.output/chrome-mv3/chunks/shared.js"));

    const errors = [];
    verifyExtension(errors, root);

    assert.ok(
      errors.some((err) => err.includes("missing startup chunk") && err.includes("shared.js")),
      `Expected missing transitive chunk error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when an extension page measures zero startup bytes", () => {
    const root = createTempRepo();
    createValidExtensionFixture(root);
    writeFile(root, "apps/extension/.output/chrome-mv3/chunks/popup.js", "");

    const errors = [];
    verifyExtension(errors, root);

    assert.ok(
      errors.some(
        (err) =>
          err.includes("popup.html measured 1 startup chunk(s) (0.0 kB)") &&
          err.includes("expected non-empty startup JS"),
      ),
      `Expected zero-byte popup error, got: ${JSON.stringify(errors)}`,
    );
  });
});

describe("verifyPulse", () => {
  it("passes on a valid Pulse fixture build", () => {
    const root = createTempRepo();
    createValidPulseFixture(root);

    const errors = [];
    verifyPulse(errors, root);

    assert.deepEqual(errors, []);
  });

  it("fails when the Pulse entry script is missing", () => {
    const root = createTempRepo();
    createValidPulseFixture(root);
    fs.rmSync(path.join(root, "apps/pulse/dist/assets/index-123.js"));

    const errors = [];
    verifyPulse(errors, root);

    assert.ok(
      errors.some((err) => err.includes("Missing startup chunk") && err.includes("index-123.js")),
      `Expected missing entry chunk error, got: ${JSON.stringify(errors)}`,
    );
    assert.ok(
      errors.some((err) => err.includes("Measured 0 startup chunk(s)")),
      `Expected zero measured chunks error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when a transitive Pulse static ESM import is missing", () => {
    const root = createTempRepo();
    createValidPulseFixture(root);
    fs.rmSync(path.join(root, "apps/pulse/dist/assets/shared-456.js"));

    const errors = [];
    verifyPulse(errors, root);

    assert.ok(
      errors.some((err) => err.includes("Missing startup chunk") && err.includes("shared-456.js")),
      `Expected missing transitive import error, got: ${JSON.stringify(errors)}`,
    );
  });

  it("fails when Pulse startup chunks total zero bytes", () => {
    const root = createTempRepo();
    createValidPulseFixture(root);
    writeFile(root, "apps/pulse/dist/assets/index-123.js", "");

    const errors = [];
    verifyPulse(errors, root);

    assert.ok(
      errors.some(
        (err) =>
          err.includes("Measured 1 startup chunk(s) (0.0 kB)") &&
          err.includes("expected non-empty startup JS"),
      ),
      `Expected zero-byte Pulse startup error, got: ${JSON.stringify(errors)}`,
    );
  });
});
