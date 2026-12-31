"use client";

import { findFirstFocusableElement, moveFocusToDialog, restoreFocus } from "./dialog-focus";

export interface PopoverRectLike {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface PopoverViewportLike {
  width: number;
  height: number;
}

export interface AnchoredPopoverPositionOptions {
  gap?: number;
  viewportPadding?: number;
}

export interface AnchoredPopoverCoordinates {
  top: number;
  left: number;
}

export interface FallbackPopoverElement {
  style: {
    position: string;
    inset: string;
    margin: string;
    top: string;
    right: string;
    bottom: string;
    left: string;
  };
  getBoundingClientRect(): PopoverRectLike;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
  matches?(selector: string): boolean;
  showPopover?(): void;
  hidePopover?(): void;
  contains?(target: unknown): boolean;
  focus?(options?: FocusOptions): void;
  ownerDocument?: Document | null;
}

export interface ShowNativePopoverOptions {
  focusOnOpen?: boolean;
  initialFocusEl?: HTMLElement | null;
}

export interface FallbackTriggerElement {
  getBoundingClientRect(): PopoverRectLike;
  focus?(): void;
}

export interface FallbackWindowLike {
  innerWidth: number;
  innerHeight: number;
  addEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | EventListenerOptions,
  ): void;
  requestAnimationFrame?(callback: FrameRequestCallback): number;
  cancelAnimationFrame?(handle: number): void;
}

export interface BindPopoverFallbackPositioningOptions extends AnchoredPopoverPositionOptions {
  popover: FallbackPopoverElement;
  trigger: FallbackTriggerElement;
  win?: FallbackWindowLike | null;
  supportsAnchorPositioning?: () => boolean;
  onOpenChange?: (open: boolean) => void;
  getRestoreFocusTarget?: () => FallbackTriggerElement | Element | null;
}

export const DEFAULT_POPOVER_GAP_PX = 8;
export const DEFAULT_POPOVER_VIEWPORT_PADDING_PX = 8;

export function supportsCssAnchorPositioning(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end")
  );
}

export function computeAnchoredPopoverPosition(
  triggerRect: PopoverRectLike,
  popoverRect: PopoverRectLike,
  viewport: PopoverViewportLike,
  options: AnchoredPopoverPositionOptions = {},
): AnchoredPopoverCoordinates {
  const gap = options.gap ?? DEFAULT_POPOVER_GAP_PX;
  const padding = options.viewportPadding ?? DEFAULT_POPOVER_VIEWPORT_PADDING_PX;

  const popoverWidth = Math.max(0, popoverRect.width);
  const popoverHeight = Math.max(0, popoverRect.height);

  // Prefer right-aligned with the trigger (matching position-area: block-end span-inline-start).
  let left = triggerRect.right - popoverWidth;
  if (left < padding) {
    left = triggerRect.left;
  }
  const maxLeft = Math.max(padding, viewport.width - padding - popoverWidth);
  left = Math.min(Math.max(padding, left), maxLeft);

  // Prefer below the trigger; flip above if it overflows the bottom edge and fits better above.
  let top = triggerRect.bottom + gap;
  if (top + popoverHeight > viewport.height - padding) {
    const flippedTop = triggerRect.top - gap - popoverHeight;
    if (flippedTop >= padding || flippedTop > viewport.height - padding - top) {
      top = flippedTop;
    }
  }
  const maxTop = Math.max(padding, viewport.height - padding - popoverHeight);
  top = Math.min(Math.max(padding, top), maxTop);

  return {
    top: Math.round(top),
    left: Math.round(left),
  };
}

export function clearFallbackPopoverPosition(popover: FallbackPopoverElement): void {
  popover.style.position = "";
  popover.style.inset = "";
  popover.style.margin = "";
  popover.style.top = "";
  popover.style.right = "";
  popover.style.bottom = "";
  popover.style.left = "";
}

export function applyFallbackPopoverPosition(
  popover: FallbackPopoverElement,
  trigger: FallbackTriggerElement,
  viewport: PopoverViewportLike,
  options: AnchoredPopoverPositionOptions = {},
): void {
  const gap = options.gap ?? DEFAULT_POPOVER_GAP_PX;
  const padding = options.viewportPadding ?? DEFAULT_POPOVER_VIEWPORT_PADDING_PX;
  const triggerRect = trigger.getBoundingClientRect();
  const popoverRect = popover.getBoundingClientRect();

  popover.style.position = "fixed";
  popover.style.inset = "auto";
  popover.style.margin = "0";
  popover.style.bottom = "auto";

  // During `beforetoggle` (before `:popover-open` applies), the popover has 0x0 layout size.
  // Pre-align using `right` so the first paint is already right-aligned under the trigger.
  if (popoverRect.width === 0 && popoverRect.height === 0) {
    const right = Math.max(padding, Math.round(viewport.width - triggerRect.right));
    const top = Math.max(padding, Math.round(triggerRect.bottom + gap));
    popover.style.top = `${top}px`;
    popover.style.right = `${right}px`;
    popover.style.left = "auto";
    return;
  }

  const { top, left } = computeAnchoredPopoverPosition(triggerRect, popoverRect, viewport, options);
  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
  popover.style.right = "auto";
}

function readToggleNewState(event: Event): "open" | "closed" | null {
  const newState = (event as Event & { newState?: unknown }).newState;
  if (newState === "open" || newState === "closed") {
    return newState;
  }
  return null;
}

function restorePopoverFocus(
  popover: FallbackPopoverElement | null | undefined,
  restoreFocusTarget: FallbackTriggerElement | Element,
): void {
  const doc =
    (restoreFocusTarget as { ownerDocument?: Document | null }).ownerDocument ??
    popover?.ownerDocument ??
    (typeof document !== "undefined" ? document : null);
  if (doc && "isConnected" in restoreFocusTarget) {
    restoreFocus(restoreFocusTarget as Element, doc);
    return;
  }
  (restoreFocusTarget as FallbackTriggerElement).focus?.();
}

function restorePopoverFocusIfNeeded(
  popover: FallbackPopoverElement,
  restoreFocusTarget: FallbackTriggerElement | Element,
): void {
  const doc =
    popover.ownerDocument ??
    (restoreFocusTarget as { ownerDocument?: Document | null }).ownerDocument ??
    (typeof document !== "undefined" ? document : null);

  if (!doc) {
    (restoreFocusTarget as FallbackTriggerElement).focus?.();
    return;
  }

  const active = doc.activeElement;
  const popoverContainsActive =
    typeof popover.contains === "function" && active ? popover.contains(active) : false;

  if (!active || active === doc.body || active === doc.documentElement || popoverContainsActive) {
    restorePopoverFocus(popover, restoreFocusTarget);
  }
}

export function showNativePopover(
  popover: FallbackPopoverElement | null | undefined,
  options?: ShowNativePopoverOptions,
): HTMLElement | null {
  if (!popover || typeof popover.showPopover !== "function") return null;
  let alreadyOpen = false;
  try {
    alreadyOpen = Boolean(popover.matches?.(":popover-open"));
  } catch {
    // Ignore unsupported :popover-open selector errors in minimal DOM shims.
  }
  if (!alreadyOpen) {
    try {
      popover.showPopover();
    } catch {
      // Ignore InvalidStateError if already open or disconnected.
      return null;
    }
  }
  if (!options?.focusOnOpen) {
    return null;
  }
  const popoverEl = popover as unknown as HTMLElement;
  if (typeof popoverEl.focus !== "function" || typeof popoverEl.contains !== "function") {
    return null;
  }
  const target = options.initialFocusEl ?? findFirstFocusableElement(popoverEl);
  return moveFocusToDialog(popoverEl, target);
}

export function hideNativePopover(
  popover: FallbackPopoverElement | null | undefined,
  restoreFocusTarget?: FallbackTriggerElement | Element | null,
): void {
  if (popover && typeof popover.hidePopover === "function") {
    let isOpen = true;
    try {
      if (typeof popover.matches === "function") {
        isOpen = popover.matches(":popover-open");
      }
    } catch {
      isOpen = true;
    }
    if (isOpen) {
      try {
        popover.hidePopover();
      } catch {
        // Ignore InvalidStateError if already closed or disconnected.
      }
    }
  }
  if (!restoreFocusTarget) return;
  restorePopoverFocus(popover, restoreFocusTarget);
}

export function bindPopoverFallbackPositioning({
  popover,
  trigger,
  win = typeof window !== "undefined" ? window : null,
  supportsAnchorPositioning = supportsCssAnchorPositioning,
  onOpenChange,
  getRestoreFocusTarget,
  gap,
  viewportPadding,
}: BindPopoverFallbackPositioningOptions): () => void {
  let isOpen = false;
  let rafId: number | null = null;
  let viewportListenersAttached = false;

  const updatePosition = () => {
    if (!win || supportsAnchorPositioning()) return;
    applyFallbackPopoverPosition(
      popover,
      trigger,
      { width: win.innerWidth, height: win.innerHeight },
      { gap, viewportPadding },
    );
  };

  const cancelScheduledUpdate = () => {
    if (rafId !== null) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = null;
    }
  };

  const schedulePositionUpdate = () => {
    if (!win || supportsAnchorPositioning()) return;
    if (!win.requestAnimationFrame) {
      updatePosition();
      return;
    }
    if (rafId !== null) return;
    rafId = win.requestAnimationFrame(() => {
      rafId = null;
      if (isOpen) {
        updatePosition();
      }
    });
  };

  const handleViewportChange: EventListener = () => {
    if (!isOpen) return;
    schedulePositionUpdate();
  };

  const detachViewportListeners = () => {
    cancelScheduledUpdate();
    if (viewportListenersAttached && win) {
      win.removeEventListener("resize", handleViewportChange);
      win.removeEventListener("scroll", handleViewportChange, true);
      viewportListenersAttached = false;
    }
  };

  const attachViewportListeners = () => {
    if (!win || viewportListenersAttached || supportsAnchorPositioning()) return;
    win.addEventListener("resize", handleViewportChange, { passive: true });
    win.addEventListener("scroll", handleViewportChange, { capture: true, passive: true });
    viewportListenersAttached = true;
  };

  const handleBeforeToggle: EventListener = (event) => {
    const nextState = readToggleNewState(event);
    if (nextState === "open") {
      if (!supportsAnchorPositioning()) {
        updatePosition();
      }
    } else if (nextState === "closed") {
      isOpen = false;
      detachViewportListeners();
      clearFallbackPopoverPosition(popover);
    }
  };

  const handleToggle: EventListener = (event) => {
    const nextState = readToggleNewState(event);
    if (nextState === "open") {
      isOpen = true;
      onOpenChange?.(true);
      if (!supportsAnchorPositioning()) {
        updatePosition();
        attachViewportListeners();
        if (win?.requestAnimationFrame) {
          schedulePositionUpdate();
        }
      }
    } else if (nextState === "closed") {
      isOpen = false;
      const restoreTarget = getRestoreFocusTarget?.() ?? null;
      onOpenChange?.(false);
      detachViewportListeners();
      clearFallbackPopoverPosition(popover);
      if (restoreTarget) {
        restorePopoverFocusIfNeeded(popover, restoreTarget);
      }
    }
  };

  popover.addEventListener("beforetoggle", handleBeforeToggle);
  popover.addEventListener("toggle", handleToggle);

  return () => {
    isOpen = false;
    popover.removeEventListener("beforetoggle", handleBeforeToggle);
    popover.removeEventListener("toggle", handleToggle);
    detachViewportListeners();
    clearFallbackPopoverPosition(popover);
  };
}
