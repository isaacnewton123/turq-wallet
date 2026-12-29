"use client";

import { AlertCircle, CheckCircle2, ExternalLink, Info, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePlatformAdapter } from "../context/platform-adapter";
import type { ToastMessage } from "../types";

interface ToastViewportProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
  compact?: boolean;
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: (id: string) => void;
}) {
  const { navigation } = usePlatformAdapter();
  const LinkComponent = navigation.Link;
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
    toast.kind === "error"
      ? AlertCircle
      : toast.kind === "success"
        ? CheckCircle2
        : Info;

  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
      aria-atomic="true"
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
        <p className="text-xs font-medium leading-snug text-ink break-words [overflow-wrap:anywhere] sm:leading-relaxed">
          {toast.text}
        </p>

        {toast.action &&
          (toast.action.external ? (
            <a
              href={toast.action.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
            >
              <span>{toast.action.label}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : (
            <LinkComponent
              href={toast.action.href}
              onClick={() => onDismiss(toast.id)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
            >
              {toast.action.label}
            </LinkComponent>
          ))}
      </div>

      <button
        type="button"
        data-testid="toast-dismiss-btn"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="shrink-0 rounded-full p-1 text-muted transition-colors duration-150 hover:bg-well hover:text-ink"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastViewport({ toasts, onDismiss, compact = false }: ToastViewportProps) {
  return (
    <div
      data-testid="toast-viewport"
      aria-label="Notifications"
      className={
        compact
          ? "pointer-events-none fixed inset-x-3 top-14 z-[70] flex flex-col items-center gap-2"
          : "pointer-events-none fixed inset-x-4 top-[4.5rem] z-[70] flex flex-col items-center gap-2.5 sm:left-auto sm:right-6 sm:top-20 sm:w-[380px] sm:items-end"
      }
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
