#!/usr/bin/env node
/**
 * Post-build bundle guardrail verification for Turq Wallet monorepo.
 *
 * Verifies that forbidden heavy dependencies (@stellar/stellar-sdk, qrcode) do not
 * enter initial startup chunks for apps/web, apps/extension (including the MV3
 * background service worker), or apps/pulse, that extension non-default views stay
 * code-split into lazy chunks, and that startup JS budgets are respected.
 *
 * Usage:
 *   node scripts/verify-bundle-guardrails.mjs --target web|extension|pulse|all
 */

import fs from "node:fs";
import path from "node:path";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

const FORBIDDEN_SIGNATURES = [
  {
    dep: "@stellar/stellar-sdk",
    markers: [
      "TransactionEnvelope",
      "SorobanTransactionData",
      "FeeBumpTransaction",
      "isValidEd25519PublicKey",
      "@stellar/stellar-sdk",
    ],
  },
  {
    dep: "qrcode",
    markers: ["errorCorrectionLevel", "maskPattern", "toSJISFunc"],
  },
];

const BUDGETS = {
  webStartupMaxBytes: 950 * 1024,
  extensionBackgroundMaxBytes: 30 * 1024,
  extensionPageStartupMaxBytes: 450 * 1024,
  pulseStartupMaxBytes: 350 * 1024,
};

const EXPECTED_LAZY_EXTENSION_VIEWS = [
  "agent-pair-view",
  "agents-view",
  "approve-detail-view",
  "audit-view",
  "explore-view",
  "send-sign-view",
  "settings-view",
];

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} kB`;
}

function findForbiddenDeps(content) {
  const hits = [];
  for (const { dep, markers } of FORBIDDEN_SIGNATURES) {
    const matched = markers.filter((m) =>
      /^[A-Za-z0-9_$]+$/.test(m) ? new RegExp(`\\b${m}\\b`).test(content) : content.includes(m),
    );
    if (matched.length > 0) {
      hits.push({ dep, matched });
    }
  }
  return hits;
}

export function collectStaticEsmGraph(entryFile, seen = new Set(), missing = new Set()) {
  const abs = path.resolve(entryFile);
  if (seen.has(abs) || missing.has(abs)) return { files: seen, missing };
  if (!fs.existsSync(abs)) {
    missing.add(abs);
    return { files: seen, missing };
  }
  seen.add(abs);
  const content = fs.readFileSync(abs, "utf8");
  const importRe = /(?:^|[\s;{}])import\s*(?:[^"';]*from\s*)?["'](\.[^"']+\.js)["']/g;
  for (const match of content.matchAll(importRe)) {
    collectStaticEsmGraph(path.resolve(path.dirname(abs), match[1]), seen, missing);
  }
  return { files: seen, missing };
}

const WEB_STARTUP_ROUTES = [
  {
    route: "/",
    htmlRel: ".next/server/app/index.html",
    clientManifestRel: ".next/server/app/page_client-reference-manifest.js",
  },
  {
    route: "/connect",
    htmlRel: ".next/server/app/connect.html",
    clientManifestRel: ".next/server/app/connect/page_client-reference-manifest.js",
  },
  {
    route: "/sign",
    htmlRel: ".next/server/app/sign.html",
    clientManifestRel: ".next/server/app/sign/page_client-reference-manifest.js",
  },
];

function collectWebStartupScriptNames(webRoot, routeSpec, errors, repoRoot = REPO_ROOT) {
  const htmlPath = path.join(webRoot, routeSpec.htmlRel);
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, "utf8");
    const scriptNames = [
      ...new Set([...html.matchAll(/\/_next\/static\/chunks\/([^"'\s]+\.js)/g)].map((m) => m[1])),
    ];
    if (scriptNames.length === 0) {
      errors.push(`[web] ${routeSpec.route} No startup JS chunks found in ${routeSpec.htmlRel}`);
    }
    return scriptNames;
  }

  const buildManifestPath = path.join(webRoot, ".next/build-manifest.json");
  const clientManifestPath = path.join(webRoot, routeSpec.clientManifestRel);
  if (!fs.existsSync(buildManifestPath) || !fs.existsSync(clientManifestPath)) {
    errors.push(
      `[web] ${routeSpec.route} Missing production build artifacts: ${path.relative(repoRoot, htmlPath)} (and dynamic fallback manifest ${routeSpec.clientManifestRel})`,
    );
    return [];
  }

  const names = new Set();
  const addChunkPath = (chunkPath) => {
    if (typeof chunkPath !== "string" || !chunkPath.endsWith(".js")) return;
    const match = chunkPath.match(/(?:^|\/)static\/chunks\/([^"'\s]+\.js)$/);
    if (match) names.add(match[1]);
  };

  const buildManifest = JSON.parse(fs.readFileSync(buildManifestPath, "utf8"));
  for (const file of buildManifest.polyfillFiles ?? []) addChunkPath(file);
  for (const file of buildManifest.rootMainFiles ?? []) addChunkPath(file);

  // Extract static/chunks/*.js entries from the route's client reference manifest.
  const clientManifestSrc = fs.readFileSync(clientManifestPath, "utf8");
  for (const match of clientManifestSrc.matchAll(/static\/chunks\/([A-Za-z0-9_.-]+\.js)/g)) {
    names.add(match[1]);
  }
  for (const match of clientManifestSrc.matchAll(
    /\/_next\/static\/chunks\/([A-Za-z0-9_.-]+\.js)/g,
  )) {
    names.add(match[1]);
  }
  // Turbopack uses variable prefixes like p0+"<chunk>.js" or p2+"<chunk>.js"
  for (const match of clientManifestSrc.matchAll(/\b(?:p0|p2)\+"([A-Za-z0-9_.-]+\.js)"/g)) {
    names.add(match[1]);
  }

  const scriptNames = [...names];
  if (scriptNames.length === 0) {
    errors.push(
      `[web] ${routeSpec.route} No startup JS chunks found in .next/build-manifest.json or ${routeSpec.clientManifestRel}`,
    );
  }
  return scriptNames;
}

export function verifyWeb(errors, repoRoot = REPO_ROOT) {
  const webRoot = path.join(repoRoot, "apps/web");
  const chunksDir = path.join(webRoot, ".next/static/chunks");

  let verifiedAnyRoute = false;
  for (const routeSpec of WEB_STARTUP_ROUTES) {
    const scriptNames = collectWebStartupScriptNames(webRoot, routeSpec, errors, repoRoot);
    if (scriptNames.length === 0) {
      continue;
    }
    verifiedAnyRoute = true;

    let totalBytes = 0;
    let measuredChunks = 0;
    for (const name of scriptNames) {
      const filePath = path.join(chunksDir, name);
      if (!fs.existsSync(filePath)) {
        errors.push(
          `[web] ${routeSpec.route} missing startup chunk: ${path.relative(repoRoot, filePath)}`,
        );
        continue;
      }
      measuredChunks += 1;
      const size = fs.statSync(filePath).size;
      totalBytes += size;
      const content = fs.readFileSync(filePath, "utf8");
      for (const hit of findForbiddenDeps(content)) {
        errors.push(
          `[web] ${routeSpec.route} startup chunk ${name} contains forbidden dependency ${hit.dep} (matched: ${hit.matched.join(", ")})`,
        );
      }
    }

    if (measuredChunks === 0 || totalBytes === 0) {
      errors.push(
        `[web] ${routeSpec.route} measured ${measuredChunks} startup chunk(s) (${formatKb(totalBytes)}) — expected non-empty startup JS`,
      );
    }

    if (totalBytes > BUDGETS.webStartupMaxBytes) {
      errors.push(
        `[web] ${routeSpec.route} startup JS size ${formatKb(totalBytes)} exceeds budget ${formatKb(BUDGETS.webStartupMaxBytes)}`,
      );
    }

    console.log(
      `[web] ${routeSpec.route}: ${measuredChunks}/${scriptNames.length} startup chunks, total ${formatKb(totalBytes)} (budget ${formatKb(BUDGETS.webStartupMaxBytes)})`,
    );
  }

  if (!verifiedAnyRoute) {
    return;
  }

  const cssFiles = fs.existsSync(chunksDir)
    ? fs
        .readdirSync(chunksDir)
        .filter((name) => name.endsWith(".css"))
        .map((name) => fs.statSync(path.join(chunksDir, name)).size)
    : [];
  if (cssFiles.length === 0 || cssFiles.every((size) => size === 0)) {
    errors.push(
      "[web] Missing non-empty CSS bundle in .next/static/chunks (check sideEffects CSS rules)",
    );
  }
}

export function verifyExtension(errors, repoRoot = REPO_ROOT) {
  const outDir = path.join(repoRoot, "apps/extension/.output/chrome-mv3");
  const bgPath = path.join(outDir, "background.js");
  const chunksDir = path.join(outDir, "chunks");

  if (!fs.existsSync(bgPath)) {
    errors.push(
      `[extension] Missing production build artifact: ${path.relative(repoRoot, bgPath)}`,
    );
    return;
  }

  const bgSize = fs.statSync(bgPath).size;
  if (bgSize === 0) {
    errors.push("[extension] background.js is empty (0 bytes)");
  }
  const bgContent = fs.readFileSync(bgPath, "utf8");
  for (const hit of findForbiddenDeps(bgContent)) {
    errors.push(
      `[extension] background.js contains forbidden dependency ${hit.dep} (matched: ${hit.matched.join(", ")})`,
    );
  }
  if (bgSize > BUDGETS.extensionBackgroundMaxBytes) {
    errors.push(
      `[extension] background.js size ${formatKb(bgSize)} exceeds budget ${formatKb(BUDGETS.extensionBackgroundMaxBytes)}`,
    );
  }

  const allStartupFiles = new Set();
  for (const page of ["popup.html", "sidepanel.html", "wallet.html", "confirm.html"]) {
    const htmlPath = path.join(outDir, page);
    if (!fs.existsSync(htmlPath)) {
      errors.push(`[extension] Missing ${page} in chrome-mv3 build`);
      continue;
    }
    const html = fs.readFileSync(htmlPath, "utf8");
    const entrySrcs = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
    if (entrySrcs.length === 0) {
      errors.push(`[extension] No startup JS script found in ${page}`);
      continue;
    }
    const pageFiles = new Set();
    const missingFiles = new Set();
    for (const src of entrySrcs) {
      collectStaticEsmGraph(path.join(outDir, src.replace(/^\//, "")), pageFiles, missingFiles);
    }
    for (const missingPath of missingFiles) {
      errors.push(
        `[extension] ${page} missing startup chunk: ${path.relative(repoRoot, missingPath)}`,
      );
    }

    let totalBytes = 0;
    for (const filePath of pageFiles) {
      allStartupFiles.add(path.basename(filePath));
      const size = fs.statSync(filePath).size;
      totalBytes += size;
      const content = fs.readFileSync(filePath, "utf8");
      for (const hit of findForbiddenDeps(content)) {
        errors.push(
          `[extension] ${page} startup chunk ${path.basename(filePath)} contains forbidden dependency ${hit.dep} (matched: ${hit.matched.join(", ")})`,
        );
      }
    }

    if (pageFiles.size === 0 || totalBytes === 0) {
      errors.push(
        `[extension] ${page} measured ${pageFiles.size} startup chunk(s) (${formatKb(totalBytes)}) — expected non-empty startup JS`,
      );
    }

    if (totalBytes > BUDGETS.extensionPageStartupMaxBytes) {
      errors.push(
        `[extension] ${page} startup JS size ${formatKb(totalBytes)} exceeds budget ${formatKb(BUDGETS.extensionPageStartupMaxBytes)}`,
      );
    }
    console.log(
      `[extension] ${page}: ${pageFiles.size} startup chunks, total ${formatKb(totalBytes)} (budget ${formatKb(BUDGETS.extensionPageStartupMaxBytes)})`,
    );
  }

  const chunkFiles = fs.existsSync(chunksDir) ? fs.readdirSync(chunksDir) : [];
  for (const viewPrefix of EXPECTED_LAZY_EXTENSION_VIEWS) {
    const matchingChunk = chunkFiles.find(
      (name) => name.startsWith(`${viewPrefix}-`) && name.endsWith(".js"),
    );
    if (!matchingChunk) {
      errors.push(
        `[extension] Expected lazy route chunk "${viewPrefix}-*.js" not found in chunks/`,
      );
    } else if (allStartupFiles.has(matchingChunk)) {
      errors.push(
        `[extension] Lazy route chunk "${matchingChunk}" was statically imported on startup`,
      );
    }
  }

  const assetsDir = path.join(outDir, "assets");
  const cssFiles = fs.existsSync(assetsDir)
    ? fs
        .readdirSync(assetsDir)
        .filter((name) => name.endsWith(".css"))
        .map((name) => fs.statSync(path.join(assetsDir, name)).size)
    : [];
  if (cssFiles.length === 0 || cssFiles.every((size) => size === 0)) {
    errors.push(
      "[extension] Missing non-empty CSS bundle in chrome-mv3/assets (check sideEffects CSS rules)",
    );
  }

  console.log(
    `[extension] OK: background.js ${formatKb(bgSize)} (budget ${formatKb(BUDGETS.extensionBackgroundMaxBytes)}), ${EXPECTED_LAZY_EXTENSION_VIEWS.length} lazy route chunks verified`,
  );
}

export function verifyPulse(errors, repoRoot = REPO_ROOT) {
  const distDir = path.join(repoRoot, "apps/pulse/dist");
  const htmlPath = path.join(distDir, "index.html");

  if (!fs.existsSync(htmlPath)) {
    errors.push(`[pulse] Missing production build artifact: ${path.relative(repoRoot, htmlPath)}`);
    return;
  }

  const html = fs.readFileSync(htmlPath, "utf8");
  const entrySrcs = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
  if (entrySrcs.length === 0) {
    errors.push("[pulse] No startup JS script found in apps/pulse/dist/index.html");
    return;
  }

  const startupFiles = new Set();
  const missingFiles = new Set();
  for (const src of entrySrcs) {
    collectStaticEsmGraph(path.join(distDir, src.replace(/^\//, "")), startupFiles, missingFiles);
  }
  for (const missingPath of missingFiles) {
    errors.push(`[pulse] Missing startup chunk: ${path.relative(repoRoot, missingPath)}`);
  }

  let totalBytes = 0;
  for (const filePath of startupFiles) {
    const size = fs.statSync(filePath).size;
    totalBytes += size;
    const content = fs.readFileSync(filePath, "utf8");
    for (const hit of findForbiddenDeps(content)) {
      errors.push(
        `[pulse] Startup chunk ${path.basename(filePath)} contains forbidden dependency ${hit.dep} (matched: ${hit.matched.join(", ")})`,
      );
    }
  }

  if (startupFiles.size === 0 || totalBytes === 0) {
    errors.push(
      `[pulse] Measured ${startupFiles.size} startup chunk(s) (${formatKb(totalBytes)}) — expected non-empty startup JS`,
    );
  }

  if (totalBytes > BUDGETS.pulseStartupMaxBytes) {
    errors.push(
      `[pulse] Startup JS size ${formatKb(totalBytes)} exceeds budget ${formatKb(BUDGETS.pulseStartupMaxBytes)}`,
    );
  }

  const assetsDir = path.join(distDir, "assets");
  const assetFiles = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const lazyChainChunk = assetFiles.find(
    (name) => name.startsWith("pulse-chain-") && name.endsWith(".js"),
  );
  if (!lazyChainChunk) {
    errors.push(
      '[pulse] Expected lazy chunk "pulse-chain-*.js" not found in apps/pulse/dist/assets',
    );
  }

  console.log(
    `[pulse] OK: ${startupFiles.size} startup chunk(s), total ${formatKb(totalBytes)} (budget ${formatKb(BUDGETS.pulseStartupMaxBytes)}), lazy chunk ${lazyChainChunk ?? "missing"}`,
  );
}

function parseTarget(argv) {
  const idx = argv.indexOf("--target");
  if (idx !== -1 && argv[idx + 1]) {
    return argv[idx + 1];
  }
  const eq = argv.find((arg) => arg.startsWith("--target="));
  if (eq) {
    return eq.slice("--target=".length);
  }
  return "all";
}

function main(argv = process.argv.slice(2)) {
  const target = parseTarget(argv);
  const validTargets = new Set(["web", "extension", "pulse", "all"]);
  if (!validTargets.has(target)) {
    console.error(`Invalid --target "${target}". Expected one of: web, extension, pulse, all`);
    return 1;
  }

  const errors = [];
  if (target === "web" || target === "all") verifyWeb(errors);
  if (target === "extension" || target === "all") verifyExtension(errors);
  if (target === "pulse" || target === "all") verifyPulse(errors);

  if (errors.length > 0) {
    console.error("\nBundle guardrail check FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    return 1;
  }

  console.log(`\nBundle guardrail check PASSED for target: ${target}`);
  return 0;
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename;

if (isDirectExecution) {
  process.exitCode = main();
}
