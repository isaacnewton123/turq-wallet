"use client";

import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";

function joinClasses(base: string, className?: string): string {
  return className ? `${base} ${className}` : base;
}

/**
 * Compact icon-only button that guarantees at least a 24x24 CSS px hit area
 * (WCAG 2.2 SC 2.5.8 Target Size (Minimum), Technique C42).
 */
export function CompactIconButton({
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={joinClasses(
        "inline-flex shrink-0 items-center justify-center touch-target-24 rounded-full transition-colors duration-150",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Compact icon or action anchor link that guarantees at least a 24x24 CSS px hit area
 * (WCAG 2.2 SC 2.5.8 Target Size (Minimum), Technique C42).
 */
export function CompactActionLink({
  className,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      className={joinClasses(
        "inline-flex shrink-0 items-center justify-center touch-target-24 rounded-full transition-colors duration-150",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Compact text button or pill that guarantees at least a 24x24 CSS px hit area
 * with centered content alignment (WCAG 2.2 SC 2.5.8, Technique C42).
 */
export function CompactTextButton({
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={joinClasses(
        "inline-flex items-center justify-center touch-target-24 transition-colors duration-150",
        className,
      )}
      {...props}
    />
  );
}
