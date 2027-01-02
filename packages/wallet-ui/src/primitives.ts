"use client";

export { AccessibleDialog, type AccessibleDialogProps } from "./components/accessible-dialog";
export {
  ACTION_RETRY_BANNER_BASE_CLASS,
  ActionRetryBanner,
  type ActionRetryBannerProps,
} from "./components/action-retry-banner";
export {
  BrandLogoPicture,
  resolveBrandLogoPictureSources,
  type BrandLogoPictureProps,
  type BrandLogoPictureSources,
} from "./components/brand-logo-picture";
export {
  COMPACT_TEXT_LINK_CLASS,
  CompactCheckbox,
  CompactIconButton,
  CompactTextButton,
  CompactTextLink,
  compactTextLinkClassName,
  type CompactCheckboxProps,
} from "./components/compact-target";
export {
  CopyButton,
  type CopyButtonLiveStatus,
  type CopyButtonProps,
} from "./components/copy-button";
export {
  FLUID_BUTTON_BASE_CLASS,
  FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES,
  FLUID_BUTTON_SIZE_CLASSES,
  fluidButtonClassName,
  fluidButtonSizeClassName,
  type FluidButtonResponsiveSize,
  type FluidButtonSize,
} from "./components/fluid-button";
export {
  FocusRecoveryBoundary,
  type FocusRecoveryBoundaryProps,
} from "./components/focus-recovery-boundary";
export { ScrollableRegion, type ScrollableRegionProps } from "./components/scrollable-region";
export {
  SEGMENTED_ITEM_ACTIVE_CLASS,
  SEGMENTED_ITEM_BASE_CLASS,
  SEGMENTED_ITEM_INACTIVE_CLASS,
  SEGMENTED_RADIO_ITEM_CLASS,
  SEGMENTED_TRACK_BASE_CLASS,
  SEGMENTED_TRACK_DEFAULT_LAYOUT_CLASS,
  SegmentedControl,
  segmentedItemClassName,
  segmentedTrackClassName,
  type SegmentedControlNavProps,
  type SegmentedControlProps,
  type SegmentedControlRadioProps,
  type SegmentedControlTabsProps,
  type SegmentedControlToggleProps,
  type SegmentedNavItem,
  type SegmentedNavLinkProps,
  type SegmentedRadioItem,
  type SegmentedTabItem,
  type SegmentedToggleItem,
} from "./components/segmented-control";
export { SkipLink, type SkipLinkProps } from "./components/skip-link";
export {
  StatusBanner,
  type StatusBannerProps,
  type StatusBannerTone,
} from "./components/status-banner";
export {
  InlineErrorStatus,
  StatusMessage,
  type InlineErrorStatusProps,
  type StatusMessageFocusTarget,
  type StatusMessagePoliteness,
  type StatusMessageProps,
} from "./components/status-message";
export {
  TESTNET_BADGE_DESCRIPTION,
  TESTNET_BADGE_TITLE,
  TestnetBadge,
  type TestnetBadgeProps,
  type TestnetBadgeTone,
} from "./components/testnet-badge";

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

export {
  useFocusTransition,
  type FocusTransitionKey,
  type FocusTransitionTarget,
  type UseFocusTransitionOptions,
  type UseFocusTransitionResult,
} from "./lib/use-focus-transition";

export { NON_PROSE_INPUT_PROPS } from "./lib/non-prose-input";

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

export {
  DEFAULT_COPY_RESET_MS,
  useCopyToClipboard,
  type CopyStatus,
  type UseCopyToClipboardOptions,
  type UseCopyToClipboardResult,
} from "./lib/use-copy-to-clipboard";
