import type { ButtonHTMLAttributes } from "react";

function joinClasses(base: string, className?: string): string {
  return className ? `${base} ${className}` : base;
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
