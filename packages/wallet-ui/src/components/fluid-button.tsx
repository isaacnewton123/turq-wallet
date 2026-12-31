"use client";

import type { ComponentProps } from "react";

export type FluidButtonSize = "sm" | "md" | "lg" | "xl";

export type FluidButtonResponsiveSize =
  | FluidButtonSize
  | "sm-to-md"
  | "md-to-lg-wallet"
  | "lg-to-xl"
  | "lg-to-xl-wallet"
  | "lg-to-xl-dialog";

export const FLUID_BUTTON_BASE_CLASS =
  "turq-action-control inline-flex items-center justify-center";

/**
 * Fluid height tiers mapped from legacy fixed heights (`h-8`..`h-11`) to
 * `min-h-*` with balanced vertical padding and `leading-snug` so text-bearing
 * controls preserve single-line density at 100% zoom while expanding cleanly
 * under WCAG 2.2 SC 1.4.12 Text Spacing and 200% zoom.
 */
export const FLUID_BUTTON_SIZE_CLASSES = {
  sm: "min-h-8 py-1.5 leading-snug",
  md: "min-h-9 py-1.5 leading-snug",
  lg: "min-h-10 py-2 leading-snug",
  xl: "min-h-11 py-2 leading-snug",
} as const satisfies Record<FluidButtonSize, string>;

export const FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES = {
  ...FLUID_BUTTON_SIZE_CLASSES,
  "sm-to-md": "min-h-8 py-1.5 leading-snug sm:min-h-9",
  "md-to-lg-wallet": "min-h-9 py-1.5 leading-snug @sm/wallet:min-h-10 @sm/wallet:py-2",
  "lg-to-xl": "min-h-10 py-2 leading-snug sm:min-h-11",
  "lg-to-xl-wallet": "min-h-10 py-2 leading-snug @sm/wallet:min-h-11",
  "lg-to-xl-dialog": "min-h-10 py-2 leading-snug @sm/dialog:min-h-11",
} as const satisfies Record<FluidButtonResponsiveSize, string>;

export function fluidButtonSizeClassName(size: FluidButtonResponsiveSize): string {
  return FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES[size];
}

/**
 * Composes centered inline-flex alignment with a fluid `min-h-*` size tier so
 * buttons and action links expand vertically instead of clipping wrapped text.
 */
export function fluidButtonClassName(size: FluidButtonResponsiveSize, className?: string): string {
  const base = `${FLUID_BUTTON_BASE_CLASS} ${FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES[size]}`;
  return className ? `${base} ${className}` : base;
}

export interface FluidButtonProps extends ComponentProps<"button"> {
  size?: FluidButtonResponsiveSize;
}

/**
 * Lightweight native `<button>` wrapper applying fluid `min-h-*` sizing,
 * balanced vertical padding, and centered flex alignment.
 */
export function FluidButton({
  size = "lg",
  className,
  type = "button",
  ...props
}: FluidButtonProps) {
  return <button type={type} className={fluidButtonClassName(size, className)} {...props} />;
}
