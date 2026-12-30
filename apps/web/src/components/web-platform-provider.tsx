"use client";

import {
  PlatformAdapterProvider,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "@turq/wallet-ui/context/platform-adapter";
import NextImage from "next/image";
import NextLink from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { buildOneLineAgentPrompt } from "@/lib/agent-setup-prompt";
import { ApiError, formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import {
  ACCOUNT_MENU_SR_LABEL,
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
import { getStellarRpcUrl, getTurqApiBaseUrl } from "@/lib/runtime-config";
import { createSseRefreshScheduler, createWalletDataRefresher } from "@/lib/wallet-refresh";

function WebLink({ href, ...rest }: PlatformLinkProps) {
  return <NextLink href={href} {...rest} />;
}

function WebImage({
  src,
  alt,
  width,
  height,
  priority,
  className,
  "data-testid": testId,
}: PlatformImageProps) {
  return (
    <NextImage
      src={src}
      alt={alt}
      width={width}
      height={height}
      priority={priority}
      className={className}
      data-testid={testId}
    />
  );
}

const WEB_SERVICES: PlatformAdapter["services"] = {
  api: turqApi,
  formatActionableError,
  isApiError: (err): err is ApiError => err instanceof ApiError,
  cryptoWorker,
  loadStellarXdr: () => import("@turq/wallet-core/stellar-xdr"),
  runtime: {
    getStellarRpcUrl,
    getTurqApiBaseUrl,
    getWebAppUrl: () =>
      typeof window !== "undefined" ? window.location.origin : "https://app.turqwallet.xyz",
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

const WEB_ASSETS: PlatformAdapter["assets"] = {
  resolveAssetUrl: (path) => path,
  Image: WebImage,
};

const WEB_SURFACE: PlatformAdapter["surface"] = {
  surface: "web",
  isCompact: false,
};

export function WebPlatformProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const searchParams = useSearchParams();
  const rawParams = useParams();
  const router = useRouter();

  const navigation = useMemo<PlatformAdapter["navigation"]>(() => {
    const query = searchParams.toString();
    const fullPath = query ? `${pathname}?${query}` : pathname;
    const params: Record<string, string | undefined> = {};
    if (rawParams) {
      for (const [k, v] of Object.entries(rawParams)) {
        params[k] = Array.isArray(v) ? v[0] : v;
      }
    }

    return {
      pathname,
      searchParams,
      fullPath,
      params,
      push: (href: string) => router.push(href),
      replace: (href: string) => router.replace(href),
      Link: WebLink,
      approvalHref: (approvalId: string) => `/approve/${encodeURIComponent(approvalId)}`,
      pairingHref: (pairingId: string, code?: string) =>
        code
          ? `/pair/${encodeURIComponent(pairingId)}?code=${encodeURIComponent(code)}`
          : `/pair/${encodeURIComponent(pairingId)}`,
    };
  }, [pathname, searchParams, rawParams, router]);

  const adapter = useMemo<PlatformAdapter>(
    () => ({
      navigation,
      surface: WEB_SURFACE,
      assets: WEB_ASSETS,
      services: WEB_SERVICES,
    }),
    [navigation],
  );

  return <PlatformAdapterProvider adapter={adapter}>{children}</PlatformAdapterProvider>;
}
