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

  return null;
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

export function hasOpenTopLayerDismissibleOverlay(
  doc: Pick<Document, "querySelector"> | null | undefined,
): boolean {
  if (!doc || typeof doc.querySelector !== "function") return false;

  try {
    if (doc.querySelector('[popover="auto"]:popover-open, [popover=""]:popover-open')) {
      return true;
    }
  } catch {
    // Ignore unsupported :popover-open selector errors in older browsers or minimal DOM shims.
  }

  try {
    if (doc.querySelector("dialog:modal")) {
      return true;
    }
  } catch {
    // Ignore unsupported :modal selector errors in older browsers or minimal DOM shims.
  }

  return false;
}

export function shouldRestoreDialogFocus(dialogEl: HTMLElement, doc: Document): boolean {
  const active = doc.activeElement;
  return (
    !active || active === doc.body || active === doc.documentElement || dialogEl.contains(active)
  );
}

export function restoreFocus(previousFocus: Element | null, doc: Document): HTMLElement | null {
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

export interface PointerPoint {
  clientX: number;
  clientY: number;
}

export interface RectBounds {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export function isPointerOutsideRect(point: PointerPoint, rect: RectBounds): boolean {
  return (
    point.clientX < rect.left ||
    point.clientX > rect.right ||
    point.clientY < rect.top ||
    point.clientY > rect.bottom
  );
}

export interface ClosedByFallbackDialogLike {
  getBoundingClientRect: () => RectBounds;
  close: () => void;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
}

export function supportsNativeDialogClosedBy(): boolean {
  return typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
}

export function attachDialogClosedByFallback(dialogEl: ClosedByFallbackDialogLike): () => void {
  let pressedOutside = false;

  const onPointerDown: EventListener = (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (event.pointerType === "mouse" && event.button !== 0) {
      pressedOutside = false;
      return;
    }
    pressedOutside = isPointerOutsideRect(event, dialogEl.getBoundingClientRect());
  };

  const onPointerUp: EventListener = (rawEvent) => {
    const event = rawEvent as PointerEvent;
    const shouldClose =
      pressedOutside && isPointerOutsideRect(event, dialogEl.getBoundingClientRect());
    pressedOutside = false;
    if (shouldClose) {
      dialogEl.close();
    }
  };

  const onPointerCancel: EventListener = () => {
    pressedOutside = false;
  };

  dialogEl.addEventListener("pointerdown", onPointerDown);
  dialogEl.addEventListener("pointerup", onPointerUp);
  dialogEl.addEventListener("pointercancel", onPointerCancel);

  return () => {
    dialogEl.removeEventListener("pointerdown", onPointerDown);
    dialogEl.removeEventListener("pointerup", onPointerUp);
    dialogEl.removeEventListener("pointercancel", onPointerCancel);
  };
}
