"use client";

import { AlertCircle, CheckCircle2, ExternalLink, Info, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useOptionalPlatformNavigation } from "../context/platform-adapter";
import type { ToastMessage } from "../types";
import { CompactIconButton } from "./compact-target";

export interface LiveRegionNode {
  textContent: string | null;
}

export interface ToastLiveRegionTargets {
  polite: LiveRegionNode | null;
  assertive: LiveRegionNode | null;
}

export const REPEAT_ANNOUNCE_DELAY_MS = 20;

export function createToastLiveAnnouncer(
  schedule: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout> = (fn, delayMs) =>
    setTimeout(fn, delayMs),
  cancel: (handle: ReturnType<typeof setTimeout>) => void = (handle) => clearTimeout(handle),
) {
  const seenIds = new Set<string>();
  const pendingTimers: Partial<Record<"polite" | "assertive", ReturnType<typeof setTimeout>>> = {};
  const lastText: Record<"polite" | "assertive", string> = {
    polite: "",
    assertive: "",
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
      let latestPolite: string | null = null;
      let latestAssertive: string | null = null;

      for (const toast of toasts) {
        if (seenIds.has(toast.id)) continue;
        seenIds.add(toast.id);
        if (toast.kind === "error") {
          latestAssertive = toast.text;
        } else {
          latestPolite = toast.text;
        }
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

interface ToastViewportProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
  compact?: boolean;
}

function ToastCard({ toast, onDismiss }: { toast: ToastMessage; onDismiss: (id: string) => void }) {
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
        onClick={() => onDismiss(toast.id)}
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
        className={
          compact
            ? "turq-toast-viewport pointer-events-none fixed inset-x-3 top-14 flex-col items-center gap-2"
            : "turq-toast-viewport pointer-events-none fixed inset-x-4 top-[4.5rem] flex-col items-center gap-2.5 sm:left-auto sm:right-6 sm:top-20 sm:w-[380px] sm:items-end"
        }
      >
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </section>
    </>
  );
}
