"use client";

import { AlertCircle, CheckCircle2, ExternalLink, Info, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CompactIconButton } from "@/components/compact-target";
import type { ToastMessage } from "@/lib/toast-queue";

interface ToastViewportProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: (id: string) => void;
}) {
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
      className={`turq-toast-enter pointer-events-auto flex w-full max-w-[380px] min-w-0 items-start gap-3 overflow-hidden rounded-2xl border bg-card px-4 py-3 ${borderStyle}`}
    >
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${iconWrapStyle}`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>

      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-xs font-medium leading-relaxed text-ink break-words [overflow-wrap:anywhere]">
          {toast.text}
        </p>

        {toast.action &&
          (toast.action.external ? (
            <a
              href={toast.action.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex touch-target-24 items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
            >
              <span>{toast.action.label}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : (
            <Link
              href={toast.action.href}
              onClick={() => onDismiss(toast.id)}
              className="inline-flex touch-target-24 items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
            >
              {toast.action.label}
            </Link>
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

export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  return (
    <div
      data-testid="toast-viewport"
      aria-label="Notifications"
      className="pointer-events-none fixed inset-x-4 top-[4.5rem] z-[70] flex flex-col items-center gap-2.5 sm:left-auto sm:right-6 sm:top-20 sm:w-[380px] sm:items-end"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
