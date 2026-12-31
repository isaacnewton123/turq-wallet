"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { isEmptyStatusContent } from "./status-message";

export type StatusBannerTone = "alert" | "status";

export interface StatusBannerProps extends HTMLAttributes<HTMLDivElement> {
  tone: StatusBannerTone;
  children?: ReactNode;
  live?: boolean;
  "data-testid"?: string;
}

export function StatusBanner({
  tone,
  children,
  className,
  live = true,
  "data-testid": testId,
  ...rest
}: StatusBannerProps) {
  const isAlert = tone === "alert";
  const hasVisibleContent = !isEmptyStatusContent(children);

  if (!live && !hasVisibleContent) {
    return null;
  }

  return (
    <div
      role={live ? (isAlert ? "alert" : "status") : undefined}
      aria-live={live ? (isAlert ? "assertive" : "polite") : undefined}
      aria-atomic={live ? "true" : undefined}
      data-testid={hasVisibleContent ? testId : undefined}
      className={hasVisibleContent ? className : "sr-only"}
      {...rest}
    >
      {hasVisibleContent ? children : null}
    </div>
  );
}
