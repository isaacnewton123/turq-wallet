import type { ComponentProps } from "react";

function joinClasses(base: string, className?: string): string {
  return className ? `${base} ${className}` : base;
}

export const COMPACT_TEXT_LINK_CLASS =
  "inline-flex items-center touch-target-24 transition-colors duration-150";

export function compactTextLinkClassName(className?: string): string {
  return joinClasses(COMPACT_TEXT_LINK_CLASS, className);
}

/**
 * Compact icon-only button that guarantees at least a 24x24 CSS px hit area
 * (WCAG 2.2 SC 2.5.8 Target Size (Minimum), Technique C42).
 */
export function CompactIconButton({
  className,
  type = "button",
  ...props
}: ComponentProps<"button">) {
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
}: ComponentProps<"a">) {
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
 * Compact text anchor link that guarantees at least a 24x24 CSS px hit area
 * without forcing circular icon styling (WCAG 2.2 SC 2.5.8, Technique C42).
 */
export function CompactTextLink({
  className,
  ...props
}: ComponentProps<"a">) {
  return (
    <a
      className={compactTextLinkClassName(className)}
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
}: ComponentProps<"button">) {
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
