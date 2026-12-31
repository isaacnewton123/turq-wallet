"use client";

export {
  COMPACT_TEXT_LINK_CLASS,
  CompactActionLink,
  CompactCheckbox,
  CompactIconButton,
  CompactTextButton,
  CompactTextLink,
  compactTextLinkClassName,
  type CompactCheckboxProps,
} from "./components/compact-target";
export {
  ScrollableRegion,
  type ScrollableRegionElement,
  type ScrollableRegionProps,
} from "./components/scrollable-region";
export { SkipLink, type SkipLinkProps } from "./components/skip-link";
export {
  StatusBanner,
  type StatusBannerProps,
  type StatusBannerTone,
} from "./components/status-banner";

export {
  buildTabId,
  buildTabPanelId,
  getToggleButtonProps,
  getToggleGroupProps,
  handleRovingTabKeyDown,
  resolveRovingIndex,
  useRovingTablist,
  type RovingKeyEventLike,
  type RovingTabPanelProps,
  type RovingTabProps,
  type UseRovingTablistOptions,
} from "./lib/a11y-controls";

export { findFirstFocusableElement, moveFocusToDialog, restoreFocus } from "./lib/dialog-focus";

export { NON_PROSE_INPUT_PROPS, type NonProseInputProps } from "./lib/non-prose-input";

export {
  DEFAULT_POPOVER_GAP_PX,
  DEFAULT_POPOVER_VIEWPORT_PADDING_PX,
  applyFallbackPopoverPosition,
  bindPopoverFallbackPositioning,
  clearFallbackPopoverPosition,
  computeAnchoredPopoverPosition,
  hideNativePopover,
  showNativePopover,
  supportsCssAnchorPositioning,
  type AnchoredPopoverCoordinates,
  type AnchoredPopoverPositionOptions,
  type BindPopoverFallbackPositioningOptions,
  type FallbackPopoverElement,
  type FallbackTriggerElement,
  type FallbackWindowLike,
  type PopoverRectLike,
  type PopoverViewportLike,
  type ShowNativePopoverOptions,
} from "./lib/popover-position";
