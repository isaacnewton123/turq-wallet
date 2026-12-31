"use client";

import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import {
  getToggleButtonProps,
  getToggleGroupProps,
  type RovingTabProps,
} from "../lib/a11y-controls";

export const SEGMENTED_TRACK_BASE_CLASS = "items-center border border-hairline bg-well";
export const SEGMENTED_TRACK_DEFAULT_LAYOUT_CLASS = "inline-flex gap-1 rounded-full p-1";
export const SEGMENTED_TABLIST_SCROLL_CLASS = "max-w-full flex-nowrap overflow-x-auto";
export const SEGMENTED_TAB_ITEM_CLASS = "shrink-0 whitespace-nowrap";
export const SEGMENTED_ITEM_BASE_CLASS = "rounded-full border-2 transition-colors duration-150";
export const SEGMENTED_ITEM_ACTIVE_CLASS =
  "turq-segment-active border-tab-active-border bg-tab-active text-ink";
export const SEGMENTED_ITEM_INACTIVE_CLASS = "border-transparent text-muted hover:text-ink";
export const SEGMENTED_RADIO_ITEM_CLASS =
  "cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary";

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

function uniqueClasses(...parts: Array<string | false | null | undefined>): string {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const token of part.split(/\s+/)) {
      if (!token || seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
    }
  }
  return tokens.join(" ");
}

export function segmentedTrackClassName(layoutClassName?: string): string {
  return joinClasses(
    SEGMENTED_TRACK_BASE_CLASS,
    layoutClassName ?? SEGMENTED_TRACK_DEFAULT_LAYOUT_CLASS,
  );
}

export function segmentedTablistTrackClassName(layoutClassName?: string): string {
  const sanitizedLayout = (layoutClassName ?? SEGMENTED_TRACK_DEFAULT_LAYOUT_CLASS)
    .split(/\s+/)
    .filter((token) => token && token !== "flex-wrap" && token !== "flex-wrap-reverse")
    .join(" ");
  return uniqueClasses(SEGMENTED_TRACK_BASE_CLASS, sanitizedLayout, SEGMENTED_TABLIST_SCROLL_CLASS);
}

export function segmentedItemClassName(
  active: boolean,
  ...extraClasses: Array<string | false | null | undefined>
): string {
  return joinClasses(
    SEGMENTED_ITEM_BASE_CLASS,
    active ? SEGMENTED_ITEM_ACTIVE_CLASS : SEGMENTED_ITEM_INACTIVE_CLASS,
    ...extraClasses,
  );
}

export interface SegmentedNavLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  "data-tour"?: string;
  "data-testid"?: string;
}

export interface SegmentedNavItem {
  key: string;
  href: string;
  label: ReactNode;
  active: boolean;
  dataTour?: string;
  dataTestId?: string;
  className?: string;
}

export interface SegmentedTabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  active: boolean;
  tabProps: RovingTabProps;
  onSelect: () => void;
  dataTestId?: string;
  className?: string;
}

export interface SegmentedToggleItem<T extends string = string> {
  value: T;
  label: ReactNode;
  active: boolean;
  onSelect: () => void;
  dataTestId?: string;
  className?: string;
}

export interface SegmentedRadioItem<T extends string | number = string> {
  value: T;
  label: ReactNode;
  checked: boolean;
  onChange: () => void;
  inputAriaLabel?: string;
  dataTestId?: string;
  className?: string;
}

export interface SegmentedControlNavProps {
  variant: "nav";
  ariaLabel: string;
  items: readonly SegmentedNavItem[];
  LinkComponent?: ComponentType<SegmentedNavLinkProps>;
  className?: string;
  itemClassName?: string;
}

export interface SegmentedControlTabsProps<T extends string = string> {
  variant: "tabs";
  ariaLabel: string;
  items: readonly SegmentedTabItem<T>[];
  className?: string;
  itemClassName?: string;
}

export interface SegmentedControlToggleProps<T extends string = string> {
  variant: "toggle";
  ariaLabel: string;
  items: readonly SegmentedToggleItem<T>[];
  className?: string;
  itemClassName?: string;
}

export interface SegmentedControlRadioProps<T extends string | number = string> {
  variant: "radio";
  name: string;
  legend: string;
  legendClassName?: string;
  fieldsetClassName?: string;
  items: readonly SegmentedRadioItem<T>[];
  className?: string;
  itemClassName?: string;
}

export type SegmentedControlProps<
  TTab extends string = string,
  TToggle extends string = string,
  TRadio extends string | number = string,
> =
  | SegmentedControlNavProps
  | SegmentedControlTabsProps<TTab>
  | SegmentedControlToggleProps<TToggle>
  | SegmentedControlRadioProps<TRadio>;

function DefaultNavLink({ href, children, ...rest }: SegmentedNavLinkProps) {
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
}

/**
 * Shared recessed-well segmented control supporting four accessible semantics:
 * - `nav`: `<nav>` with `aria-current="page"` links
 * - `tabs`: `role="tablist"` with roving `role="tab"` buttons
 * - `toggle`: `role="group"` with `aria-pressed` toggle buttons
 * - `radio`: `<fieldset>` / `<legend>` with `sr-only` native `<input type="radio">` pills
 */
export function SegmentedControl<
  TTab extends string = string,
  TToggle extends string = string,
  TRadio extends string | number = string,
>(props: SegmentedControlProps<TTab, TToggle, TRadio>) {
  const trackClass = segmentedTrackClassName(props.className);

  if (props.variant === "nav") {
    const LinkComp = props.LinkComponent ?? DefaultNavLink;
    return (
      <nav aria-label={props.ariaLabel} className={trackClass}>
        {props.items.map((item) => (
          <LinkComp
            key={item.key}
            href={item.href}
            data-tour={item.dataTour}
            data-testid={item.dataTestId}
            aria-current={item.active ? "page" : undefined}
            className={segmentedItemClassName(item.active, props.itemClassName, item.className)}
          >
            {item.label}
          </LinkComp>
        ))}
      </nav>
    );
  }

  if (props.variant === "tabs") {
    const tablistTrackClass = segmentedTablistTrackClassName(props.className);
    return (
      <div role="tablist" aria-label={props.ariaLabel} className={tablistTrackClass}>
        {props.items.map((item) => (
          <button
            key={item.value}
            type="button"
            {...item.tabProps}
            data-testid={item.dataTestId}
            onClick={item.onSelect}
            className={segmentedItemClassName(
              item.active,
              SEGMENTED_TAB_ITEM_CLASS,
              props.itemClassName,
              item.className,
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
    );
  }

  if (props.variant === "toggle") {
    return (
      <div {...getToggleGroupProps(props.ariaLabel)} className={trackClass}>
        {props.items.map((item) => (
          <button
            key={item.value}
            type="button"
            {...getToggleButtonProps(item.active)}
            data-testid={item.dataTestId}
            onClick={item.onSelect}
            className={segmentedItemClassName(item.active, props.itemClassName, item.className)}
          >
            {item.label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <fieldset className={props.fieldsetClassName ?? "min-w-0 border-0 p-0"}>
      <legend className={props.legendClassName ?? "sr-only"}>{props.legend}</legend>
      <div className={trackClass}>
        {props.items.map((item) => (
          <label
            key={item.value}
            data-testid={item.dataTestId}
            className={segmentedItemClassName(
              item.checked,
              SEGMENTED_RADIO_ITEM_CLASS,
              props.itemClassName,
              item.className,
            )}
          >
            <input
              type="radio"
              name={props.name}
              value={item.value}
              checked={item.checked}
              aria-label={item.inputAriaLabel}
              onChange={item.onChange}
              className="sr-only"
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
