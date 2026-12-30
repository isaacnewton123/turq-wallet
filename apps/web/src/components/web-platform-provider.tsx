"use client";

import {
  PlatformAdapterProvider,
  createDefaultPlatformServices,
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
import { getStellarRpcUrl, getTurqApiBaseUrl } from "@/lib/runtime-config";

function WebLink({ href, ...rest }: PlatformLinkProps) {
  return <NextLink href={href} {...rest} />;
}

function WebImage({
  src,
  alt,
  width,
  height,
  preload,
  className,
  "data-testid": testId,
}: PlatformImageProps) {
  return (
    <NextImage
      src={src}
      alt={alt}
      width={width}
      height={height}
      preload={preload}
      className={className}
      data-testid={testId}
    />
  );
}

const WEB_SERVICES: PlatformAdapter["services"] = createDefaultPlatformServices({
  api: turqApi,
  formatActionableError,
  isApiError: (err): err is ApiError => err instanceof ApiError,
  cryptoWorker,
  runtime: {
    getStellarRpcUrl,
    getTurqApiBaseUrl,
    getWebAppUrl: () =>
      typeof window !== "undefined" ? window.location.origin : "https://app.turqwallet.xyz",
  },
  agentPrompt: {
    buildOneLineAgentPrompt,
  },
});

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
