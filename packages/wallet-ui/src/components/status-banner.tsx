"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { isEmptyStatusContent } from "./status-message";

export type StatusBannerTone = "alert" | "status";

export interface StatusBannerProps extends HTMLAttributes<HTMLDivElement> {
  tone: StatusBannerTone;
  children?: ReactNode;
  "data-testid"?: string;
}

export function StatusBanner({
  tone,
  children,
  className,
  "data-testid": testId,
  ...rest
}: StatusBannerProps) {
  const isAlert = tone === "alert";
  const hasVisibleContent = !isEmptyStatusContent(children);

  return (
    <div
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
      aria-atomic="true"
      data-testid={hasVisibleContent ? testId : undefined}
      className={hasVisibleContent ? className : "sr-only"}
      {...rest}
    >
      {hasVisibleContent ? children : null}
    </div>
  );
}
