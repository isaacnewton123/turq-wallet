"use client";

import { useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useOptionalPlatformServices } from "../context/platform-adapter";
import { useDialogFocus } from "../lib/use-dialog-focus";

export { useDialogFocus } from "../lib/use-dialog-focus";

export interface AccessibleDialogProps {
  children: ReactNode;
  onClose: () => void;
  modal?: boolean;
  labelledBy?: string;
  describedBy?: string;
  ariaLabel?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  focusKey?: string | number;
  className?: string;
  backdropClassName?: string;
  testId?: string;
}

export function AccessibleDialog({
  children,
  onClose,
  modal = true,
  labelledBy,
  describedBy,
  ariaLabel,
  initialFocusRef,
  focusKey,
  className = "",
  backdropClassName,
  testId,
}: AccessibleDialogProps) {
  const platform = useOptionalPlatformServices();
  const isCompact = platform?.surface.isCompact ?? false;
  const resolvedBackdropClassName =
    backdropClassName ??
    `fixed inset-0 z-50 flex items-center justify-center bg-black/65 ${isCompact ? "p-3" : "p-4"} overscroll-contain`;

  const portalRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pointerDownInsideRef = useRef(false);

  useDialogFocus({
    dialogRef,
    portalRef,
    modal,
    onClose,
    initialFocusRef,
    focusKey,
  });

  const dialogElement = (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal={modal ? "true" : "false"}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      data-testid={testId}
      tabIndex={-1}
      className={`${className} focus:outline-none`.trim()}
    >
      {children}
    </div>
  );

  const portalContent = !modal ? (
    <div ref={portalRef} data-turq-dialog-portal="true">
      {dialogElement}
    </div>
  ) : (
    <div
      ref={portalRef}
      data-turq-dialog-portal="true"
      className={resolvedBackdropClassName}
      role="presentation"
      onMouseDown={(e) => {
        pointerDownInsideRef.current = e.target !== e.currentTarget;
      }}
      onClick={(e) => {
        const startedInside = pointerDownInsideRef.current;
        pointerDownInsideRef.current = false;
        if (!startedInside && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {dialogElement}
    </div>
  );

  if (typeof document === "undefined" || !document.body) {
    return portalContent;
  }

  return createPortal(portalContent, document.body);
}
