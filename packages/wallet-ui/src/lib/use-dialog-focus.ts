"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
  attachDialogClosedByFallback,
  hasOpenTopLayerDismissibleOverlay,
  moveFocusToDialog,
  restoreFocus,
  shouldRestoreDialogFocus,
  supportsNativeDialogClosedBy,
} from "./dialog-focus";

export interface UseDialogFocusOptions {
  dialogRef: RefObject<HTMLDialogElement | null>;
  modal?: boolean;
  dismissible?: boolean;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  focusKey?: string | number;
}

function isPopoverOpen(el: HTMLElement): boolean {
  try {
    return el.matches(":popover-open");
  } catch {
    return false;
  }
}

export function useDialogFocus({
  dialogRef,
  modal = true,
  dismissible = true,
  onClose,
  initialFocusRef,
  focusKey,
}: UseDialogFocusOptions): void {
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const prevFocusKeyRef = useRef<string | number | undefined>(focusKey);
  const [capturedPreviousFocus] = useState<Element | null>(() =>
    typeof document !== "undefined" ? document.activeElement : null,
  );

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    dismissibleRef.current = dismissible;
  }, [dismissible]);

  useEffect(() => {
    const dialogEl = dialogRef.current;
    if (!dialogEl) return;

    const doc = dialogEl.ownerDocument;
    const activeBeforeEffect = doc.activeElement;
    const previousFocus =
      activeBeforeEffect && !dialogEl.contains(activeBeforeEffect)
        ? activeBeforeEffect
        : capturedPreviousFocus;

    if (modal) {
      if (!dialogEl.open && typeof dialogEl.showModal === "function") {
        dialogEl.showModal();
      }

      if (initialFocusRef?.current) {
        moveFocusToDialog(dialogEl, initialFocusRef.current);
      }

      const handleCancel = (event: Event) => {
        if (!dismissibleRef.current) {
          event.preventDefault();
        }
      };

      const handleNativeClose = () => {
        if (dialogEl.open) return;
        if (!dismissibleRef.current) {
          if (typeof dialogEl.showModal === "function") {
            dialogEl.showModal();
          }
          return;
        }
        onCloseRef.current();
      };

      dialogEl.addEventListener("cancel", handleCancel);
      dialogEl.addEventListener("close", handleNativeClose);
      const detachClosedByFallback = supportsNativeDialogClosedBy()
        ? () => {}
        : attachDialogClosedByFallback(dialogEl, () => dismissibleRef.current);

      return () => {
        detachClosedByFallback();
        dialogEl.removeEventListener("cancel", handleCancel);
        dialogEl.removeEventListener("close", handleNativeClose);
        if (dialogEl.open && typeof dialogEl.close === "function") {
          dialogEl.close();
        }
        const active = doc.activeElement;
        if (
          !previousFocus?.isConnected ||
          !active ||
          active === doc.body ||
          active === doc.documentElement ||
          dialogEl.contains(active)
        ) {
          restoreFocus(previousFocus, doc);
        }
      };
    }

    if (typeof dialogEl.showPopover === "function" && !isPopoverOpen(dialogEl)) {
      dialogEl.showPopover();
    }

    moveFocusToDialog(dialogEl, initialFocusRef?.current);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (!dismissibleRef.current) return;
      if (hasOpenTopLayerDismissibleOverlay(doc)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    doc.addEventListener("keydown", onKeyDown);

    return () => {
      doc.removeEventListener("keydown", onKeyDown);
      const shouldRestore = shouldRestoreDialogFocus(dialogEl, doc);
      if (typeof dialogEl.hidePopover === "function" && isPopoverOpen(dialogEl)) {
        dialogEl.hidePopover();
      }
      if (shouldRestore) {
        restoreFocus(previousFocus, doc);
      }
    };
  }, [capturedPreviousFocus, dialogRef, initialFocusRef, modal]);

  useEffect(() => {
    if (focusKey === prevFocusKeyRef.current) return;
    prevFocusKeyRef.current = focusKey;
    const dialogEl = dialogRef.current;
    if (!dialogEl) return;
    moveFocusToDialog(dialogEl, initialFocusRef?.current);
  }, [dialogRef, initialFocusRef, focusKey]);
}
