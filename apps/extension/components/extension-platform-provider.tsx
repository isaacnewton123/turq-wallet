import {
  PlatformAdapterProvider,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "@turq/wallet-ui/context/platform-adapter";
import { useMemo } from "react";
import { ExtLink, useExtensionRouter } from "@/context/router-context";
import { buildOneLineAgentPrompt } from "@/lib/agent-setup-prompt";
import { ApiError, formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  canOpenSidePanel,
  clearOnboardingDraft,
  disconnectAllSites,
  disconnectSite,
  getConnectedSites,
  openExtensionSidePanel,
  openWalletInFullTab,
  readOnboardingDraft,
  saveOnboardingDraft,
  subscribeSessionEvents,
  syncBackgroundBadgeCount,
} from "@/lib/extension-bridge";
import {
  ACCOUNT_MENU_SR_LABEL,
  DEFAULT_LOCAL_API_URL,
  DEFAULT_PROD_API_URL,
  DEFAULT_TESTNET_RPC_URL,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_LAB_TESTNET_IMPORT_URL,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  formatAccountMenuLabel,
  formatAddressPillActionText,
  formatAddressPillLabel,
  formatFriendlyAmount,
  formatStroopsToUnits7,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  orderedWalletBalances,
  parseUnits7ToStroops,
  stellarExpertAccountUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
  stellarLabTxUrl,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import { enqueueToast, removeToast } from "@turq/wallet-core/toast-queue";
import type { ExtensionSurface } from "@/lib/extension-types";
import {
  getCachedEndpoints,
  getStellarRpcUrl,
  getTurqApiBaseUrl,
  getWebAppUrl,
  loadStoredEndpoints,
  saveStoredEndpoints,
  subscribeEndpointsChanged,
} from "@/lib/runtime-config";
import { createSseRefreshScheduler, createWalletDataRefresher } from "@/lib/wallet-refresh";

function ExtensionLink(props: PlatformLinkProps) {
  return <ExtLink {...props} />;
}

function ExtensionImage({
  src,
  alt,
  width,
  height,
  className,
  "data-testid": testId,
}: PlatformImageProps) {
  return (
    <img
      src={src}
      alt={alt}
      width={width}
      height={height}
      className={className}
      data-testid={testId}
    />
  );
}

const EXTENSION_SERVICES: PlatformAdapter["services"] = {
  api: turqApi,
  formatActionableError,
  isApiError: (err): err is ApiError => err instanceof ApiError,
  cryptoWorker,
  loadStellarXdr: () => import("@turq/wallet-core/stellar-xdr"),
  runtime: {
    getStellarRpcUrl,
    getTurqApiBaseUrl,
    getWebAppUrl,
  },
  qr: {
    generateQrSvg: async (text: string) => {
      const { generateQrSvg } = await import("@turq/wallet-core/qr");
      return generateQrSvg(text);
    },
  },
  agentPrompt: {
    buildOneLineAgentPrompt,
  },
  stroops: {
    NATIVE_XLM_SAC_TESTNET,
    USDC_ISSUER_TESTNET,
    STELLAR_TESTNET_PASSPHRASE,
    STELLAR_LAB_TESTNET_IMPORT_URL,
    parseUnits7ToStroops,
    formatStroopsToUnits7,
    formatFriendlyAmount,
    friendlyAssetMeta,
    friendlyApprovalStatus,
    friendlyRiskMeta,
    orderedWalletBalances,
    truncateStrKey,
    ACCOUNT_MENU_SR_LABEL,
    formatAddressPillLabel,
    formatAddressPillActionText,
    formatAccountMenuLabel,
    isValidCAddress,
    isValidGAddress,
    isValidRecipientAddress,
    stellarLabTxUrl,
    stellarExpertTxUrl,
    stellarExpertContractUrl,
    stellarExpertAccountUrl,
  },
  toastQueue: {
    enqueueToast,
    removeToast,
  },
  walletRefresh: {
    createWalletDataRefresher,
    createSseRefreshScheduler,
  },
};

const EXTENSION_ASSETS: PlatformAdapter["assets"] = {
  resolveAssetUrl: (path) => {
    if (typeof browser !== "undefined" && browser.runtime?.getURL) {
      return browser.runtime.getURL(path as Parameters<typeof browser.runtime.getURL>[0]);
    }
    return path;
  },
  Image: ExtensionImage,
};

const EXTENSION_BRIDGE: NonNullable<PlatformAdapter["extension"]> = {
  endpoints: {
    load: loadStoredEndpoints,
    save: saveStoredEndpoints,
    getCached: getCachedEndpoints,
    subscribeChanged: subscribeEndpointsChanged,
    defaults: {
      prodApiUrl: DEFAULT_PROD_API_URL,
      localApiUrl: DEFAULT_LOCAL_API_URL,
      testnetRpcUrl: DEFAULT_TESTNET_RPC_URL,
    },
  },
  session: {
    subscribeEvents: subscribeSessionEvents,
  },
  badge: {
    syncCount: syncBackgroundBadgeCount,
  },
  onboardingDraft: {
    read: readOnboardingDraft,
    save: saveOnboardingDraft,
    clear: clearOnboardingDraft,
  },
  connectedSites: {
    list: getConnectedSites,
    disconnect: disconnectSite,
    disconnectAll: disconnectAllSites,
  },
  openFullTab: openWalletInFullTab,
  canOpenSidePanel,
  openSidePanel: openExtensionSidePanel,
};

export function ExtensionPlatformProvider({
  surface,
  children,
}: {
  surface: ExtensionSurface;
  children: React.ReactNode;
}) {
  const { pathname, searchParams, fullPath, push, replace } = useExtensionRouter();

  const surfaceAdapter = useMemo<PlatformAdapter["surface"]>(
    () => ({
      surface,
      isCompact: surface === "popup" || surface === "sidepanel",
    }),
    [surface],
  );

  const navigation = useMemo<PlatformAdapter["navigation"]>(
    () => ({
      pathname,
      searchParams,
      fullPath,
      params: {},
      push,
      replace,
      Link: ExtensionLink,
      approvalHref: (approvalId: string) => `/approve?id=${encodeURIComponent(approvalId)}`,
      pairingHref: (pairingId: string, code?: string) =>
        code
          ? `/pair?id=${encodeURIComponent(pairingId)}&code=${encodeURIComponent(code)}`
          : `/pair?id=${encodeURIComponent(pairingId)}`,
    }),
    [pathname, searchParams, fullPath, push, replace],
  );

  const adapter = useMemo<PlatformAdapter>(
    () => ({
      navigation,
      surface: surfaceAdapter,
      assets: EXTENSION_ASSETS,
      extension: EXTENSION_BRIDGE,
      services: EXTENSION_SERVICES,
    }),
    [navigation, surfaceAdapter],
  );

  return <PlatformAdapterProvider adapter={adapter}>{children}</PlatformAdapterProvider>;
}
