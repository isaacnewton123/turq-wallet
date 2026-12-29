"use client";

import { useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "@/lib/use-dialog-focus";

export { useDialogFocus } from "@/lib/use-dialog-focus";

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
  backdropClassName = "fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overscroll-contain",
  testId,
}: AccessibleDialogProps) {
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

  if (typeof document === "undefined") {
    return null;
  }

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

  if (!modal) {
    return createPortal(
      <div ref={portalRef} data-turq-dialog-portal="true">
        {dialogElement}
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={portalRef}
      data-turq-dialog-portal="true"
      className={backdropClassName}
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
    </div>,
    document.body,
  );
}
