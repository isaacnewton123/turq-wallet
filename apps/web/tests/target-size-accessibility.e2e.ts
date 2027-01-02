import { surfaceOf } from "@e2e-dev/web";
import { NATIVE_XLM_SAC_TESTNET } from "../scripts/mock-stellar-testnet.mjs";
import { getRegisteredWebEngine } from "./support/web-engine";
import {
  createWallet,
  describe,
  expect,
  navigateToUpgrade,
  openAccountMenu,
  test,
} from "./support/fixtures";

interface TargetAuditViolation {
  label: string;
  tag: string;
  id: string;
  width: number;
  height: number;
  conflictingNeighbor: string;
}

interface TargetAuditResult {
  checkedCount: number;
  violations: TargetAuditViolation[];
}

interface MeasuredControl {
  width: number;
  height: number;
}

const SUBPIXEL_TOLERANCE = 0.1;

interface AuditViewport {
  name: "desktop" | "mobile";
  width: number;
  height: number;
  pointer: "fine" | "coarse";
  minPx: number;
}

const VIEWPORTS: readonly AuditViewport[] = [
  { name: "desktop", width: 1280, height: 800, pointer: "fine", minPx: 24 },
  { name: "mobile", width: 390, height: 844, pointer: "coarse", minPx: 44 },
] as const;

interface CdpSessionLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

const cdpSessions = new WeakMap<object, CdpSessionLike>();

async function setViewportAndPointerMode(
  browser: {
    setViewport: (size: { width: number; height: number }) => Promise<void>;
    evaluate: <T>(fn: () => T) => Promise<T>;
  },
  viewport: { width: number; height: number; pointer: "fine" | "coarse" },
): Promise<void> {
  await browser.setViewport({ width: viewport.width, height: viewport.height });
  const engine = getRegisteredWebEngine();
  const live = engine ? surfaceOf(engine) : undefined;
  if (!live) {
    throw new Error("Playwright live surface unavailable for pointer emulation");
  }
  const page = live.page();
  let cdp = cdpSessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    cdpSessions.set(page, cdp);
  }
  const isCoarse = viewport.pointer === "coarse";
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: isCoarse,
    ...(isCoarse ? { maxTouchPoints: 5 } : {}),
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: isCoarse,
  });
  const pointerState = await browser.evaluate(() => ({
    coarse: window.matchMedia("(pointer: coarse)").matches,
    targetSize: getComputedStyle(document.documentElement)
      .getPropertyValue("--turq-target-size")
      .trim(),
  }));
  expect(pointerState.coarse).toBe(viewport.pointer === "coarse");
  expect(pointerState.targetSize).toBe(viewport.pointer === "coarse" ? "44px" : "24px");
}

async function waitForTransitionsToSettle(browser: {
  evaluate: <T>(fn: () => Promise<T> | T) => Promise<T>;
}): Promise<void> {
  await browser.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const running = document
      .getAnimations()
      .filter(
        (anim) =>
          anim.playState === "running" && anim.effect?.getComputedTiming().iterations !== Infinity,
      );
    if (running.length > 0) {
      await Promise.allSettled(running.map((anim) => anim.finished));
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

async function auditCompactTargetsOnPage(
  browser: {
    evaluate: <T, Arg>(fn: (arg: Arg) => T, arg: Arg) => Promise<T>;
  },
  minPx: number,
): Promise<{
  checkedCount: number;
  violations: TargetAuditViolation[];
  overflowsViewport: boolean;
}> {
  return await browser.evaluate((MIN_PX: number) => {
    const TOLERANCE = 0.5;
    const THRESHOLD = MIN_PX - TOLERANCE;
    const allSelector = [
      "a[href]",
      "button:not(:disabled)",
      "summary",
      "select:not(:disabled)",
      "textarea:not(:disabled)",
      'input:not([type="hidden"]):not(:disabled)',
      '[role="button"]:not([aria-disabled="true"])',
      '[role="link"]:not([aria-disabled="true"])',
      '[role="tab"]:not([aria-disabled="true"])',
      '[role="checkbox"]:not([aria-disabled="true"])',
      '[role="radio"]:not([aria-disabled="true"])',
      '[role="switch"]:not([aria-disabled="true"])',
      '[role="menuitem"]:not([aria-disabled="true"])',
    ].join(", ");

    function isVisibleElement(el: HTMLElement): boolean {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number.parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails) {
        const directSummary = closedDetails.querySelector(":scope > summary");
        if (directSummary !== el && !directSummary?.contains(el)) {
          return false;
        }
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    }

    const compactEls = Array.from(
      document.querySelectorAll<HTMLElement>(".touch-target-24"),
    ).filter(isVisibleElement);
    const interactiveEls = Array.from(document.querySelectorAll<HTMLElement>(allSelector)).filter(
      isVisibleElement,
    );

    const violations: TargetAuditViolation[] = [];
    for (const el of compactEls) {
      const rect = el.getBoundingClientRect();
      const label = (
        el.getAttribute("aria-label") ||
        el.textContent?.replace(/\s+/g, " ").trim() ||
        el.id ||
        el.tagName.toLowerCase()
      ).slice(0, 80);

      if (rect.width < THRESHOLD || rect.height < THRESHOLD) {
        violations.push({
          label,
          tag: el.tagName.toLowerCase(),
          id: el.id || "",
          width: Number(rect.width.toFixed(2)),
          height: Number(rect.height.toFixed(2)),
          conflictingNeighbor: `undersized (< ${MIN_PX}px)`,
        });
        continue;
      }

      for (const other of interactiveEls) {
        if (other === el || el.contains(other) || other.contains(el)) {
          continue;
        }
        const rawOtherRect = other.getBoundingClientRect();
        // Embedded input adornment buttons (e.g. PasswordInput eye toggle) sit inside the
        // sibling <input>'s reserved right padding; check overlap against the input's text box.
        const isEmbeddedInputToggle =
          other instanceof HTMLInputElement &&
          other.parentElement === el.parentElement &&
          el.hasAttribute("aria-pressed");
        const otherRight = isEmbeddedInputToggle
          ? rawOtherRect.right -
            (Number.parseFloat(window.getComputedStyle(other).paddingRight) || 0)
          : rawOtherRect.right;
        const overlapX = Math.min(rect.right, otherRight) - Math.max(rect.left, rawOtherRect.left);
        const overlapY =
          Math.min(rect.bottom, rawOtherRect.bottom) - Math.max(rect.top, rawOtherRect.top);
        if (overlapX > 1 && overlapY > 1) {
          const otherLabel = (
            other.getAttribute("aria-label") ||
            other.textContent?.replace(/\s+/g, " ").trim() ||
            other.id ||
            other.tagName.toLowerCase()
          ).slice(0, 80);
          violations.push({
            label,
            tag: el.tagName.toLowerCase(),
            id: el.id || "",
            width: Number(rect.width.toFixed(2)),
            height: Number(rect.height.toFixed(2)),
            conflictingNeighbor: `overlaps ${otherLabel}`,
          });
          break;
        }
      }
    }

    return {
      checkedCount: compactEls.length,
      violations,
      overflowsViewport: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  }, minPx);
}

/**
 * Evaluates WCAG 2.2 SC 2.5.8 (24x24px on fine pointers) or SC 2.5.5 (44x44px on
 * coarse pointers) across all visible interactive controls on the current page:
 * every control must have an effective pointer target bounding box of at least
 * `minPx x minPx` CSS px, or satisfy the Spacing exception where a `minPx`
 * diameter circle centered on the undersized target does not intersect any other
 * target's bounding box or any other undersized target's `minPx` spacing circle.
 */
async function auditTargetSizesOnPage(
  browser: {
    evaluate: <T, Arg>(fn: (arg: Arg) => T, arg: Arg) => Promise<T>;
  },
  minPx = 24,
): Promise<TargetAuditResult> {
  return await browser.evaluate((MIN_PX: number) => {
    const TOLERANCE = 0.1;
    const THRESHOLD = MIN_PX - TOLERANCE;
    const RADIUS = MIN_PX / 2;

    const selector = [
      "a[href]",
      "button:not(:disabled)",
      "summary",
      "select:not(:disabled)",
      "textarea:not(:disabled)",
      'input:not([type="hidden"]):not(:disabled)',
      '[role="button"]:not([aria-disabled="true"])',
      '[role="link"]:not([aria-disabled="true"])',
      '[role="tab"]:not([aria-disabled="true"])',
      '[role="checkbox"]:not([aria-disabled="true"])',
      '[role="radio"]:not([aria-disabled="true"])',
      '[role="switch"]:not([aria-disabled="true"])',
      '[role="menuitem"]:not([aria-disabled="true"])',
    ].join(", ");

    function isVisibleElement(el: HTMLElement): boolean {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number.parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails) {
        const directSummary = closedDetails.querySelector(":scope > summary");
        if (directSummary !== el && !directSummary?.contains(el)) {
          return false;
        }
      }
      const rect = el.getBoundingClientRect();
      // Ignore visually-hidden skip links / sr-only controls (<= 1px) and zero-area nodes
      if (rect.width <= 1 || rect.height <= 1) {
        return false;
      }
      return true;
    }

    function unionRect(a: DOMRect, b: DOMRect) {
      const left = Math.min(a.left, b.left);
      const top = Math.min(a.top, b.top);
      const right = Math.max(a.right, b.right);
      const bottom = Math.max(a.bottom, b.bottom);
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    }

    function resolveTargetRect(el: HTMLElement) {
      const base = el.getBoundingClientRect();
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
        const labels = el.labels ? Array.from(el.labels) : [];
        const enclosingLabel = el.closest("label");
        if (enclosingLabel && !labels.includes(enclosingLabel)) {
          labels.push(enclosingLabel);
        }
        let rect = {
          left: base.left,
          top: base.top,
          right: base.right,
          bottom: base.bottom,
          width: base.width,
          height: base.height,
        };
        for (const lbl of labels) {
          if (isVisibleElement(lbl)) {
            const lblRect = lbl.getBoundingClientRect();
            rect = unionRect(new DOMRect(rect.left, rect.top, rect.width, rect.height), lblRect);
          }
        }
        return rect;
      }
      return {
        left: base.left,
        top: base.top,
        right: base.right,
        bottom: base.bottom,
        width: base.width,
        height: base.height,
      };
    }

    function pointToRectDistance(
      px: number,
      py: number,
      rect: { left: number; top: number; right: number; bottom: number },
    ): number {
      const dx = Math.max(rect.left - px, 0, px - rect.right);
      const dy = Math.max(rect.top - py, 0, py - rect.bottom);
      return Math.hypot(dx, dy);
    }

    const elements = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      isVisibleElement,
    );

    const targets = elements.map((el) => {
      const rect = resolveTargetRect(el);
      const label =
        el.getAttribute("aria-label") ||
        el.textContent?.replace(/\s+/g, " ").trim() ||
        el.id ||
        el.tagName.toLowerCase();
      return {
        el,
        label: label.slice(0, 80),
        tag: el.tagName.toLowerCase(),
        id: el.id || "",
        rect,
        cx: rect.left + rect.width / 2,
        cy: rect.top + rect.height / 2,
        undersized: rect.width < THRESHOLD || rect.height < THRESHOLD,
      };
    });

    const violations: TargetAuditViolation[] = [];

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (!target.undersized) {
        continue;
      }
      let conflictingNeighbor: string | null = null;
      for (let j = 0; j < targets.length; j += 1) {
        if (i === j) {
          continue;
        }
        const other = targets[j];
        if (target.el.contains(other.el) || other.el.contains(target.el)) {
          continue;
        }
        const distToBox = pointToRectDistance(target.cx, target.cy, other.rect);
        if (distToBox < RADIUS - TOLERANCE) {
          conflictingNeighbor = other.label;
          break;
        }
        if (other.undersized) {
          const centerDist = Math.hypot(target.cx - other.cx, target.cy - other.cy);
          if (centerDist < MIN_PX - TOLERANCE) {
            conflictingNeighbor = other.label;
            break;
          }
        }
      }

      if (conflictingNeighbor !== null) {
        violations.push({
          label: target.label,
          tag: target.tag,
          id: target.id,
          width: Number(target.rect.width.toFixed(2)),
          height: Number(target.rect.height.toFixed(2)),
          conflictingNeighbor,
        });
      }
    }

    return {
      checkedCount: targets.length,
      violations,
    };
  }, minPx);
}

describe(
  "WCAG 2.2 SC 2.5.8 / SC 2.5.5 target size accessibility",
  { tags: ["a11y", "target-size"] },
  () => {
    test("all interactive controls on portfolio, /audit, /settings, and /agent-setup satisfy 24x24px on fine desktop and 44x44px on coarse mobile", async ({
      app,
      browser,
      screen,
    }) => {
      await createWallet(app, screen, { fund: false });

      // 0. Portfolio — open TokenDetailSheet and verify Copy + Explorer pills in TechDetailsRow
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await screen.getByTestId(`balance-card-${NATIVE_XLM_SAC_TESTNET}`).tap();
      await screen.getByTestId("token-detail-sheet").waitFor();
      await screen.getByTestId("token-detail-tech-details").getByText("Technical details").tap();
      await screen.getByTestId("token-detail-copy-contract").waitFor();
      await waitForTransitionsToSettle(browser);

      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);
        const tokenSheetMetrics = await browser.evaluate(() => {
          const copyBtn = document.querySelector<HTMLElement>(
            '[data-testid="token-detail-copy-contract"]',
          );
          const explorerLink = copyBtn?.parentElement?.querySelector<HTMLAnchorElement>("a[href]");
          if (!copyBtn || !explorerLink) return null;
          const copyRect = copyBtn.getBoundingClientRect();
          const expRect = explorerLink.getBoundingClientRect();
          const horizontalGap = expRect.left - copyRect.right;
          const wrapped = expRect.top >= copyRect.bottom - 1;
          return {
            copyWidth: copyRect.width,
            copyHeight: copyRect.height,
            expWidth: expRect.width,
            expHeight: expRect.height,
            separated: wrapped || horizontalGap >= 5.5,
            overflowsViewport: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        });
        expect(tokenSheetMetrics).not.toBeNull();
        expect(tokenSheetMetrics!.copyWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(tokenSheetMetrics!.copyHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(tokenSheetMetrics!.expWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(tokenSheetMetrics!.expHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(tokenSheetMetrics!.separated).toBe(true);
        expect(tokenSheetMetrics!.overflowsViewport).toBe(false);
      }
      await browser.keyboard.press("Escape");

      // 1. /audit — verify quick-check preset buttons and full-page controls on desktop (fine) and mobile (coarse)
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await navigateToUpgrade(screen);
      await screen.getByRole("button", "Check account").waitFor();
      await screen.getByText("Sample Testnet accounts").tap();
      await screen.getByRole("button", /USDC Issuer/i).waitFor();
      await waitForTransitionsToSettle(browser);

      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);

        const presetSizes: MeasuredControl[] = await browser.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
            (btn) =>
              btn.textContent?.includes("USDC Issuer") ||
              btn.textContent?.includes("Active Testnet sponsor"),
          );
          return buttons.map((btn) => {
            const rect = btn.getBoundingClientRect();
            return { width: rect.width, height: rect.height };
          });
        });
        expect(presetSizes.length).toBeGreaterThanOrEqual(1);
        for (const size of presetSizes) {
          expect(size.width).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
          expect(size.height).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        }

        const auditPageResult = await auditTargetSizesOnPage(browser, 24);
        expect(auditPageResult.checkedCount).toBeGreaterThan(0);
        expect(auditPageResult.violations).toEqual([]);

        const auditCompactResult = await auditCompactTargetsOnPage(browser, viewport.minPx);
        expect(auditCompactResult.checkedCount).toBeGreaterThan(0);
        expect(auditCompactResult.violations).toEqual([]);
        expect(auditCompactResult.overflowsViewport).toBe(false);
      }

      // 2. /settings — expand Technical Details and verify public-key toggle, PasswordInput, + KeyRotationModal #rotate-ack checkbox on desktop and mobile
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await openAccountMenu(screen);
      await screen.getByTestId("menu-settings-link").tap();
      await screen.getByRole("heading", "Settings & Security").waitFor();

      await screen.getByText("Advanced cryptography & key settings").tap();
      await screen.getByText("View full 1,952-byte public key hex").waitFor();
      await waitForTransitionsToSettle(browser);

      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);

        const settingsControls = await browser.evaluate(() => {
          const pkSummary = document.querySelector<HTMLElement>(
            "details:has(> #full-public-key-hex) > summary",
          );
          const pkRect = pkSummary?.getBoundingClientRect();
          const pwInput = document.querySelector<HTMLInputElement>('input[type="password"]');
          const pwToggle =
            pwInput?.parentElement?.querySelector<HTMLButtonElement>("button[aria-pressed]");
          const pwToggleRect = pwToggle?.getBoundingClientRect();
          const pwPaddingRight = pwInput
            ? Number.parseFloat(getComputedStyle(pwInput).paddingRight)
            : 0;
          const pwInputRect = pwInput?.getBoundingClientRect();
          return {
            pkWidth: pkRect?.width ?? 0,
            pkHeight: pkRect?.height ?? 0,
            pwToggleWidth: pwToggleRect?.width ?? 0,
            pwToggleHeight: pwToggleRect?.height ?? 0,
            pwPaddingRight,
            pwButtonOverlapIntoText:
              pwInputRect && pwToggleRect
                ? pwInputRect.right - pwPaddingRight - pwToggleRect.left
                : 0,
          };
        });
        expect(settingsControls.pkWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(settingsControls.pkHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        if (settingsControls.pwToggleWidth > 0) {
          expect(settingsControls.pwToggleWidth).toBeGreaterThanOrEqual(
            viewport.minPx - SUBPIXEL_TOLERANCE,
          );
          expect(settingsControls.pwToggleHeight).toBeGreaterThanOrEqual(
            viewport.minPx - SUBPIXEL_TOLERANCE,
          );
          expect(settingsControls.pwButtonOverlapIntoText).toBeLessThanOrEqual(0.5);
          if (viewport.pointer === "coarse") {
            expect(settingsControls.pwPaddingRight).toBeGreaterThan(40);
          }
        }

        const settingsAudit = await auditTargetSizesOnPage(browser, 24);
        expect(settingsAudit.checkedCount).toBeGreaterThan(0);
        expect(settingsAudit.violations).toEqual([]);

        const settingsCompactAudit = await auditCompactTargetsOnPage(browser, viewport.minPx);
        expect(settingsCompactAudit.checkedCount).toBeGreaterThan(0);
        expect(settingsCompactAudit.violations).toEqual([]);
        expect(settingsCompactAudit.overflowsViewport).toBe(false);
      }

      // Open KeyRotationModal and verify raw-hex TechDetails summary and #rotate-ack target sizes
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await screen.getByTestId("open-key-rotation-btn").tap();
      await screen.getByText("Advanced: rotate to a raw public key").waitFor();
      await waitForTransitionsToSettle(browser);
      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);
        const summarySize = await browser.evaluate(() => {
          const summary = document.querySelector<HTMLElement>(
            '[data-testid="rotate-raw-hex-details"] > summary',
          );
          const rect = summary?.getBoundingClientRect();
          return {
            width: rect?.width ?? 0,
            height: rect?.height ?? 0,
          };
        });
        expect(summarySize.width).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        expect(summarySize.height).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
      }

      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await screen.getByText("Advanced: rotate to a raw public key").tap();
      await waitForTransitionsToSettle(browser);
      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);
        const ackLabelSize = await browser.evaluate(() => {
          const ackInput = document.querySelector<HTMLInputElement>("#rotate-ack");
          const ackLabel = ackInput?.closest("label") ?? null;
          const rect = ackLabel?.getBoundingClientRect();
          return {
            width: rect?.width ?? 0,
            height: rect?.height ?? 0,
          };
        });
        expect(ackLabelSize.width).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        expect(ackLabelSize.height).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
      }

      await browser.keyboard.press("Escape");

      // 3. UnlockScreen (locked wallet) — verify AddressPill split buttons, ToastViewport dismiss button, and PasswordInput
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await openAccountMenu(screen);
      await screen.getByTestId("menu-lock-wallet").tap();
      await screen.getByRole("heading", "Welcome back").waitFor();

      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);

        const unlockMetrics = await browser.evaluate(() => {
          const copyBtn = document.querySelector<HTMLButtonElement>("button[data-copy-status]");
          const disclosureBtn = copyBtn?.nextElementSibling as HTMLButtonElement | null;
          const pwInput = document.querySelector<HTMLInputElement>("#unlock-passphrase");
          const pwToggle =
            pwInput?.parentElement?.querySelector<HTMLButtonElement>("button[aria-pressed]");
          if (!copyBtn || !disclosureBtn || !pwInput || !pwToggle) return null;
          const copyRect = copyBtn.getBoundingClientRect();
          const discRect = disclosureBtn.getBoundingClientRect();
          const pwInputRect = pwInput.getBoundingClientRect();
          const pwToggleRect = pwToggle.getBoundingClientRect();
          const pwPaddingRight = Number.parseFloat(getComputedStyle(pwInput).paddingRight);
          return {
            copyWidth: copyRect.width,
            copyHeight: copyRect.height,
            discWidth: discRect.width,
            discHeight: discRect.height,
            overlapX: Math.max(0, copyRect.right - discRect.left),
            heightDiff: Math.abs(copyRect.height - discRect.height),
            pwToggleWidth: pwToggleRect.width,
            pwToggleHeight: pwToggleRect.height,
            pwPaddingRight,
            pwButtonOverlapIntoText: pwInputRect.right - pwPaddingRight - pwToggleRect.left,
          };
        });
        expect(unlockMetrics).not.toBeNull();
        expect(unlockMetrics!.copyWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.copyHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.discWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.discHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.heightDiff).toBeLessThanOrEqual(1);
        expect(unlockMetrics!.overlapX).toBeLessThanOrEqual(1);
        expect(unlockMetrics!.pwToggleWidth).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.pwToggleHeight).toBeGreaterThanOrEqual(
          viewport.minPx - SUBPIXEL_TOLERANCE,
        );
        expect(unlockMetrics!.pwButtonOverlapIntoText).toBeLessThanOrEqual(0.5);
        if (viewport.pointer === "coarse") {
          expect(unlockMetrics!.pwPaddingRight).toBeGreaterThan(40);
        }

        // Trigger AddressPill copy to verify ToastViewport dismiss button inside overflow-clip card
        await browser.evaluate(() => {
          document.querySelector<HTMLButtonElement>("button[data-copy-status]")?.click();
          return true;
        });
        await screen.getByTestId("toast-dismiss-btn").waitFor();
        const toastMetrics = await browser.evaluate(async () => {
          const dismissBtn = document.querySelector<HTMLButtonElement>(
            '[data-testid="toast-dismiss-btn"]',
          );
          const card = dismissBtn?.closest<HTMLElement>("[data-toast-id]");
          if (!dismissBtn || !card) return null;
          await Promise.all(
            card.getAnimations({ subtree: true }).map((anim) => anim.finished.catch(() => {})),
          );
          const btnRect = dismissBtn.getBoundingClientRect();
          const cardRect = card.getBoundingClientRect();
          return {
            width: btnRect.width,
            height: btnRect.height,
            clipped:
              btnRect.left < cardRect.left - 0.5 ||
              btnRect.right > cardRect.right + 0.5 ||
              btnRect.top < cardRect.top - 0.5 ||
              btnRect.bottom > cardRect.bottom + 0.5,
          };
        });
        expect(toastMetrics).not.toBeNull();
        expect(toastMetrics!.width).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        expect(toastMetrics!.height).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        expect(toastMetrics!.clipped).toBe(false);
        await browser.evaluate(() => {
          document.querySelector<HTMLButtonElement>('[data-testid="toast-dismiss-btn"]')?.click();
          return true;
        });

        const unlockCompactAudit = await auditCompactTargetsOnPage(browser, viewport.minPx);
        expect(unlockCompactAudit.checkedCount).toBeGreaterThan(0);
        expect(unlockCompactAudit.violations).toEqual([]);
        expect(unlockCompactAudit.overflowsViewport).toBe(false);
      }

      // 4. /agent-setup — verify Back to AI Assistants link and full-page controls on desktop and mobile
      await setViewportAndPointerMode(browser, VIEWPORTS[0]);
      await app.open("/agent-setup");
      await screen.getByRole("heading", "Connect any AI assistant in one step").waitFor();

      for (const viewport of VIEWPORTS) {
        await setViewportAndPointerMode(browser, viewport);

        const backLinkSize: MeasuredControl = await browser.evaluate(() => {
          const el = document.querySelector<HTMLElement>('a[href="/agents"]');
          if (!el) return { width: 0, height: 0 };
          const rect = el.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
        expect(backLinkSize.width).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);
        expect(backLinkSize.height).toBeGreaterThanOrEqual(viewport.minPx - SUBPIXEL_TOLERANCE);

        const agentSetupAudit = await auditTargetSizesOnPage(browser, 24);
        expect(agentSetupAudit.checkedCount).toBeGreaterThan(0);
        expect(agentSetupAudit.violations).toEqual([]);

        const agentSetupCompactAudit = await auditCompactTargetsOnPage(browser, viewport.minPx);
        expect(agentSetupCompactAudit.checkedCount).toBeGreaterThan(0);
        expect(agentSetupCompactAudit.violations).toEqual([]);
        expect(agentSetupCompactAudit.overflowsViewport).toBe(false);
      }
    });

    test("target-size audit flags undersized controls that violate the 24px Spacing exception", async ({
      app,
      browser,
      screen,
    }) => {
      await app.open("/agent-setup");
      await screen.getByRole("heading", "Connect any AI assistant in one step").waitFor();

      // Inject two 16px tall links stacked with a 4px gap (20px center-to-center < 24px)
      await browser.evaluate(() => {
        const container = document.createElement("div");
        container.id = "sc-2-5-8-regression-probe";
        container.style.cssText =
          "position:fixed;top:16px;left:16px;z-index:9999;display:flex;flex-direction:column;gap:4px;";
        const a1 = document.createElement("a");
        a1.href = "#probe-1";
        a1.textContent = "Probe Link 1";
        a1.style.cssText = "display:inline-block;height:16px;line-height:16px;font-size:12px;";
        const a2 = document.createElement("a");
        a2.href = "#probe-2";
        a2.textContent = "Probe Link 2";
        a2.style.cssText = "display:inline-block;height:16px;line-height:16px;font-size:12px;";
        container.append(a1, a2);
        document.body.append(container);
        return true;
      });

      const result = await auditTargetSizesOnPage(browser);
      expect(result.violations.length).toBeGreaterThanOrEqual(2);
      expect(result.violations.some((v) => v.label === "Probe Link 1")).toBe(true);
      expect(result.violations.some((v) => v.label === "Probe Link 2")).toBe(true);
    });
  },
);
