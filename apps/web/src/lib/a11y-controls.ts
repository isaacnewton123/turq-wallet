"use client";

import { useCallback, useId, useRef, type KeyboardEvent } from "react";

export type RovingKey = "ArrowLeft" | "ArrowRight" | "Home" | "End";

/**
 * Computes the next active index for a horizontal roving-tabindex group
 * (tablist, radiogroup, or toolbar) in response to ArrowLeft, ArrowRight,
 * Home, and End keys. Returns `null` when the key does not trigger movement.
 */
export function resolveRovingIndex(
  itemCount: number,
  currentIndex: number,
  key: string,
): number | null {
  if (itemCount <= 0) return null;
  const safeIndex =
    currentIndex >= 0 && currentIndex < itemCount ? currentIndex : 0;

  switch (key) {
    case "ArrowRight":
      return (safeIndex + 1) % itemCount;
    case "ArrowLeft":
      return (safeIndex - 1 + itemCount) % itemCount;
    case "Home":
      return 0;
    case "End":
      return itemCount - 1;
    default:
      return null;
  }
}

export function buildTabId(baseId: string, item: string): string {
  return `${baseId}-tab-${item}`;
}

export function buildTabPanelId(baseId: string, item: string): string {
  return `${baseId}-panel-${item}`;
}

export interface RovingKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  preventDefault: () => void;
}

export function handleRovingTabKeyDown<T extends string>(
  event: RovingKeyEventLike,
  items: readonly T[],
  currentItem: T,
  onSelect: (next: T) => void,
  focusItem?: (next: T) => void,
): T | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  const currentIndex = items.indexOf(currentItem);
  const nextIndex = resolveRovingIndex(items.length, currentIndex, event.key);
  if (nextIndex === null) return null;

  const nextItem = items[nextIndex];
  if (nextItem === undefined) return null;

  event.preventDefault();
  if (nextItem !== currentItem) {
    onSelect(nextItem);
  }
  focusItem?.(nextItem);
  return nextItem;
}

export interface UseRovingTablistOptions<T extends string> {
  items: readonly T[];
  value: T;
  onChange: (next: T) => void;
  idPrefix?: string;
}

export interface RovingTabProps {
  id: string;
  role: "tab";
  "aria-selected": boolean;
  "aria-controls": string;
  tabIndex: 0 | -1;
  ref: (el: HTMLButtonElement | null) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

export interface RovingTabPanelProps {
  id: string;
  role: "tabpanel";
  "aria-labelledby": string;
  tabIndex: 0;
}

export function useRovingTablist<T extends string>({
  items,
  value,
  onChange,
  idPrefix,
}: UseRovingTablistOptions<T>) {
  const reactId = useId();
  const baseId = idPrefix ? `${idPrefix}-${reactId}` : reactId;
  const tabRefs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});

  const activeItem = items.includes(value) ? value : items[0];

  const focusTab = useCallback((item: T) => {
    tabRefs.current[item]?.focus();
  }, []);

  const getTabId = useCallback(
    (item: T) => buildTabId(baseId, item),
    [baseId],
  );

  const getPanelId = useCallback(
    (item: T) => buildTabPanelId(baseId, item),
    [baseId],
  );

  const getTabProps = useCallback(
    (item: T): RovingTabProps => {
      const selected = activeItem === item;
      return {
        id: buildTabId(baseId, item),
        role: "tab",
        "aria-selected": selected,
        "aria-controls": buildTabPanelId(baseId, item),
        tabIndex: selected ? 0 : -1,
        ref: (el) => {
          tabRefs.current[item] = el;
        },
        onKeyDown: (event) => {
          handleRovingTabKeyDown(event, items, item, onChange, focusTab);
        },
      };
    },
    [activeItem, baseId, focusTab, items, onChange],
  );

  const getTabPanelProps = useCallback(
    (item: T): RovingTabPanelProps => ({
      id: buildTabPanelId(baseId, item),
      role: "tabpanel",
      "aria-labelledby": buildTabId(baseId, item),
      tabIndex: 0,
    }),
    [baseId],
  );

  return {
    getTabId,
    getPanelId,
    getTabProps,
    getTabPanelProps,
  };
}

export function getToggleGroupProps(label: string) {
  return {
    role: "group" as const,
    "aria-label": label,
  };
}

export function getToggleButtonProps(pressed: boolean) {
  return {
    "aria-pressed": pressed,
  };
}
