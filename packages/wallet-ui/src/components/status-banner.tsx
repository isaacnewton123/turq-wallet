"use client";

import type { HTMLAttributes, ReactNode } from "react";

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
  ...rest
}: StatusBannerProps) {
  const isAlert = tone === "alert";

  return (
    <div
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
      aria-atomic="true"
      className={className}
      {...rest}
    >
      {children}
    </div>
  );
}
