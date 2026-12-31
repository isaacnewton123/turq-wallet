"use client";

import { useRef, type ReactNode, type RefObject } from "react";
import { useDialogFocus } from "../lib/use-dialog-focus";

export { useDialogFocus } from "../lib/use-dialog-focus";

export interface AccessibleDialogProps {
  children: ReactNode;
  onClose: () => void;
  modal?: boolean;
  dismissible?: boolean;
  labelledBy?: string;
  describedBy?: string;
  ariaLabel?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  focusKey?: string | number;
  className?: string;
  testId?: string;
}

export function AccessibleDialog({
  children,
  onClose,
  modal = true,
  dismissible = true,
  labelledBy,
  describedBy,
  ariaLabel,
  initialFocusRef,
  focusKey,
  className = "",
  testId,
}: AccessibleDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useDialogFocus({
    dialogRef,
    modal,
    dismissible,
    onClose,
    initialFocusRef,
    focusKey,
  });

  const modalAttrs = modal
    ? ({ closedby: dismissible ? "any" : "none" } as Record<string, string>)
    : {};

  return (
    <dialog
      ref={dialogRef}
      popover={modal ? undefined : "manual"}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      data-testid={testId}
      tabIndex={modal ? undefined : -1}
      className={["turq-dialog", modal ? "@container/dialog" : "", className, "focus:outline-none"]
        .filter(Boolean)
        .join(" ")}
      {...modalAttrs}
    >
      {children}
    </dialog>
  );
}
