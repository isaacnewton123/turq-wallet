"use client";

import type { HTMLAttributes, ReactNode } from "react";

export type ScrollableRegionElement = "div" | "pre";

type ScrollableRegionBaseProps = Omit<
  HTMLAttributes<HTMLElement>,
  "role" | "tabIndex" | "aria-label" | "aria-labelledby"
> & {
  as?: ScrollableRegionElement;
  children?: ReactNode;
  "data-testid"?: string;
};

export type ScrollableRegionProps = ScrollableRegionBaseProps &
  (
    | {
        /** Accessible name for the scrollable region (mapped to aria-label). */
        label: string;
        labelledBy?: never;
      }
    | {
        label?: never;
        /** ID(s) of visible labelling element(s) (mapped to aria-labelledby). */
        labelledBy: string;
      }
  );

/**
 * Keyboard-focusable scrollable region primitive.
 *
 * Ensures clipped `<pre>` payloads and scrollable list wrappers receive keyboard
 * focus (`tabIndex={0}`) on Chromium and WebKit, expose a named landmark
 * (`role="region"` + `aria-label` or `aria-labelledby`), and render a visible,
 * unclipped inset `:focus-visible` indicator in light, dark, and forced-colors
 * modes.
 *
 * Never place `role="region"` directly on `<ol>`/`<ul>`; use the default
 * `as="div"` wrapper around the list to preserve native list semantics.
 */
export function ScrollableRegion({
  as = "div",
  label,
  labelledBy,
  className,
  children,
  ...rest
}: ScrollableRegionProps) {
  const Tag = as;
  const mergedClassName = [
    "turq-scrollable-region",
    "focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Tag
      {...rest}
      role="region"
      tabIndex={0}
      aria-label={label}
      aria-labelledby={labelledBy}
      className={mergedClassName}
    >
      {children}
    </Tag>
  );
}
