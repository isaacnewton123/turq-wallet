import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { startTurqServer } from "../../../scripts/turq-server-harness.mjs";
import {
  NATIVE_XLM_SAC_TESTNET,
  startMockStellarTestnet,
} from "../../web/scripts/mock-stellar-testnet.mjs";

const EXT_ROOT = path.resolve(import.meta.dirname, "..");
const OUTPUT_DIR = path.join(EXT_ROOT, ".output");
const CHROME_EXT_DIR = path.join(OUTPUT_DIR, "chrome-mv3");
const VAULT_PASSWORD = process.env.TURQ_TEST_VAULT_PASSWORD ?? "QuantumVault#2026";

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

const EXPECTED_VERSION = readJson(path.join(EXT_ROOT, "package.json")).version;
assert.ok(
  typeof EXPECTED_VERSION === "string" && EXPECTED_VERSION.length > 0,
  "apps/extension/package.json must define a non-empty version",
);

function parseCspDirectives(csp) {
  const directives = new Map();
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...values] = trimmed.split(/\s+/);
    if (name) {
      directives.set(name.toLowerCase(), values);
    }
  }
  return directives;
}

function assertHardenedExtensionCsp(csp, target, { requireTrustedTypes }) {
  assert.equal(typeof csp, "string", `${target} CSP must be a string`);
  const directives = parseCspDirectives(csp);
  assert.ok(
    directives.get("script-src")?.includes("'self'") &&
      directives.get("script-src")?.includes("'wasm-unsafe-eval'"),
    `${target} CSP script-src must allow 'self' and 'wasm-unsafe-eval' (got: ${csp})`,
  );
  assert.deepEqual(
    directives.get("object-src"),
    ["'none'"],
    `${target} CSP must enforce object-src 'none' (got: ${csp})`,
  );
  assert.deepEqual(
    directives.get("base-uri"),
    ["'none'"],
    `${target} CSP must enforce base-uri 'none' (got: ${csp})`,
  );
  assert.deepEqual(
    directives.get("frame-ancestors"),
    ["'none'"],
    `${target} CSP must enforce frame-ancestors 'none' (got: ${csp})`,
  );
  assert.deepEqual(
    directives.get("form-action"),
    ["'self'"],
    `${target} CSP must enforce form-action 'self' (got: ${csp})`,
  );
  assert.deepEqual(
    directives.get("worker-src"),
    ["'self'"],
    `${target} CSP must enforce worker-src 'self' (got: ${csp})`,
  );
  if (requireTrustedTypes) {
    assert.deepEqual(
      directives.get("require-trusted-types-for"),
      ["'script'"],
      `${target} CSP must enforce require-trusted-types-for 'script' (got: ${csp})`,
    );
    assert.deepEqual(
      directives.get("trusted-types"),
      ["turq-worker"],
      `${target} CSP must enforce trusted-types turq-worker (got: ${csp})`,
    );
  } else {
    assert.equal(
      directives.has("require-trusted-types-for"),
      false,
      `${target} MV2 CSP must omit require-trusted-types-for for Firefox 128–147 compatibility (got: ${csp})`,
    );
    assert.equal(
      directives.has("trusted-types"),
      false,
      `${target} MV2 CSP must omit trusted-types for Firefox 128–147 compatibility (got: ${csp})`,
    );
  }
}

function verifyAllManifests() {
  console.log("[1/6] Verifying generated manifests across all 5 browser targets...");

  for (const target of ["chrome-mv3", "brave-mv3", "edge-mv3"]) {
    const manifestPath = path.join(OUTPUT_DIR, target, "manifest.json");
    assert.ok(fs.existsSync(manifestPath), `Missing manifest: ${manifestPath}`);
    const m = readJson(manifestPath);
    assert.equal(m.manifest_version, 3, `${target} should be MV3`);
    assert.equal(m.version, EXPECTED_VERSION, `${target} should be version ${EXPECTED_VERSION}`);
    assertHardenedExtensionCsp(m.content_security_policy?.extension_pages, target, {
      requireTrustedTypes: true,
    });
    assert.ok(
      Array.isArray(m.permissions) && m.permissions.includes("sidePanel"),
      `${target} must request sidePanel permission`,
    );
    assert.equal(m.side_panel?.default_path, "sidepanel.html", `${target} side_panel path`);
    const war = JSON.stringify(m.web_accessible_resources ?? []);
    assert.ok(war.includes("inpage.js"), `${target} must expose inpage.js`);
    console.log(`  ✓ ${target}/manifest.json OK`);
  }

  const operaPath = path.join(OUTPUT_DIR, "opera-mv3", "manifest.json");
  assert.ok(fs.existsSync(operaPath), `Missing manifest: ${operaPath}`);
  const opera = readJson(operaPath);
  assert.equal(opera.manifest_version, 3, "opera-mv3 should be MV3");
  assert.equal(opera.version, EXPECTED_VERSION, `opera-mv3 should be version ${EXPECTED_VERSION}`);
  assertHardenedExtensionCsp(opera.content_security_policy?.extension_pages, "opera-mv3", {
    requireTrustedTypes: true,
  });
  assert.ok(
    Array.isArray(opera.permissions) && !opera.permissions.includes("sidePanel"),
    "opera-mv3 must not request sidePanel permission",
  );
  assert.equal(
    opera.sidebar_action?.default_panel,
    "wallet.html",
    "opera-mv3 sidebar_action.default_panel should be wallet.html",
  );
  console.log("  ✓ opera-mv3/manifest.json OK");

  const ffPath = path.join(OUTPUT_DIR, "firefox-mv2", "manifest.json");
  assert.ok(fs.existsSync(ffPath), `Missing manifest: ${ffPath}`);
  const ff = readJson(ffPath);
  assert.equal(ff.manifest_version, 2, "firefox-mv2 should be MV2");
  assert.equal(ff.version, EXPECTED_VERSION, `firefox-mv2 should be version ${EXPECTED_VERSION}`);
  assertHardenedExtensionCsp(ff.content_security_policy, "firefox-mv2", {
    requireTrustedTypes: false,
  });
  assert.equal(
    ff.browser_specific_settings?.gecko?.id,
    "extension@turqwallet.xyz",
    "firefox-mv2 gecko.id mismatch",
  );
  assert.equal(
    ff.browser_specific_settings?.gecko?.strict_min_version,
    "128.0",
    "firefox-mv2 gecko.strict_min_version mismatch",
  );
  assert.deepEqual(
    ff.browser_specific_settings?.gecko?.data_collection_permissions?.required,
    ["none"],
    "firefox-mv2 data_collection_permissions.required should be ['none']",
  );
  assert.equal(
    ff.sidebar_action?.default_panel,
    "sidepanel.html",
    "firefox-mv2 sidebar_action.default_panel should be sidepanel.html",
  );
  console.log("  ✓ firefox-mv2/manifest.json OK");
}

function findFullChromiumExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const roots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : null,
    path.join(os.homedir(), ".cache", "ms-playwright"),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
  ].filter(Boolean);

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs
      .readdirSync(root)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates = [
        path.join(root, dir, "chrome-win64", "chrome.exe"),
        path.join(root, dir, "chrome-win", "chrome.exe"),
        path.join(root, dir, "chrome-linux64", "chrome"),
        path.join(root, dir, "chrome-linux", "chrome"),
        path.join(root, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  throw new Error(
    "Could not locate full Chromium binary (set CHROME_PATH) for MV3 extension testing",
  );
}

async function startTestDappServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html><head><title>Turq Test dApp</title></head><body><h1>Turq Test dApp</h1></body></html>",
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  return {
    origin,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function main() {
  verifyAllManifests();

  const executablePath = findFullChromiumExecutable();
  console.log(`[2/6] Using Chromium: ${executablePath}`);

  const mockStellar = await startMockStellarTestnet({ port: 0, host: "127.0.0.1" });
  const dappServer = await startTestDappServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-ext-profile-"));

  let turqServer;
  let context;

  try {
    turqServer = await startTurqServer({
      tmpDirPrefix: "turq-ext-e2e-",
      dbFilename: "turq-ext-e2e.db",
      walletWebUrl: dappServer.origin,
      mockStellar,
    });
    const { apiUrl } = turqServer;
    console.log(`  ✓ Local turq-server healthy at ${apiUrl}`);
    console.log(`  ✓ Mock Stellar RPC ready at ${mockStellar.rpcUrl}`);
    console.log(`  ✓ Test dApp server ready at ${dappServer.origin}`);

    context = await chromium.launchPersistentContext(userDataDir, {
      executablePath,
      headless: false,
      args: [
        "--headless=new",
        ...(process.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
        `--disable-extensions-except=${CHROME_EXT_DIR}`,
        `--load-extension=${CHROME_EXT_DIR}`,
      ],
    });

    const extensionCspViolations = [];
    await context.exposeBinding("__recordTurqExtensionCspViolation", (_source, violation) => {
      extensionCspViolations.push(violation);
    });
    await context.addInitScript(() => {
      if (window.location.protocol !== "chrome-extension:") return;
      document.addEventListener("securitypolicyviolation", (event) => {
        const record = window.__recordTurqExtensionCspViolation;
        if (typeof record === "function") {
          void record({
            page: window.location.pathname,
            effectiveDirective: event.effectiveDirective,
            violatedDirective: event.violatedDirective,
            blockedURI: event.blockedURI,
            sourceFile: event.sourceFile,
            sample: event.sample,
          });
        }
      });
    });

    const sw =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker", { timeout: 20_000 }));
    const extensionId = new URL(sw.url()).host;
    assert.ok(extensionId, "Could not determine extensionId from service worker URL");
    console.log(`  ✓ MV3 service worker loaded (${extensionId})`);

    await sw.evaluate(
      async ({ endpoints }) => {
        await chrome.storage.local.set({ turq_endpoints_v1: endpoints });
      },
      {
        endpoints: {
          apiUrl,
          rpcUrl: mockStellar.rpcUrl,
          webAppUrl: dappServer.origin,
        },
      },
    );

    console.log("[3/6] Testing onboarding inside 380x600 popup...");
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.getByTestId("onboard-create-btn").waitFor({ state: "visible", timeout: 20_000 });

    const overflow = await popup.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth,
      `Popup overflow detected: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
    );

    await popup.getByTestId("onboard-create-btn").click();
    await popup.locator("#onboard-password").fill(VAULT_PASSWORD);
    await popup.locator("#onboard-password-confirm").fill(VAULT_PASSWORD);
    await popup.getByRole("button", { name: "Continue" }).click();

    await popup.getByTestId("mnemonic-grid").waitFor({ state: "visible", timeout: 20_000 });
    const wordCount = await popup.getByTestId("mnemonic-grid").locator("> li").count();
    assert.equal(wordCount, 24, `Expected 24 mnemonic words, got ${wordCount}`);

    await popup.locator("#confirm-mnemonic-backup").check();
    await popup.getByTestId("onboard-final-create-btn").click();

    const readyAddrEl = popup.getByTestId("ready-c-address");
    await readyAddrEl.waitFor({ state: "visible", timeout: 30_000 });
    const createdCAddress = (await readyAddrEl.innerText()).trim();
    assert.equal(createdCAddress.length, 56, `Invalid C... address: ${createdCAddress}`);
    assert.ok(createdCAddress.startsWith("C"), `Expected C... address, got ${createdCAddress}`);

    const skipBtn = popup.getByRole("button", { name: "Skip welcome tour" });
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click();
    } else {
      await popup.getByTestId("open-wallet-btn").click();
    }
    await popup.getByTestId("portfolio-xlm-balance").waitFor({ state: "visible", timeout: 20_000 });
    console.log(`  ✓ Created deterministic Smart Account ${createdCAddress}`);

    console.log("[4/6] Verifying unlocked session persistence across popup close/reopen...");
    await popup.close();
    const popup2 = await context.newPage();
    await popup2.setViewportSize({ width: 380, height: 600 });
    await popup2.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup2
      .getByTestId("portfolio-xlm-balance")
      .waitFor({ state: "visible", timeout: 20_000 });
    console.log("  ✓ Popup reopened straight into unlocked wallet");

    console.log("[5/6] Testing faucet drip, ML-DSA-65 transfer, sidepanel, and full tab...");
    await popup2.getByTestId("faucet-btn").click();
    await popup2.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="portfolio-xlm-balance"]');
        return el && /100/.test(el.textContent ?? "");
      },
      undefined,
      { timeout: 25_000 },
    );
    console.log("  ✓ Faucet credited 100 XLM");

    await popup2.locator('a[href="#/send"]').first().click();
    await popup2.getByTestId(`select-token-${NATIVE_XLM_SAC_TESTNET}`).click();
    await popup2.locator("#transfer-recipient").fill(mockStellar.exposedClassicG);
    await popup2.locator("#transfer-amount").fill("12.5");
    await popup2.locator('button[type="submit"]').click();

    const confirmBtn = popup2.getByTestId("approval-confirm-btn");
    await confirmBtn.waitFor({ state: "visible", timeout: 20_000 });
    await popup2.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="approval-confirm-btn"]');
        return btn instanceof HTMLButtonElement && !btn.disabled;
      },
      undefined,
      { timeout: 20_000 },
    );
    await confirmBtn.click();
    await confirmBtn.waitFor({ state: "detached", timeout: 30_000 });

    await popup2.locator('a[href="#/"]').first().click();
    await popup2.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="portfolio-xlm-balance"]');
        return el && /87\.5/.test(el.textContent ?? "");
      },
      undefined,
      { timeout: 25_000 },
    );
    console.log("  ✓ ML-DSA-65 transfer settled; balance is 87.5 XLM");

    await popup2.getByRole("tab", { name: /^Activity/ }).click();
    await popup2.waitForFunction(
      () => {
        const rows = Array.from(document.querySelectorAll('[data-testid="activity-row"]')).map(
          (el) => el.textContent ?? "",
        );
        return (
          rows.some((t) => /12\.5\s*XLM/i.test(t) && /Sent/i.test(t)) &&
          rows.some((t) => /Added 100 free test XLM/i.test(t))
        );
      },
      undefined,
      { timeout: 20_000 },
    );
    console.log("  ✓ Activity tab synced faucet drip and 12.5 XLM transfer from server/on-chain");

    for (const surfacePath of ["sidepanel.html", "wallet.html"]) {
      const p = await context.newPage();
      await p.goto(`chrome-extension://${extensionId}/${surfacePath}`);
      await p.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="portfolio-xlm-balance"]');
          return el && /87\.5/.test(el.textContent ?? "");
        },
        undefined,
        { timeout: 20_000 },
      );
      if (surfacePath === "wallet.html") {
        // 1. ReceiveModal: initial focus, inert background, Tab/Shift+Tab trap, Escape focus restoration
        await p.getByRole("button", { name: "Receive", exact: true }).click();
        await p.getByRole("heading", { name: "Receive tokens" }).waitFor({ state: "visible" });
        const receiveState = await p.evaluate(() => {
          const dialog = document.querySelector("dialog:modal");
          const root = document.getElementById("root");
          return {
            tagName: dialog?.tagName ?? null,
            isModal: Boolean(dialog?.matches(":modal")),
            closedBy: dialog?.getAttribute("closedby") ?? null,
            role: dialog?.getAttribute("role") ?? null,
            ariaModal: dialog?.getAttribute("aria-modal") ?? null,
            ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
            activeLabel: document.activeElement?.getAttribute("aria-label") ?? "",
            rootInert: Boolean(root?.inert) || root?.getAttribute("aria-hidden") === "true",
          };
        });
        assert.deepEqual(receiveState, {
          tagName: "DIALOG",
          isModal: true,
          closedBy: "any",
          role: null,
          ariaModal: null,
          ariaLabelledBy: "receive-modal-title",
          activeLabel: "Close receive modal",
          rootInert: false,
        });
        await p.keyboard.press("Tab");
        assert.equal(
          await p.evaluate(() => document.activeElement?.textContent?.trim()),
          "Copy address",
        );
        await p.keyboard.press("Shift+Tab");
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("aria-label")),
          "Close receive modal",
        );
        await p.keyboard.press("Escape");
        await p.getByRole("heading", { name: "Receive tokens" }).waitFor({ state: "detached" });
        assert.equal(
          await p
            .evaluate(() => ({
              openModals: document.querySelectorAll("dialog:modal").length,
              activeText: document.activeElement?.textContent?.trim(),
            }))
            .then((r) => `${r.openModals}:${r.activeText}`),
          "0:Receive",
        );

        // 2. TokenDetailSheet: native modal dialog, keyboard navigation, Escape focus restoration
        const tokenCardId = `balance-card-${NATIVE_XLM_SAC_TESTNET}`;
        await p.getByTestId(tokenCardId).click();
        await p.getByTestId("token-detail-sheet").waitFor({ state: "visible" });
        assert.equal(
          await p.evaluate(() =>
            Boolean(
              document.querySelector('[data-testid="token-detail-sheet"]')?.matches(":modal"),
            ),
          ),
          true,
        );
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("aria-label")),
          "Close token details",
        );
        await p.keyboard.press("Tab");
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "token-detail-send-btn",
        );
        await p.keyboard.press("Escape");
        await p.getByTestId("token-detail-sheet").waitFor({ state: "detached" });
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          tokenCardId,
        );

        // 3. WalletTour: native modal dialog, refocuses on Next/Back, Escape restores focus
        await p.getByTestId("account-menu-trigger").click();
        await p
          .getByTestId("account-menu-dropdown")
          .getByRole("button", { name: /guided tour|wallet tour/i })
          .click();
        await p.getByTestId("wallet-tour-card").waitFor({ state: "visible" });
        const tourState = await p.evaluate(() => {
          const dialog = document.querySelector('[data-testid="wallet-tour-card"]');
          return {
            tagName: dialog?.tagName ?? null,
            popover: dialog?.getAttribute("popover") ?? null,
            isModal: Boolean(dialog?.matches(":modal")),
            closedBy: dialog?.getAttribute("closedby") ?? null,
            ariaModal: dialog?.getAttribute("aria-modal") ?? null,
            ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? null,
            activeInside: Boolean(dialog?.contains(document.activeElement)),
            activeLabel: document.activeElement?.getAttribute("aria-label") ?? "",
            rootInert: Boolean(document.getElementById("root")?.inert),
          };
        });
        assert.deepEqual(tourState, {
          tagName: "DIALOG",
          popover: null,
          isModal: true,
          closedBy: "any",
          ariaModal: null,
          ariaLabelledBy: "wallet-tour-title",
          activeInside: true,
          activeLabel: "Close wallet tour",
          rootInert: false,
        });
        await p.getByTestId("wallet-tour-card").getByRole("button", { name: "Next" }).click();
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "wallet-tour-card",
        );
        await p.getByTestId("wallet-tour-card").getByRole("button", { name: "Back" }).click();
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "wallet-tour-card",
        );
        await p.keyboard.press("Escape");
        await p.getByTestId("wallet-tour-card").waitFor({ state: "detached" });
        assert.equal(
          await p.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "account-menu-trigger",
        );
        console.log(
          "  ✓ Extension ReceiveModal, TokenDetailSheet, and WalletTour keyboard accessibility verified",
        );
      }

      await p.close();
      console.log(`  ✓ ${surfacePath} rendered unlocked with 87.5 XLM`);
    }

    console.log(
      "[6/6] Testing SEP-60 discovery, window.turq provider, and confirm.html approval popup...",
    );
    const dappPage = await context.newPage();
    await dappPage.goto(dappServer.origin);
    await dappPage.waitForFunction(
      () => Boolean(window.turq && window.turq.isTurq === true),
      undefined,
      { timeout: 15_000 },
    );

    const sep60Info = await dappPage.evaluate(async () => {
      const announcements = [];
      const onAnnounce = (ev) => {
        announcements.push(ev.detail);
      };
      window.addEventListener("sep0060:announceProvider", onAnnounce);
      window.dispatchEvent(new Event("sep0060:requestProvider"));
      window.dispatchEvent(new Event("sep0060:requestProvider"));
      window.removeEventListener("sep0060:announceProvider", onAnnounce);
      const first = announcements[0];
      const second = announcements[1];
      window.__sep60Turq = first?.provider ?? null;
      const net = await first.provider.getNetwork();
      return {
        count: announcements.length,
        sameUuid: first.info.uuid === second.info.uuid,
        sameProviderRef: first.provider === second.provider,
        name: first.info.name,
        rdns: first.info.rdns,
        version: first.info.version,
        hasPngIcon: first.info.icon.startsWith("data:image/png;base64,"),
        frozenDetail: Object.isFrozen(first),
        frozenInfo: Object.isFrozen(first.info),
        frozenProvider: Object.isFrozen(first.provider),
        network: net.network,
      };
    });
    assert.deepEqual(sep60Info, {
      count: 2,
      sameUuid: true,
      sameProviderRef: true,
      name: "Turq Wallet",
      rdns: "xyz.turqwallet",
      version: EXPECTED_VERSION,
      hasPngIcon: true,
      frozenDetail: true,
      frozenInfo: true,
      frozenProvider: true,
      network: "TESTNET",
    });
    console.log("  ✓ SEP-60 discovery announced frozen xyz.turqwallet provider");

    const sep60ConnectPopupPromise = context.waitForEvent("page", { timeout: 15_000 });
    const sep60ConnectPromise = dappPage.evaluate(() => window.__sep60Turq.getAddress());
    const sep60ConnectPopup = await sep60ConnectPopupPromise;
    await sep60ConnectPopup.waitForURL(/confirm\.html/, { timeout: 15_000 });
    await sep60ConnectPopup
      .getByTestId("dapp-confirm-origin")
      .waitFor({ state: "visible", timeout: 15_000 });
    await sep60ConnectPopup.getByTestId("dapp-confirm-approve-btn").click();
    const sep60Addr = await sep60ConnectPromise;
    assert.equal(sep60Addr.address, createdCAddress);
    console.log("  ✓ SEP-43 getAddress() approved via confirm.html");

    const sep60SignPopupPromise = context.waitForEvent("page", { timeout: 15_000 });
    const sep60SignPromise = dappPage.evaluate(() =>
      window.__sep60Turq.signMessage("Hello via SEP-60"),
    );
    const sep60SignPopup = await sep60SignPopupPromise;
    await sep60SignPopup.waitForURL(/confirm\.html/, { timeout: 15_000 });
    await sep60SignPopup
      .getByTestId("dapp-confirm-origin")
      .waitFor({ state: "visible", timeout: 15_000 });
    await sep60SignPopup.getByTestId("dapp-confirm-approve-btn").click();
    const sep60Signed = await sep60SignPromise;
    assert.equal(sep60Signed.signerAddress, createdCAddress);
    assert.equal(sep60Signed.signedMessage.length, 4412);
    assert.equal(
      Buffer.from(sep60Signed.signedMessage, "base64").toString("hex"),
      sep60Signed.signatureHex,
    );
    console.log("  ✓ SEP-43 signMessage() returned base64 3,309-byte ML-DSA-65 signature");

    await dappPage.evaluate(() => window.turq.disconnect());
    assert.equal(
      await dappPage.evaluate(async () => (await window.turq.isConnected()).connected),
      false,
    );

    const providerInfo = await dappPage.evaluate(async () => ({
      isTurq: window.turq.isTurq,
      isPostQuantum: window.turq.isPostQuantum,
      algorithm: window.turq.algorithm,
      version: window.turq.version,
      connectedBefore: (await window.turq.isConnected()).connected,
    }));
    assert.deepEqual(providerInfo, {
      isTurq: true,
      isPostQuantum: true,
      algorithm: "ML-DSA-65",
      version: EXPECTED_VERSION,
      connectedBefore: false,
    });

    const connectPopupPromise = context.waitForEvent("page", { timeout: 15_000 });
    const connectPromise = dappPage.evaluate(() =>
      window.turq.connect({ appName: "Turq Test dApp" }),
    );
    const connectPopup = await connectPopupPromise;
    await connectPopup.waitForURL(/confirm\.html/, { timeout: 15_000 });
    await connectPopup
      .getByTestId("dapp-confirm-origin")
      .waitFor({ state: "visible", timeout: 15_000 });
    const connectOriginText = (
      await connectPopup.getByTestId("dapp-confirm-origin").innerText()
    ).trim();
    assert.equal(connectOriginText, dappServer.origin, "confirm.html origin mismatch for connect");
    await connectPopup.getByTestId("dapp-confirm-approve-btn").click();

    const connectedAccount = await connectPromise;
    assert.equal(connectedAccount.cAddress, createdCAddress);
    assert.equal(connectedAccount.network, "stellar:testnet");
    assert.equal(connectedAccount.publicKeyHex.length, 3904);
    console.log("  ✓ window.turq.connect() approved via confirm.html");

    const signPopupPromise = context.waitForEvent("page", { timeout: 15_000 });
    const signPromise = dappPage.evaluate(() => window.turq.signMessage("Hello from Turq dApp"));
    const signPopup = await signPopupPromise;
    await signPopup.waitForURL(/confirm\.html/, { timeout: 15_000 });
    await signPopup
      .getByTestId("dapp-confirm-origin")
      .waitFor({ state: "visible", timeout: 15_000 });
    await signPopup.getByTestId("dapp-confirm-approve-btn").click();

    const signed = await signPromise;
    assert.equal(signed.cAddress, createdCAddress);
    assert.equal(signed.context, "turq:message:v1");
    assert.equal(signed.domain, dappServer.origin);
    assert.equal(signed.signatureHex.length, 6618);
    console.log("  ✓ window.turq.signMessage() returned 3,309-byte ML-DSA-65 signature");

    await dappPage.evaluate(() => window.turq.disconnect());
    const connectedAfter = await dappPage.evaluate(
      async () => (await window.turq.isConnected()).connected,
    );
    assert.equal(connectedAfter, false, "Expected disconnected state after disconnect()");
    console.log("  ✓ window.turq.disconnect() cleared site connection");

    assert.deepEqual(
      extensionCspViolations,
      [],
      `Expected zero extension CSP/Trusted Types violations, got: ${JSON.stringify(extensionCspViolations)}`,
    );
    console.log("  ✓ Zero extension CSP / Trusted Types violations recorded across all surfaces");

    console.log("\nALL EXTENSION E2E CHECKS PASSED.");
  } finally {
    await context?.close().catch(() => {});
    await dappServer.close().catch(() => {});
    await turqServer?.stop().catch(() => {});
    await mockStellar.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Extension E2E verification failed:", err);
  process.exit(1);
});
