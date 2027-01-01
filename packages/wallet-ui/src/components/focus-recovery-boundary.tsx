"use client";

import type { ReactNode } from "react";
import { useFocusTransition } from "../lib/use-focus-transition";
import type { StatusMessageFocusTarget } from "./status-message";

export interface FocusRecoveryBoundaryProps {
  /**
   * Whether the interactive children are currently rendered. When this transitions
   * from `true` to `false` while focus is lost, focus moves to `restoreFocusTo`.
   */
  active: boolean;
  /**
   * Required focus target (or resolver) to receive focus when `active` becomes
   * `false` while an element inside the boundary held focus.
   */
  restoreFocusTo: StatusMessageFocusTarget;
  children?: ReactNode;
}

export function FocusRecoveryBoundary({
  active,
  restoreFocusTo,
  children,
}: FocusRecoveryBoundaryProps) {
  useFocusTransition({
    transitionKey: active,
    enabled: !active,
    requireArmed: false,
    resolveTarget: () => (typeof restoreFocusTo === "function" ? restoreFocusTo() : restoreFocusTo),
  });

  return active ? <>{children}</> : null;
}
