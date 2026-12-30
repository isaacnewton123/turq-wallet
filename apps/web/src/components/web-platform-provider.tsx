"use client";

import {
  PlatformAdapterProvider,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "@turq/wallet-ui";
import NextImage from "next/image";
import NextLink from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { buildOneLineAgentPrompt } from "@/lib/agent-setup-prompt";
import { ApiError, formatActionableError, turqApi } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { generateQrSvg } from "@turq/wallet-core/qr";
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

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function isValidStellarStrKey(address: string, expectedVersionByte: number): boolean {
  const clean = address.trim();
  if (clean.length !== 56) return false;
  const decoded = new Uint8Array(35);
  let bits = 0;
  let value = 0;
  let outIdx = 0;
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) return false;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      decoded[outIdx++] = (value >>> bits) & 0xff;
    }
  }
  if (outIdx !== 35 || decoded[0] !== expectedVersionByte) return false;
  const expectedCrc = crc16Xmodem(decoded.subarray(0, 33));
  const actualCrc = decoded[33] | (decoded[34] << 8);
  return expectedCrc === actualCrc;
}

function isValidCAddress(address: string): boolean {
  return isValidStellarStrKey(address, 2 << 3);
}

function isValidGAddress(address: string): boolean {
  return isValidStellarStrKey(address, 6 << 3);
}

function isValidRecipientAddress(address: string): boolean {
  return isValidGAddress(address) || isValidCAddress(address);
}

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
    generateQrSvg,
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
