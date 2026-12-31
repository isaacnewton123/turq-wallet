"use client";

import { AlertCircle, CheckCircle2, ExternalLink, Info, X } from "lucide-react";
import { type FocusEvent, useCallback, useEffect, useRef, useState } from "react";
import { useOptionalPlatformNavigation } from "../context/platform-adapter";
import { findFirstFocusableElement } from "../lib/dialog-focus";
import type { ToastMessage } from "../types";
import { CompactIconButton } from "./compact-target";

export interface LiveRegionNode {
  textContent: string | null;
}

export interface ToastLiveRegionTargets {
  polite: LiveRegionNode | null;
  assertive: LiveRegionNode | null;
}

export type AriaNotifyPriority = "normal" | "high";

export interface AriaNotifyOptions {
  priority?: AriaNotifyPriority;
}

export type AriaNotifyFn = (announcement: string, options?: AriaNotifyOptions) => void;

type DocumentWithAriaNotify = Document & {
  ariaNotify?: AriaNotifyFn;
};

export const REPEAT_ANNOUNCE_DELAY_MS = 20;

export function formatToastAnnouncement(toast: Pick<ToastMessage, "text" | "action">): string {
  if (!toast.action) {
    return toast.text;
  }
  const trimmed = toast.text.trim();
  if (!trimmed) {
    return "Actions available";
  }
  return /[.!?]$/.test(trimmed) ? `${trimmed} Actions available` : `${trimmed}. Actions available`;
}

function getDocumentAriaNotify(): AriaNotifyFn | null {
  if (typeof document === "undefined") return null;
  const doc = document as DocumentWithAriaNotify;
  if (typeof doc.ariaNotify !== "function") return null;
  return (announcement, options) => {
    doc.ariaNotify!(announcement, options);
  };
}

export function createToastLiveAnnouncer(
  schedule: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout> = (fn, delayMs) =>
    setTimeout(fn, delayMs),
  cancel: (handle: ReturnType<typeof setTimeout>) => void = (handle) => clearTimeout(handle),
  ariaNotify?: AriaNotifyFn | null,
) {
  const seenIds = new Set<string>();
  const pendingTimers: Partial<Record<"polite" | "assertive", ReturnType<typeof setTimeout>>> = {};
  const lastText: Record<"polite" | "assertive", string> = {
    polite: "",
    assertive: "",
  };

  const resolveAriaNotify = (): AriaNotifyFn | null => {
    if (typeof ariaNotify === "function") return ariaNotify;
    if (ariaNotify === null) return null;
    return getDocumentAriaNotify();
  };

  const announce = (channel: "polite" | "assertive", node: LiveRegionNode | null, text: string) => {
    if (!node) return;
    const existingTimer = pendingTimers[channel];
    if (existingTimer !== undefined) {
      cancel(existingTimer);
      delete pendingTimers[channel];
    }

    if (lastText[channel] === text || node.textContent === text) {
      node.textContent = "";
      pendingTimers[channel] = schedule(() => {
        delete pendingTimers[channel];
        node.textContent = text;
        lastText[channel] = text;
      }, REPEAT_ANNOUNCE_DELAY_MS);
    } else {
      node.textContent = text;
      lastText[channel] = text;
    }
  };

  return {
    sync(toasts: ToastMessage[], targets: ToastLiveRegionTargets) {
      const notify = resolveAriaNotify();
      let latestPolite: string | null = null;
      let latestAssertive: string | null = null;

      for (const toast of toasts) {
        if (seenIds.has(toast.id)) continue;
        seenIds.add(toast.id);
        const announcement = formatToastAnnouncement(toast);
        if (notify) {
          const priority: AriaNotifyPriority = toast.kind === "error" ? "high" : "normal";
          notify(announcement, { priority });
          continue;
        }
        if (toast.kind === "error") {
          latestAssertive = announcement;
        } else {
          latestPolite = announcement;
        }
      }

      if (notify) {
        return;
      }

      if (latestPolite !== null) {
        announce("polite", targets.polite, latestPolite);
      }
      if (latestAssertive !== null) {
        announce("assertive", targets.assertive, latestAssertive);
      }
    },
    dispose() {
      for (const channel of ["polite", "assertive"] as const) {
        const timer = pendingTimers[channel];
        if (timer !== undefined) {
          cancel(timer);
          delete pendingTimers[channel];
        }
      }
    },
  };
}

function focusElement(el: HTMLElement): void {
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

function isFocusableRestoreTarget(el: Element | null, doc: Document): el is HTMLElement {
  if (!el || el === doc.body || el === doc.documentElement) return false;
  if (!el.isConnected) return false;
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.focus !== "function") return false;
  if (htmlEl.hasAttribute("disabled") || htmlEl.hasAttribute("hidden")) return false;
  if ("disabled" in htmlEl && Boolean((htmlEl as HTMLButtonElement).disabled)) return false;
  if (typeof htmlEl.closest === "function" && htmlEl.closest("[hidden], [inert]")) {
    return false;
  }
  const win = htmlEl.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (win && typeof win.getComputedStyle === "function") {
    const style = win.getComputedStyle(htmlEl);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

function findPrimaryControlInNodeTree(root: HTMLElement): HTMLElement | null {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as HTMLElement;
    const tag = el.tagName?.toUpperCase();
    if (
      ((tag === "A" && el.hasAttribute("href")) ||
        (tag === "BUTTON" && !el.hasAttribute("disabled"))) &&
      el.isConnected &&
      typeof el.focus === "function"
    ) {
      return el;
    }
    const nested = findPrimaryControlInNodeTree(el);
    if (nested) return nested;
  }
  return null;
}

function findPrimaryToastControl(cardEl: HTMLElement): HTMLElement | null {
  return findFirstFocusableElement(cardEl) ?? findPrimaryControlInNodeTree(cardEl);
}

interface ToastViewportProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
  compact?: boolean;
}

function ToastCard({
  toast,
  onDismiss,
  onManualDismiss,
  registerCard,
}: {
  toast: ToastMessage;
  onDismiss: (id: string) => void;
  onManualDismiss: (id: string) => void;
  registerCard: (id: string, el: HTMLDivElement | null) => void;
}) {
  const navigation = useOptionalPlatformNavigation();
  const LinkComponent = navigation?.Link ?? "a";
  const [paused, setPaused] = useState(false);
  const [remainingMs, setRemainingMs] = useState(toast.durationMs);
  const startedAtRef = useRef<number>(0);

  useEffect(() => {
    if (paused || toast.durationMs <= 0) return;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [onDismiss, paused, remainingMs, toast.durationMs, toast.id]);

  const handlePause = () => {
    if (paused) return;
    const elapsed = startedAtRef.current > 0 ? Date.now() - startedAtRef.current : 0;
    setRemainingMs((prev) => Math.max(800, prev - elapsed));
    setPaused(true);
  };

  const handleResume = () => {
    setPaused(false);
  };

  const borderStyle =
    toast.kind === "error"
      ? "border-danger/45"
      : toast.kind === "success"
        ? "border-primary/40"
        : "border-hairline";

  const iconWrapStyle =
    toast.kind === "error"
      ? "bg-danger-container text-danger"
      : toast.kind === "success"
        ? "bg-secondary-container text-success"
        : "bg-well text-primary";

  const Icon =
    toast.kind === "error" ? AlertCircle : toast.kind === "success" ? CheckCircle2 : Info;

  return (
    <div
      ref={(el) => registerCard(toast.id, el)}
      data-testid={`toast-${toast.kind}`}
      data-toast-id={toast.id}
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      onFocus={handlePause}
      onBlur={handleResume}
      className={`turq-toast-enter pointer-events-auto flex w-full max-w-[380px] min-w-0 items-start gap-2.5 overflow-hidden rounded-2xl border bg-card px-3.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3 ${borderStyle}`}
    >
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full sm:h-6 sm:w-6 ${iconWrapStyle}`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>

      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-xs font-medium leading-snug text-ink wrap-anywhere sm:leading-relaxed">
          {toast.text}
        </p>

        {toast.action &&
          (toast.action.external ? (
            <a
              href={toast.action.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex touch-target-24 items-center gap-1 text-caption font-semibold text-primary hover:underline"
            >
              <span>{toast.action.label}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : (
            <LinkComponent
              href={toast.action.href}
              onClick={() => onDismiss(toast.id)}
              className="inline-flex touch-target-24 items-center gap-1 text-caption font-semibold text-primary hover:underline"
            >
              {toast.action.label}
            </LinkComponent>
          ))}
      </div>

      <CompactIconButton
        data-testid="toast-dismiss-btn"
        onClick={() => onManualDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="p-1 text-muted hover:bg-well hover:text-ink"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </CompactIconButton>
    </div>
  );
}

function isPopoverOpen(el: HTMLElement): boolean {
  try {
    return el.matches(":popover-open");
  } catch {
    return false;
  }
}

export function ToastViewport({ toasts, onDismiss, compact = false }: ToastViewportProps) {
  const viewportRef = useRef<HTMLElement>(null);
  const politeRef = useRef<HTMLDivElement>(null);
  const assertiveRef = useRef<HTMLDivElement>(null);
  const announcerRef = useRef<ReturnType<typeof createToastLiveAnnouncer> | null>(null);
  const prevToastIdsRef = useRef<Set<string>>(new Set());
  const cardElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastExternalFocusRef = useRef<Element | null>(null);

  const registerCard = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) {
      cardElementsRef.current.set(id, el);
    } else {
      cardElementsRef.current.delete(id);
    }
  }, []);

  const handleViewportFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const viewportEl = viewportRef.current;
    const doc = viewportEl?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const related = event.relatedTarget as Element | null;
    if (
      related &&
      doc &&
      related !== doc.body &&
      related !== doc.documentElement &&
      (!viewportEl || !viewportEl.contains(related))
    ) {
      lastExternalFocusRef.current = related;
    }
  }, []);

  const handleManualDismiss = useCallback(
    (id: string) => {
      const viewportEl = viewportRef.current;
      const doc = viewportEl?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
      const activeEl = doc?.activeElement ?? null;
      const dismissedCardEl = cardElementsRef.current.get(id) ?? null;
      const focusWasInsideCard = Boolean(
        dismissedCardEl && activeEl && dismissedCardEl.contains(activeEl),
      );

      if (focusWasInsideCard && doc) {
        const dismissedIndex = toasts.findIndex((toast) => toast.id === id);
        const adjacentToast =
          dismissedIndex >= 0
            ? (toasts[dismissedIndex + 1] ?? toasts[dismissedIndex - 1] ?? null)
            : null;

        if (adjacentToast) {
          const adjacentCardEl = cardElementsRef.current.get(adjacentToast.id) ?? null;
          const nextControl = adjacentCardEl ? findPrimaryToastControl(adjacentCardEl) : null;
          if (nextControl) {
            focusElement(nextControl);
          }
        } else {
          const capturedExternal = lastExternalFocusRef.current;
          lastExternalFocusRef.current = null;
          if (isFocusableRestoreTarget(capturedExternal, doc)) {
            focusElement(capturedExternal);
          } else {
            const mainWorkspace = doc.getElementById("main-workspace");
            if (isFocusableRestoreTarget(mainWorkspace, doc)) {
              focusElement(mainWorkspace);
            }
          }
        }
      }

      onDismiss(id);
    },
    [onDismiss, toasts],
  );

  useEffect(() => {
    const viewportEl = viewportRef.current;
    const doc = viewportEl?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc || typeof doc.addEventListener !== "function") return;

    const handleDocumentFocusIn = (event: Event) => {
      const target = event.target as Element | null;
      if (!target || target === doc.body || target === doc.documentElement) return;
      if (viewportRef.current?.contains(target)) return;
      lastExternalFocusRef.current = target;
    };

    doc.addEventListener("focusin", handleDocumentFocusIn);
    return () => {
      doc.removeEventListener("focusin", handleDocumentFocusIn);
    };
  }, []);

  useEffect(() => {
    const viewportEl = viewportRef.current;
    const prevIds = prevToastIdsRef.current;
    const hasNewToast = toasts.some((toast) => !prevIds.has(toast.id));
    prevToastIdsRef.current = new Set(toasts.map((toast) => toast.id));

    if (viewportEl && typeof viewportEl.showPopover === "function") {
      if (toasts.length > 0) {
        const alreadyOpen = isPopoverOpen(viewportEl);
        if (!alreadyOpen) {
          viewportEl.showPopover();
        } else if (
          hasNewToast &&
          typeof viewportEl.hidePopover === "function" &&
          !viewportEl.contains(viewportEl.ownerDocument.activeElement)
        ) {
          viewportEl.hidePopover();
          viewportEl.showPopover();
        }
      } else if (typeof viewportEl.hidePopover === "function" && isPopoverOpen(viewportEl)) {
        viewportEl.hidePopover();
      }
    }

    if (!announcerRef.current) {
      announcerRef.current = createToastLiveAnnouncer();
    }
    announcerRef.current.sync(toasts, {
      polite: politeRef.current,
      assertive: assertiveRef.current,
    });
  }, [toasts]);

  useEffect(() => {
    const viewportEl = viewportRef.current;
    return () => {
      if (viewportEl && typeof viewportEl.hidePopover === "function" && isPopoverOpen(viewportEl)) {
        viewportEl.hidePopover();
      }
      announcerRef.current?.dispose();
    };
  }, []);

  return (
    <>
      <div
        ref={politeRef}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="toast-live-polite"
        className="sr-only"
      />
      <div
        ref={assertiveRef}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="toast-live-assertive"
        className="sr-only"
      />
      <section
        ref={viewportRef}
        popover="manual"
        role="region"
        data-testid="toast-viewport"
        aria-label="Notifications"
        onFocus={handleViewportFocus}
        className={
          compact
            ? "turq-toast-viewport pointer-events-none fixed inset-x-3 top-14 flex-col items-center gap-2"
            : "turq-toast-viewport pointer-events-none fixed inset-x-4 top-[4.5rem] flex-col items-center gap-2.5 sm:left-auto sm:right-6 sm:top-20 sm:w-[380px] sm:items-end"
        }
      >
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            onDismiss={onDismiss}
            onManualDismiss={handleManualDismiss}
            registerCard={registerCard}
          />
        ))}
      </section>
    </>
  );
}
