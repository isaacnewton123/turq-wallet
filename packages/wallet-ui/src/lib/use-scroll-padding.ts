"use client";

import { useEffect, type RefObject } from "react";

export const TURQ_SCROLL_PAD_BOTTOM_VAR = "--turq-scroll-pad-bottom";
export const DEFAULT_SCROLL_PAD_CLEARANCE_PX = 16;

export interface SyncStickyFooterScrollPaddingOptions {
  clearancePx?: number;
  ResizeObserverCtor?: typeof ResizeObserver | null;
}

function measureFooterHeight(
  footerEl: HTMLElement,
  entry?: ResizeObserverEntry,
): number {
  const borderBoxSize = entry?.borderBoxSize;
  const blockSize = Array.isArray(borderBoxSize)
    ? borderBoxSize[0]?.blockSize
    : (borderBoxSize as ResizeObserverSize | undefined)?.blockSize;

  if (typeof blockSize === "number" && Number.isFinite(blockSize) && blockSize > 0) {
    return blockSize;
  }

  const rectHeight =
    typeof footerEl.getBoundingClientRect === "function"
      ? footerEl.getBoundingClientRect().height
      : 0;
  if (typeof rectHeight === "number" && Number.isFinite(rectHeight) && rectHeight > 0) {
    return rectHeight;
  }

  return typeof footerEl.offsetHeight === "number" && footerEl.offsetHeight > 0
    ? footerEl.offsetHeight
    : 0;
}

export function syncStickyFooterScrollPadding(
  footerEl: HTMLElement,
  options: SyncStickyFooterScrollPaddingOptions = {},
): () => void {
  const root = footerEl.ownerDocument?.documentElement;
  if (
    !root?.style ||
    typeof root.style.getPropertyValue !== "function" ||
    typeof root.style.setProperty !== "function" ||
    typeof root.style.removeProperty !== "function"
  ) {
    return () => {};
  }

  const clearancePx = options.clearancePx ?? DEFAULT_SCROLL_PAD_CLEARANCE_PX;
  const previousValue = root.style.getPropertyValue(TURQ_SCROLL_PAD_BOTTOM_VAR);

  const applyHeight = (entry?: ResizeObserverEntry) => {
    const height = measureFooterHeight(footerEl, entry);
    if (height > 0) {
      root.style.setProperty(
        TURQ_SCROLL_PAD_BOTTOM_VAR,
        `${Math.ceil(height) + clearancePx}px`,
      );
    }
  };

  applyHeight();

  const ObserverCtor =
    options.ResizeObserverCtor !== undefined
      ? options.ResizeObserverCtor
      : typeof ResizeObserver !== "undefined"
        ? ResizeObserver
        : null;

  let observer: ResizeObserver | null = null;
  if (ObserverCtor) {
    observer = new ObserverCtor((entries) => {
      applyHeight(entries[0]);
    });
    observer.observe(footerEl);
  }

  return () => {
    observer?.disconnect();
    if (previousValue) {
      root.style.setProperty(TURQ_SCROLL_PAD_BOTTOM_VAR, previousValue);
    } else {
      root.style.removeProperty(TURQ_SCROLL_PAD_BOTTOM_VAR);
    }
  };
}

export interface UseStickyFooterScrollPaddingOptions {
  footerRef: RefObject<HTMLElement | null>;
  enabled?: boolean;
  clearancePx?: number;
}

export function useStickyFooterScrollPadding({
  footerRef,
  enabled = true,
  clearancePx = DEFAULT_SCROLL_PAD_CLEARANCE_PX,
}: UseStickyFooterScrollPaddingOptions): void {
  useEffect(() => {
    if (!enabled) return;
    const footerEl = footerRef.current;
    if (!footerEl) return;

    return syncStickyFooterScrollPadding(footerEl, { clearancePx });
  }, [footerRef, enabled, clearancePx]);
}
