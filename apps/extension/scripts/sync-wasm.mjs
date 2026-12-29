import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXT_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(EXT_ROOT, "../..");
const WEB_WASM_DIR = path.join(REPO_ROOT, "apps", "web", "src", "lib", "wasm");

const WEB_WASM_BIN = path.join(WEB_WASM_DIR, "turq_crypto_bg.wasm");
const WEB_WASM_DTS = path.join(WEB_WASM_DIR, "turq_crypto.d.ts");
const WEB_WASM_JS = path.join(WEB_WASM_DIR, "turq_crypto.js");

const EXT_WASM_BIN = path.join(EXT_ROOT, "public", "wasm", "turq_crypto_bg.wasm");
const EXT_WASM_DTS = path.join(EXT_ROOT, "lib", "wasm", "turq_crypto.d.ts");
const EXT_WASM_JS = path.join(EXT_ROOT, "lib", "wasm", "turq_crypto.js");

const WEB_WASM_URL_EXPR = "new URL('turq_crypto_bg.wasm', import.meta.url)";
const EXT_WASM_URL_EXPR = "new URL(/* @vite-ignore */ 'turq_crypto_bg.wasm', import.meta.url)";

function normalizeLf(text) {
  return text.replace(/\r\n/g, "\n");
}

function assertExists(filePath, hint) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required file: ${path.relative(REPO_ROOT, filePath)}. ${hint}`);
  }
}

function transformWebJsForExtension(webJs) {
  const normalized = normalizeLf(webJs);
  const occurrences = normalized.split(WEB_WASM_URL_EXPR).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Expected exactly 1 occurrence of ${WEB_WASM_URL_EXPR} in apps/web/src/lib/wasm/turq_crypto.js, found ${occurrences}`,
    );
  }
  return normalized.replace(WEB_WASM_URL_EXPR, EXT_WASM_URL_EXPR);
}

function verifyJsParity(webJs, extJs) {
  const expectedExtJs = transformWebJsForExtension(webJs);
  const actualExtJs = normalizeLf(extJs);
  if (actualExtJs !== expectedExtJs) {
    throw new Error(
      [
        "Extension WASM JS wrapper drift detected in apps/extension/lib/wasm/turq_crypto.js.",
        "It must match apps/web/src/lib/wasm/turq_crypto.js with only the /* @vite-ignore */ URL comment.",
        "Run `cd apps/extension && bun run wasm:sync` after rebuilding crates/turq-crypto WASM.",
      ].join("\n"),
    );
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkMode = args.has("--check");
  const syncCiMode = args.has("--sync-ci");

  const rebuildHint =
    "Run `wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../apps/web/src/lib/wasm` first.";
  assertExists(WEB_WASM_BIN, rebuildHint);
  assertExists(WEB_WASM_DTS, rebuildHint);
  assertExists(WEB_WASM_JS, rebuildHint);

  const webWasmBytes = fs.readFileSync(WEB_WASM_BIN);
  const webDts = normalizeLf(fs.readFileSync(WEB_WASM_DTS, "utf8"));
  const webJs = fs.readFileSync(WEB_WASM_JS, "utf8");

  if (checkMode) {
    assertExists(EXT_WASM_BIN, "Run `cd apps/extension && bun run wasm:sync`.");
    assertExists(EXT_WASM_DTS, "Run `cd apps/extension && bun run wasm:sync`.");
    assertExists(EXT_WASM_JS, "Run `cd apps/extension && bun run wasm:sync`.");

    const errors = [];
    const extWasmBytes = fs.readFileSync(EXT_WASM_BIN);
    if (!webWasmBytes.equals(extWasmBytes)) {
      errors.push(
        `apps/extension/public/wasm/turq_crypto_bg.wasm (${extWasmBytes.length} bytes) differs from apps/web/src/lib/wasm/turq_crypto_bg.wasm (${webWasmBytes.length} bytes).`,
      );
    }

    const extDts = normalizeLf(fs.readFileSync(EXT_WASM_DTS, "utf8"));
    if (extDts !== webDts) {
      errors.push(
        "apps/extension/lib/wasm/turq_crypto.d.ts differs from apps/web/src/lib/wasm/turq_crypto.d.ts.",
      );
    }

    const extJs = fs.readFileSync(EXT_WASM_JS, "utf8");
    try {
      verifyJsParity(webJs, extJs);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    if (errors.length > 0) {
      console.error("Extension WASM parity check failed:");
      for (const err of errors) {
        console.error(`  - ${err}`);
      }
      console.error("Run `cd apps/extension && bun run wasm:sync` to synchronize extension WASM files.");
      process.exit(1);
    }

    console.log(
      `✓ Extension WASM matches apps/web/src/lib/wasm (${webWasmBytes.length} bytes, /* @vite-ignore */ preserved).`,
    );
    return;
  }

  if (syncCiMode) {
    assertExists(EXT_WASM_JS, "Missing apps/extension/lib/wasm/turq_crypto.js.");
    const extJs = fs.readFileSync(EXT_WASM_JS, "utf8");
    verifyJsParity(webJs, extJs);

    fs.mkdirSync(path.dirname(EXT_WASM_BIN), { recursive: true });
    fs.mkdirSync(path.dirname(EXT_WASM_DTS), { recursive: true });
    fs.writeFileSync(EXT_WASM_BIN, webWasmBytes);
    fs.writeFileSync(EXT_WASM_DTS, webDts, "utf8");

    console.log(
      `✓ Verified turq_crypto.js (/* @vite-ignore */ preserved) and synced fresh turq_crypto_bg.wasm (${webWasmBytes.length} bytes) & turq_crypto.d.ts into apps/extension.`,
    );
    return;
  }

  const transformedJs = transformWebJsForExtension(webJs);
  fs.mkdirSync(path.dirname(EXT_WASM_BIN), { recursive: true });
  fs.mkdirSync(path.dirname(EXT_WASM_DTS), { recursive: true });
  fs.writeFileSync(EXT_WASM_BIN, webWasmBytes);
  fs.writeFileSync(EXT_WASM_DTS, webDts, "utf8");
  fs.writeFileSync(EXT_WASM_JS, transformedJs, "utf8");

  console.log(
    `✓ Synced turq_crypto_bg.wasm (${webWasmBytes.length} bytes), turq_crypto.d.ts, and turq_crypto.js (with /* @vite-ignore */) into apps/extension.`,
  );
}

main();
