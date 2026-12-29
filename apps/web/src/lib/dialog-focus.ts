export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const NON_VISUAL_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE", "META", "NOSCRIPT"]);

interface InertRecord {
  count: number;
  prevInert: boolean;
  prevInertAttr: boolean;
  prevAriaHidden: string | null;
}

const inertRecords = new WeakMap<Element, InertRecord>();

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute("hidden")) return false;
  if (typeof el.closest === "function" && el.closest("[hidden], [inert]")) {
    return false;
  }
  const win = el.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  if (win && typeof win.getComputedStyle === "function") {
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

function isDisabled(el: HTMLElement): boolean {
  if (el.hasAttribute("disabled")) return true;
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) return true;
  return false;
}

function isTabbable(el: HTMLElement): boolean {
  if (isDisabled(el)) return false;
  if (!isElementVisible(el)) return false;
  const tabIndexAttr = el.getAttribute("tabindex");
  if (tabIndexAttr !== null) {
    const parsed = Number.parseInt(tabIndexAttr, 10);
    if (!Number.isNaN(parsed) && parsed < 0) return false;
  }
  if (typeof el.tabIndex === "number" && el.tabIndex < 0) {
    return false;
  }
  return true;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => isTabbable(el));
}

function focusElement(el: HTMLElement): void {
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

export function moveFocusToDialog(
  dialogEl: HTMLElement,
  initialFocusEl?: HTMLElement | null,
): HTMLElement | null {
  if (
    initialFocusEl &&
    initialFocusEl.isConnected &&
    dialogEl.contains(initialFocusEl) &&
    !isDisabled(initialFocusEl) &&
    isElementVisible(initialFocusEl)
  ) {
    focusElement(initialFocusEl);
    return initialFocusEl;
  }

  if (dialogEl.isConnected) {
    if (!dialogEl.hasAttribute("tabindex")) {
      dialogEl.setAttribute("tabindex", "-1");
    }
    focusElement(dialogEl);
    return dialogEl;
  }

  const focusables = getFocusableElements(dialogEl);
  const first = focusables[0] ?? null;
  if (first) {
    focusElement(first);
  }
  return first;
}

export function findFallbackFocusTarget(doc: Document): HTMLElement | null {
  const mainHeading = doc.querySelector<HTMLElement>("main h1");
  if (mainHeading && mainHeading.isConnected) return mainHeading;

  const anyHeading = doc.querySelector<HTMLElement>("h1");
  if (anyHeading && anyHeading.isConnected) return anyHeading;

  const mainEl = doc.querySelector<HTMLElement>("main");
  if (mainEl && mainEl.isConnected) return mainEl;

  return null;
}

export function restoreFocus(
  previousFocus: Element | null,
  doc: Document,
): HTMLElement | null {
  if (
    previousFocus &&
    previousFocus !== doc.body &&
    previousFocus !== doc.documentElement &&
    previousFocus.isConnected &&
    typeof (previousFocus as HTMLElement).focus === "function"
  ) {
    const htmlPrev = previousFocus as HTMLElement;
    if (!isDisabled(htmlPrev) && isElementVisible(htmlPrev)) {
      focusElement(htmlPrev);
      return htmlPrev;
    }
  }

  const fallback = findFallbackFocusTarget(doc);
  if (fallback) {
    if (!fallback.hasAttribute("tabindex")) {
      fallback.setAttribute("tabindex", "-1");
    }
    focusElement(fallback);
    return fallback;
  }

  return null;
}

export function applyBackgroundInert(
  portalRoot: Element,
  doc: Document,
): () => void {
  const body = doc.body;
  if (!body) return () => {};

  const affected: HTMLElement[] = [];

  for (const child of Array.from(body.children)) {
    if (child === portalRoot) continue;
    if (typeof child.contains === "function" && child.contains(portalRoot)) continue;
    if (NON_VISUAL_TAGS.has(child.tagName.toUpperCase())) continue;

    const el = child as HTMLElement;
    const existing = inertRecords.get(el);
    if (existing) {
      existing.count += 1;
    } else {
      inertRecords.set(el, {
        count: 1,
        prevInert: Boolean(el.inert),
        prevInertAttr: el.hasAttribute("inert"),
        prevAriaHidden: el.getAttribute("aria-hidden"),
      });
      el.inert = true;
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    }
    affected.push(el);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;

    for (const el of affected) {
      const record = inertRecords.get(el);
      if (!record) continue;
      record.count -= 1;
      if (record.count <= 0) {
        inertRecords.delete(el);
        el.inert = record.prevInert;
        if (record.prevInertAttr) {
          el.setAttribute("inert", "");
        } else {
          el.removeAttribute("inert");
        }
        if (record.prevAriaHidden === null) {
          el.removeAttribute("aria-hidden");
        } else {
          el.setAttribute("aria-hidden", record.prevAriaHidden);
        }
      }
    }
  };
}

export interface DialogKeyDownOptions {
  modal: boolean;
  onClose: () => void;
  doc?: Document;
}

export function handleDialogKeyDown(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "defaultPrevented" | "preventDefault" | "stopPropagation">,
  dialogEl: HTMLElement,
  options: DialogKeyDownOptions,
): boolean {
  if (event.defaultPrevented) return false;

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    options.onClose();
    return true;
  }

  if (!options.modal || event.key !== "Tab") {
    return false;
  }

  const focusables = getFocusableElements(dialogEl);
  if (focusables.length === 0) {
    event.preventDefault();
    focusElement(dialogEl);
    return true;
  }

  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = (options.doc ?? dialogEl.ownerDocument)?.activeElement ?? null;

  if (event.shiftKey) {
    if (active === first || active === dialogEl || !active || !dialogEl.contains(active)) {
      event.preventDefault();
      focusElement(last);
      return true;
    }
    return false;
  }

  if (active === dialogEl) {
    event.preventDefault();
    focusElement(first);
    return true;
  }

  if (active === last || !active || !dialogEl.contains(active)) {
    event.preventDefault();
    focusElement(first);
    return true;
  }

  return false;
}
