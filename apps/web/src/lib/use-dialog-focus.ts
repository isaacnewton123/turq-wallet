"use client";

import { useEffect, useRef, type RefObject } from "react";
import {
  applyBackgroundInert,
  handleDialogKeyDown,
  moveFocusToDialog,
  restoreFocus,
} from "@/lib/dialog-focus";

export interface UseDialogFocusOptions {
  dialogRef: RefObject<HTMLElement | null>;
  portalRef?: RefObject<HTMLElement | null>;
  modal?: boolean;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  focusKey?: string | number;
}

export function useDialogFocus({
  dialogRef,
  portalRef,
  modal = true,
  onClose,
  initialFocusRef,
  focusKey,
}: UseDialogFocusOptions): void {
  const onCloseRef = useRef(onClose);
  const prevFocusKeyRef = useRef<string | number | undefined>(focusKey);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialogEl = dialogRef.current;
    if (!dialogEl) return;

    const doc = dialogEl.ownerDocument;
    const previousFocus = doc.activeElement;

    const portalRoot = portalRef?.current ?? dialogEl;
    const releaseInert = modal ? applyBackgroundInert(portalRoot, doc) : () => {};

    moveFocusToDialog(dialogEl, initialFocusRef?.current);

    const onKeyDown = (event: KeyboardEvent) => {
      handleDialogKeyDown(event, dialogEl, {
        modal,
        onClose: () => onCloseRef.current(),
        doc,
      });
    };

    const onFocusIn = (event: FocusEvent) => {
      if (!modal) return;
      const target = event.target;
      if (target instanceof Node && !dialogEl.contains(target)) {
        moveFocusToDialog(dialogEl, initialFocusRef?.current);
      }
    };

    doc.addEventListener("keydown", onKeyDown);
    if (modal) {
      doc.addEventListener("focusin", onFocusIn);
    }

    return () => {
      doc.removeEventListener("keydown", onKeyDown);
      if (modal) {
        doc.removeEventListener("focusin", onFocusIn);
      }
      releaseInert();
      restoreFocus(previousFocus, doc);
    };
  }, [dialogRef, portalRef, initialFocusRef, modal]);

  useEffect(() => {
    if (focusKey === prevFocusKeyRef.current) return;
    prevFocusKeyRef.current = focusKey;
    const dialogEl = dialogRef.current;
    if (!dialogEl) return;
    moveFocusToDialog(dialogEl, initialFocusRef?.current);
  }, [dialogRef, initialFocusRef, focusKey]);
}
