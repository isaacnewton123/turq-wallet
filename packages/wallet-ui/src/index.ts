"use client";

export {
  PlatformAdapterProvider,
  PlatformNavigationContext,
  PlatformServicesContext,
  createDefaultPlatformServices,
  useOptionalPlatformNavigation,
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  type DefaultPlatformServicesDeps,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformAssetAdapter,
  type PlatformCryptoWorker,
  type PlatformExtensionAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type PlatformNavigationAdapter,
  type PlatformRecordingSimulationResult,
  type PlatformServicesAdapter,
  type PlatformServicesContextValue,
  type PlatformStellarXdr,
  type PlatformStroopsHelpers,
  type PlatformSurfaceAdapter,
  type PlatformTwoPassPreviewResult,
} from "./context/platform-adapter";

export {
  LiveAnnouncerContext,
  LiveAnnouncerProvider,
  QUEUE_ANNOUNCE_DELAY_MS,
  REPEAT_ANNOUNCE_DELAY_MS,
  createLiveAnnouncer,
  useLiveAnnouncer,
  useOptionalLiveAnnouncer,
  type AriaNotifyFn,
  type AriaNotifyOptions,
  type AriaNotifyPriority,
  type CreateLiveAnnouncerOptions,
  type LiveAnnouncer,
  type LiveAnnouncerContextValue,
  type LiveAnnouncerProviderProps,
  type LiveRegionNode,
  type LiveRegionPoliteness,
  type LiveRegionTargets,
} from "./context/live-announcer";

export {
  INITIAL_RESOURCE_STATUS,
  WalletActionsContext,
  WalletAuthContext,
  WalletDataContext,
  WalletProvider,
  WalletUiContext,
  getApprovalDefaults,
  useWalletActions,
  useWalletAuth,
  useWalletData,
  useWalletUi,
  type ApprovalModalTarget,
  type ResourceStatus,
  type UserApprovalInput,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
  type WalletUiContextValue,
} from "./context/wallet-context";

export { AccessibleDialog, type AccessibleDialogProps } from "./components/accessible-dialog";
export { AccountMenu } from "./components/account-menu";
export {
  ACTION_RETRY_BANNER_BASE_CLASS,
  ActionRetryBanner,
  type ActionRetryBannerProps,
} from "./components/action-retry-banner";
export {
  AddressPill,
  type AddressPillPanelPlacement,
  type AddressPillProps,
} from "./components/address-pill";
export {
  AgentPolicyFields,
  type AgentPolicyDensity,
  type AgentPolicyFieldsProps,
  type AgentPolicySectionOrder,
} from "./components/agent-policy-fields";
export { AgentSetupCard, type AgentSetupCardProps } from "./components/agent-setup-card";
export {
  ApprovalReviewShell,
  useApprovalSimulation,
  type ApprovalReviewModel,
  type ApprovalReviewShellProps,
  type ApprovalShellActions,
  type ApprovalShellErrorBox,
  type ApprovalShellStatusMessage,
  type ApprovalSimulationState,
  type ApprovalTerminalState,
} from "./components/approval-review-shell";
export {
  AssistantPolicySummary,
  type AssistantPolicySummaryProps,
} from "./components/assistant-policy-summary";
export {
  BrandLogo,
  BrandLogoPicture,
  resolveBrandLogoPictureSources,
  type BrandLogoPictureProps,
  type BrandLogoPictureSources,
} from "./components/brand-logo";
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
  DappApprovalReview,
  executeDappApproval,
  getDappReviewCopy,
  useDappRequestInspection,
  type DappApprovalRequest,
  type DappApprovalReviewProps,
  type DappRequestInspection,
  type DappReviewCopy,
  type ExecuteDappApprovalParams,
} from "./components/dapp-approval-review";
export {
  FieldsetGroup,
  FormField,
  focusFirstInvalidField,
  useFormErrors,
  type FieldErrors,
  type FieldsetGroupProps,
  type FormFieldControlProps,
  type FormFieldProps,
} from "./components/form-field";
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
export {
  FullPauseApprovalView,
  FullReviewGateScaffold,
  FullReviewScaffold,
  FullTxApprovalView,
  type FullReviewGateScaffoldProps,
} from "./components/full-approval-screen";
export { InspectableAddress, type InspectableAddressProps } from "./components/inspectable-address";
export { KeyRotationModal, type KeyRotationModalProps } from "./components/key-rotation-modal";
export { OnboardingStudio } from "./components/onboarding-studio";
export { PasswordInput, type PasswordInputProps } from "./components/password-input";
export { ReceiveModal } from "./components/receive-modal";
export {
  RecoveryPhraseGrid,
  type RecoveryPhraseGridProps,
  type RecoveryPhraseGridResponsiveMode,
} from "./components/recovery-phrase-grid";
export {
  DEFAULT_RECOVERY_PHRASE_AUTO_HIDE_SECONDS,
  RecoveryPhraseModal,
  type RecoveryPhraseModalProps,
} from "./components/recovery-phrase-modal";
export { ResetWalletModal, type ResetWalletModalProps } from "./components/reset-wallet-modal";
export {
  ReviewCard,
  ReviewErrorBox,
  ReviewInlineGateCard,
  ReviewRow,
  ReviewSummaryWell,
  ReviewTwoButtonFooter,
  ReviewWarningBox,
} from "./components/review-card";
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
  SorobanAuthReviewRows,
  SorobanTransactionReviewRows,
  SorobanTxAuthReview,
  SorobanTxAuthRiskBanners,
  UnverifiedAppSummaryNote,
  extractBundledActionsFromAuthPreimage,
  extractBundledActionsFromTransaction,
  extractBundledActionsFromTxAuth,
  formatNetworkStatus,
  summarizeContractAction,
  summarizeSorobanAuthPreimage,
  summarizeSorobanTransaction,
  summarizeSorobanTxAuth,
  type ApprovalBundledActionItem,
  type PlainLanguageSorobanSummary,
} from "./components/soroban-auth-review";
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
  TechDetails,
  TechDetailsList,
  TechDetailsRow,
  type TechDetailsListLayout,
  type TechDetailsListProps,
  type TechDetailsProps,
  type TechDetailsRowProps,
} from "./components/tech-details";
export {
  TESTNET_BADGE_DESCRIPTION,
  TESTNET_BADGE_TITLE,
  TestnetBadge,
  type TestnetBadgeProps,
  type TestnetBadgeTone,
} from "./components/testnet-badge";
export {
  ThemeToggle,
  applyColorScheme,
  getSystemTheme,
  initThemeFromStorage,
  useTurqTheme,
  type TurqTheme,
  type TurqThemePreference,
  type TurqThemeStoreOptions,
} from "./components/theme-toggle";
export {
  DARK_MEDIA_QUERY,
  DARK_THEME_COLOR,
  LIGHT_MEDIA_QUERY,
  LIGHT_THEME_COLOR,
  THEME_CHANGE_EVENT,
  THEME_COLOR_META_PAIRS,
  THEME_COLOR_SCHEME_DEFAULT,
  THEME_STORAGE_KEY,
  VIEWPORT_THEME_COLORS,
  buildThemeInitScript,
  syncColorSchemeMeta,
  syncThemeColorMeta,
  type ThemeBootstrapScriptOptions,
  type ViewportThemeColor,
} from "@turq/wallet-ui/theme-bootstrap";
export {
  ToastViewport,
  createToastLiveAnnouncer,
  formatToastAnnouncement,
} from "./components/toast-viewport";
export { TokenDetailSheet } from "./components/token-detail-sheet";
export { UnlockScreen } from "./components/unlock-screen";
export {
  WalletShell,
  type WalletShellLazyComponents,
  type WalletShellProps,
} from "./components/wallet-shell";
export { WalletTour } from "./components/wallet-tour";

export { AgentPairView } from "./components/views/agent-pair-view";
export { AgentsView } from "./components/views/agents-view";
export { ApproveDetailView } from "./components/views/approve-detail-view";
export { AuditView } from "./components/views/audit-view";
export { ExploreView } from "./components/views/explore-view";
export { PortfolioView } from "./components/views/portfolio-view";
export { SendSignView } from "./components/views/send-sign-view";
export { SettingsView } from "./components/views/settings-view";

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

export {
  ALL_SCOPES,
  DEFAULT_EMPTY_SCOPES_ERROR,
  EXPIRATION_OPTIONS,
  PER_TX_EXCEEDS_DAILY_ERROR,
  formatExpirationLabel,
  parsePairingInput,
  resolveTokenLifecycleStatus,
  toggleAgentScope,
  validateAgentPolicy,
  type AgentExpirationOption,
  type AgentPolicyField,
  type AgentScopeOption,
  type ParsedPairingInput,
  type ValidateAgentPolicyInput,
  type ValidateAgentPolicyResult,
} from "./lib/agent-policy";

export { findFirstFocusableElement, moveFocusToDialog, restoreFocus } from "./lib/dialog-focus";

export {
  useFocusTransition,
  type FocusTransitionKey,
  type FocusTransitionTarget,
  type UseFocusTransitionOptions,
  type UseFocusTransitionResult,
} from "./lib/use-focus-transition";

export { NON_PROSE_INPUT_PROPS } from "./lib/non-prose-input";

export { buildOnboardingSetupHref, validateSafeReturnTo } from "./lib/return-to";

export {
  WALLET_APP_NAME,
  WALLET_ROUTE_TITLES,
  WALLET_TITLE_TEMPLATE,
  formatWalletDocumentTitle,
  type WalletRoutePath,
} from "./lib/route-titles";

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
  DEFAULT_SCROLL_PAD_CLEARANCE_PX,
  TURQ_SCROLL_PAD_BOTTOM_VAR,
  syncStickyFooterScrollPadding,
  useStickyFooterScrollPadding,
  type SyncStickyFooterScrollPaddingOptions,
  type UseStickyFooterScrollPaddingOptions,
} from "./lib/use-scroll-padding";

export {
  DEFAULT_COPY_RESET_MS,
  useCopyToClipboard,
  type CopyStatus,
  type UseCopyToClipboardOptions,
  type UseCopyToClipboardResult,
} from "./lib/use-copy-to-clipboard";

export type * from "./types";
