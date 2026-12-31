"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { findFirstFocusableElement } from "./dialog-focus";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface NearestContainerScrollIntoViewOptions extends ScrollIntoViewOptions {
  container?: "all" | "nearest";
}

function scrollTabIntoView(el: HTMLButtonElement | null | undefined): void {
  if (!el || typeof el.scrollIntoView !== "function") return;
  const options: NearestContainerScrollIntoViewOptions = {
    block: "nearest",
    inline: "nearest",
    container: "nearest",
  };
  el.scrollIntoView(options);
}

function syncPanelDomAttributes(
  el: HTMLElement,
  isActive: boolean,
  untilFound: boolean,
  hasFocusableContent?: boolean,
): void {
  if (isActive) {
    el.removeAttribute("hidden");
    const hasFocusable =
      hasFocusableContent !== undefined
        ? hasFocusableContent
        : findFirstFocusableElement(el) !== null;
    if (hasFocusable) {
      el.removeAttribute("tabindex");
    } else {
      el.setAttribute("tabindex", "0");
    }
    return;
  }

  el.setAttribute("hidden", untilFound ? "until-found" : "");
  el.removeAttribute("tabindex");
}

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
  const safeIndex = currentIndex >= 0 && currentIndex < itemCount ? currentIndex : 0;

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
  onFocus: (event: FocusEvent<HTMLButtonElement>) => void;
}

export interface TabPanelPropsOptions {
  /**
   * Whether the panel currently contains focusable interactive controls.
   * When `true`, `tabIndex` is omitted so Tab moves directly to the first control.
   * When `false`, `tabIndex: 0` is applied while the panel is active.
   * When omitted, the mounted panel DOM is inspected via `findFirstFocusableElement`.
   */
  hasFocusableContent?: boolean;
  /**
   * Whether an inactive panel should use `hidden="until-found"` (default: `true`)
   * or plain boolean `hidden` (`false`, e.g. for transient sensitive credentials).
   */
  untilFound?: boolean;
}

export interface RovingTabPanelProps {
  id: string;
  role: "tabpanel";
  "aria-labelledby": string;
  tabIndex?: 0;
  hidden?: boolean;
  ref: (el: HTMLElement | null) => void;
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
  const panelRefs = useRef<Partial<Record<T, HTMLElement | null>>>({});
  const panelCleanupRefs = useRef<Partial<Record<T, () => void>>>({});
  const panelConfigRefs = useRef<
    Partial<Record<T, { untilFound: boolean; hasFocusableContent?: boolean }>>
  >({});
  const onChangeRef = useRef(onChange);

  const activeItem = items.includes(value) ? value : items[0];
  const prevActiveItemRef = useRef<T | undefined>(activeItem);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (prevActiveItemRef.current !== activeItem) {
      prevActiveItemRef.current = activeItem;
      if (activeItem !== undefined) {
        scrollTabIntoView(tabRefs.current[activeItem]);
      }
    }
  }, [activeItem]);

  useIsomorphicLayoutEffect(() => {
    for (const item of items) {
      const panel = panelRefs.current[item];
      if (!panel) continue;
      const config = panelConfigRefs.current[item];
      syncPanelDomAttributes(
        panel,
        activeItem === item,
        config?.untilFound ?? true,
        config?.hasFocusableContent,
      );
    }
  }, [activeItem, items]);

  useEffect(() => {
    const cleanups = panelCleanupRefs.current;
    return () => {
      for (const key of Object.keys(cleanups) as T[]) {
        cleanups[key]?.();
        delete cleanups[key];
      }
    };
  }, []);

  const focusTab = useCallback((item: T) => {
    const tab = tabRefs.current[item];
    if (!tab) return;
    tab.focus();
    scrollTabIntoView(tab);
  }, []);

  const getTabId = useCallback((item: T) => buildTabId(baseId, item), [baseId]);

  const getPanelId = useCallback((item: T) => buildTabPanelId(baseId, item), [baseId]);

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
        onFocus: (event) => {
          scrollTabIntoView(event.currentTarget);
        },
      };
    },
    [activeItem, baseId, focusTab, items, onChange],
  );

  const getTabPanelProps = useCallback(
    (item: T, options?: TabPanelPropsOptions): RovingTabPanelProps => {
      const selected = activeItem === item;
      const untilFound = options?.untilFound ?? true;
      const hasFocusableContent = options?.hasFocusableContent;
      const props: RovingTabPanelProps = {
        id: buildTabPanelId(baseId, item),
        role: "tabpanel",
        "aria-labelledby": buildTabId(baseId, item),
        ref: (el) => {
          const prevCleanup = panelCleanupRefs.current[item];
          if (prevCleanup) {
            prevCleanup();
            delete panelCleanupRefs.current[item];
          }
          panelRefs.current[item] = el;
          if (!el) {
            delete panelConfigRefs.current[item];
            return;
          }
          panelConfigRefs.current[item] = { untilFound, hasFocusableContent };
          syncPanelDomAttributes(el, selected, untilFound, hasFocusableContent);
          const onBeforeMatch = () => {
            onChangeRef.current(item);
          };
          el.addEventListener("beforematch", onBeforeMatch);
          panelCleanupRefs.current[item] = () => {
            el.removeEventListener("beforematch", onBeforeMatch);
          };
        },
      };

      if (selected) {
        if (hasFocusableContent !== true) {
          props.tabIndex = 0;
        }
      } else {
        props.hidden = true;
      }

      return props;
    },
    [activeItem, baseId],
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
