"use client";

import type { xdr } from "@stellar/stellar-sdk";
import {
  formatActionableErrorDetail,
  type ActionableErrorDetail,
} from "@turq/wallet-core/api-client";
import type { SignedOffchainMessageResult } from "@turq/wallet-core/crypto/worker-protocol";
import type { QrMatrix } from "@turq/wallet-core/qr";
import type {
  InspectSorobanAuthPreimageResult,
  InspectSorobanTransactionResult,
  InspectSorobanTxAuthResult,
} from "@turq/wallet-core/stellar-xdr";
import {
  ACCOUNT_MENU_SR_LABEL,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_LAB_TESTNET_IMPORT_URL,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  formatAddressPillActionText,
  formatAddressPillLabel,
  formatFriendlyAmount,
  formatStroopsExact,
  formatStroopsToUnits7,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  orderedWalletBalances,
  parseUnits7ToStroops,
  parseUserAmountToStroops,
  stellarExpertAccountUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
  stellarLabTxUrl,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";
import { enqueueToast, removeToast } from "@turq/wallet-core/toast-queue";
import { createHealthLoader } from "@turq/wallet-core/health-loader";
import {
  createSseRefreshScheduler,
  createWalletDataRefresher,
  type WalletDataRefreshOptions,
  type WalletDataRefreshResult,
  type WalletRefreshSource,
} from "@turq/wallet-core/wallet-refresh";
import React, { createContext, useContext, useMemo } from "react";
import type {
  AccountInfoResponse,
  AdminProofHeaders,
  ApprovalItemResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  ApprovalStatus,
  ApprovalSummary,
  ApprovePairingInput,
  ApprovePairingResponse,
  BalanceEntry,
  ClassicAuditReport,
  ConnectedSiteRecord,
  CreateTokenInput,
  CreateTokenResponse,
  DappEntry,
  DeployAccountResponse,
  FundAccountResponse,
  HealthResponse,
  OnboardingDraft,
  PairingSessionPublic,
  PublicWalletIdentity,
  RiskFlag,
  RuntimeEndpointConfig,
  ScopedTokenSummary,
  SponsorTxResponse,
  ToastMessage,
  VaultStatusSnapshot,
  WalletActivityItem,
  WalletSurface,
} from "../types";

export interface PlatformLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
}

export interface PlatformImageProps {
  src: string;
  alt: string;
  width: number;
  height: number;
  preload?: boolean;
  className?: string;
  "data-testid"?: string;
}

export interface PlatformNavigationAdapter {
  pathname: string;
  searchParams: { get(name: string): string | null };
  fullPath: string;
  params: Record<string, string | undefined>;
  push: (href: string) => void;
  replace: (href: string) => void;
  Link: React.ComponentType<PlatformLinkProps>;
  approvalHref: (approvalId: string) => string;
  pairingHref: (pairingId: string, code?: string) => string;
}

export interface PlatformSurfaceAdapter {
  surface: WalletSurface;
  isCompact: boolean;
}

export interface PlatformAssetAdapter {
  resolveAssetUrl: (path: string) => string;
  Image: React.ComponentType<PlatformImageProps>;
}

export interface PlatformExtensionAdapter {
  endpoints?: {
    load: () => Promise<RuntimeEndpointConfig>;
    save: (next: Partial<RuntimeEndpointConfig>) => Promise<RuntimeEndpointConfig>;
    getCached: () => RuntimeEndpointConfig;
    subscribeChanged: (listener: (next: RuntimeEndpointConfig) => void) => () => void;
    defaults: {
      prodApiUrl: string;
      localApiUrl: string;
      testnetRpcUrl: string;
    };
  };
  session?: {
    subscribeEvents: (handlers: { onLocked: () => void; onChanged: () => void }) => () => void;
  };
  badge?: {
    syncCount: (pendingApprovalsCount?: number) => Promise<void>;
  };
  onboardingDraft?: {
    read: () => Promise<OnboardingDraft | null>;
    save: (draft: OnboardingDraft) => Promise<void>;
    clear: () => Promise<void>;
  };
  connectedSites?: {
    list: () => Promise<ConnectedSiteRecord[]>;
    disconnect: (origin: string) => Promise<ConnectedSiteRecord[]>;
    disconnectAll: () => Promise<void>;
  };
  openFullTab?: (routePath?: string) => Promise<void>;
  canOpenSidePanel?: () => boolean;
}

export type AdminSignFn = (
  method: string,
  path: string,
  body: string,
) => Promise<AdminProofHeaders>;

export interface PlatformApiClient {
  getHealth: (
    baseUrl?: string,
    options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
  ) => Promise<HealthResponse>;
  deployAccount: (mlDsaPublicKeyHex: string) => Promise<DeployAccountResponse>;
  fundAccount: (cAddress: string) => Promise<FundAccountResponse>;
  getAccount: (cAddress: string, signal?: AbortSignal) => Promise<AccountInfoResponse>;
  listAccountActivity: (
    cAddress: string,
    limit?: number,
    signal?: AbortSignal,
  ) => Promise<WalletActivityItem[]>;
  sponsorTx: (signedTxXdr: string) => Promise<SponsorTxResponse>;
  auditClassicAccount: (gAddress: string, signal?: AbortSignal) => Promise<ClassicAuditReport>;
  listDapps: (category?: string, signal?: AbortSignal) => Promise<DappEntry[]>;
  listTokens: (
    cAddress: string,
    signAdmin: AdminSignFn,
    signal?: AbortSignal,
  ) => Promise<ScopedTokenSummary[]>;
  createScopedToken: (
    input: CreateTokenInput,
    signAdmin: AdminSignFn,
  ) => Promise<CreateTokenResponse>;
  revokeToken: (
    tokenId: string,
    signAdmin: AdminSignFn,
  ) => Promise<{ token_id: string; revoked: boolean; cancelled_approvals: number }>;
  listApprovals: (
    cAddress: string,
    signAdmin: AdminSignFn,
    status?: string,
    signal?: AbortSignal,
  ) => Promise<ApprovalSummary[]>;
  getApprovalItem: (
    approvalId: string,
    signAdmin: AdminSignFn,
    signal?: AbortSignal,
  ) => Promise<ApprovalItemResponse>;
  submitApproval: (
    approvalId: string,
    signedTxXdr: string,
  ) => Promise<{ approval: ApprovalRecord; stellar_lab_url: string }>;
  rejectApproval: (
    approvalId: string,
    reason: string | undefined,
    signAdmin: AdminSignFn,
  ) => Promise<ApprovalRecord>;
  freezeWallet: (
    cAddress: string,
    isFrozen: boolean,
    txHash: string | undefined,
    signAdmin: AdminSignFn,
  ) => Promise<{ c_address: string; is_frozen: boolean; cancelled_approvals: number }>;
  getPairingSession: (pairingId: string, signal?: AbortSignal) => Promise<PairingSessionPublic>;
  approvePairing: (
    pairingId: string,
    input: ApprovePairingInput,
    signAdmin: AdminSignFn,
  ) => Promise<ApprovePairingResponse>;
  rejectPairing: (
    pairingId: string,
    reason: string | undefined,
    signAdmin: AdminSignFn,
  ) => Promise<PairingSessionPublic>;
  subscribeApprovalStream: (
    cAddress: string,
    signAdmin: AdminSignFn,
    onEvent: (event: ApprovalSseEvent) => void,
    onError?: () => void,
    onReconnect?: () => void,
  ) => () => void;
}

export interface PlatformCryptoWorker {
  onAutoLock: (listener: (snapshot: VaultStatusSnapshot) => void) => () => void;
  getStatus: () => Promise<VaultStatusSnapshot>;
  generateMnemonic: () => Promise<string>;
  validateMnemonic: (mnemonicPhrase: string) => Promise<boolean>;
  previewIdentity: (
    mnemonicPhrase: string,
    factoryCAddress: string,
    networkPassphrase: string,
  ) => Promise<PublicWalletIdentity>;
  createOrImportVault: (params: {
    mnemonicPhrase: string;
    passphrase: string;
    factoryCAddress: string;
    networkPassphrase: string;
  }) => Promise<VaultStatusSnapshot>;
  rekeyVault: (mnemonicPhrase: string, passphrase?: string) => Promise<VaultStatusSnapshot>;
  unlockVault: (passphrase: string) => Promise<VaultStatusSnapshot>;
  lockVault: () => Promise<VaultStatusSnapshot>;
  setAutoLockMinutes: (minutes: number) => Promise<VaultStatusSnapshot>;
  rebindFactory: (
    factoryCAddress: string,
    networkPassphrase: string,
  ) => Promise<VaultStatusSnapshot>;
  exportMnemonic: (passphrase: string) => Promise<string>;
  wipeVault: () => Promise<VaultStatusSnapshot>;
  signSorobanAuth: (signaturePayloadHex: string) => Promise<string>;
  signOffchainMessage: (
    domain: string,
    message: string,
    timestamp?: number,
  ) => Promise<SignedOffchainMessageResult>;
  signAdminProof: (
    method: string,
    pathAndQuery: string,
    rawBody?: string,
  ) => Promise<AdminProofHeaders>;
}

export interface PlatformTwoPassPreviewResult {
  recordingTxXdr: string;
  enforcingTxXdr: string;
  minResourceFeeStroops: string;
  latestLedger: number;
  expirationLedger: number;
  returnValue: unknown;
}

export interface PlatformRecordingSimulationResult {
  assembledXdrB64: string;
  latestLedger: number;
  expirationLedger: number;
  minResourceFeeStroops: string;
  returnValue: unknown;
}

export interface PlatformStellarXdr {
  deriveBootstrapFactoryId: (deployerGAddress: string, networkPassphrase?: string) => string;
  encodeTypedScVal: (argType: string, rawValue: unknown) => xdr.ScVal;
  runRecordingSimulation: (params: {
    rpcUrl: string;
    sourceGAddress: string;
    contractId: string;
    method: string;
    args: xdr.ScVal[];
    networkPassphrase: string;
    timeoutSeconds?: number;
  }) => Promise<PlatformRecordingSimulationResult>;
  signAndEnforceEnvelope: (params: {
    rpcUrl: string;
    assembledXdrB64: string;
    walletCAddress: string;
    networkPassphrase: string;
    expirationLedger: number;
    signPayloadHex: (payloadHex: string) => Promise<string>;
  }) => Promise<PlatformTwoPassPreviewResult>;
  resolveExpirationLedger: (
    rpcUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<number>;
  buildClassicMigrationXdrAndCli: (params: {
    fromGAddress: string;
    toCAddress: string;
    sacAddress: string;
    amountStroops: bigint;
    sequence?: string;
    networkPassphrase?: string;
  }) => { unsignedXdrB64: string; cliCommand: string };
  inspectSorobanTransactionAuthXdr: (
    unsignedXdrB64: string,
    options?: {
      walletCAddress?: string | null;
      networkPassphrase?: string;
      expectedNetworkPassphrase?: string;
    },
  ) => InspectSorobanTxAuthResult;
  inspectSorobanAuthPreimageXdr: (
    preimageB64: string,
    options?: {
      walletCAddress?: string | null;
      expectedNetworkPassphrase?: string;
    },
  ) => InspectSorobanAuthPreimageResult;
  inspectSorobanTransactionEnvelopeXdr: (
    unsignedXdrB64: string,
    options?: {
      walletCAddress?: string | null;
      networkPassphrase?: string | null;
      expectedNetworkPassphrase?: string;
    },
  ) => InspectSorobanTransactionResult;
}

export interface PlatformStroopsHelpers {
  NATIVE_XLM_SAC_TESTNET: string;
  USDC_ISSUER_TESTNET: string;
  STELLAR_TESTNET_PASSPHRASE: string;
  STELLAR_LAB_TESTNET_IMPORT_URL: string;
  parseUnits7ToStroops: (input: string, allowZero?: boolean) => bigint;
  parseUserAmountToStroops: (input: string, allowZero?: boolean) => bigint;
  formatStroopsToUnits7: (stroops: string | bigint) => string;
  formatStroopsExact: (stroops: string | bigint) => string;
  formatFriendlyAmount: (stroops: string | bigint) => string;
  friendlyAssetMeta: (
    sacAddress: string,
    fallbackLabel?: string,
  ) => { symbol: string; name: string };
  friendlyApprovalStatus: (status: ApprovalStatus) => string;
  friendlyRiskMeta: (flag: RiskFlag) => { title: string; description: string };
  orderedWalletBalances: (balances: BalanceEntry[]) => BalanceEntry[];
  truncateStrKey: (str: string, head?: number, tail?: number) => string;
  ACCOUNT_MENU_SR_LABEL: string;
  formatAddressPillLabel: (address: string) => string;
  formatAddressPillActionText: (labelPrefix?: string) => string;
  isValidCAddress: (addr: string) => boolean;
  isValidGAddress: (addr: string) => boolean;
  isValidRecipientAddress: (addr: string) => boolean;
  stellarLabTxUrl: (txHash: string) => string;
  stellarExpertTxUrl: (txHash: string) => string;
  stellarExpertContractUrl: (contractId: string) => string;
  stellarExpertAccountUrl: (gAddress: string) => string;
}

export interface PlatformServicesAdapter {
  api: PlatformApiClient;
  formatActionableError: (err: unknown) => string;
  formatActionableErrorDetail?: (err: unknown) => ActionableErrorDetail;
  isApiError: (err: unknown) => err is { message: string; status: number; code?: string };
  cryptoWorker: PlatformCryptoWorker;
  loadStellarXdr: () => Promise<PlatformStellarXdr>;
  runtime: {
    getStellarRpcUrl: () => string;
    getTurqApiBaseUrl: () => string;
    getWebAppUrl: () => string;
  };
  qr: {
    generateQrMatrix: (text: string) => Promise<QrMatrix>;
  };
  stroops: PlatformStroopsHelpers;
  toastQueue: {
    enqueueToast: (
      queue: ToastMessage[],
      next: Omit<ToastMessage, "durationMs"> & { durationMs?: number },
    ) => ToastMessage[];
    removeToast: (queue: ToastMessage[], id: string) => ToastMessage[];
  };
  walletRefresh: {
    createHealthLoader: (deps: {
      getHealth: (
        baseUrl?: string,
        options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
      ) => Promise<HealthResponse>;
      getBaseUrl?: () => string | undefined;
      onHealth?: (health: HealthResponse, normalizedBaseUrl: string) => void;
      cacheTtlMs?: number;
      now?: () => number;
    }) => {
      ensureHealth: (
        baseUrl?: string,
        options?: { priority?: "high" | "low" | "auto" },
      ) => Promise<HealthResponse>;
      refreshHealth: (
        baseUrl?: string,
        options?: { priority?: "high" | "low" | "auto" },
      ) => Promise<HealthResponse>;
      cancel: (baseUrl?: string) => void;
    };
    createWalletDataRefresher: (deps: {
      getAccount: (cAddress: string, signal?: AbortSignal) => Promise<AccountInfoResponse>;
      listApprovals: (
        cAddress: string,
        status?: string,
        signal?: AbortSignal,
      ) => Promise<ApprovalSummary[]>;
      listAccountActivity: (
        cAddress: string,
        limit?: number,
        signal?: AbortSignal,
      ) => Promise<WalletActivityItem[]>;
      onAccount: (account: AccountInfoResponse) => void;
      onApprovals: (approvals: ApprovalSummary[]) => void;
      onActivity: (activity: WalletActivityItem[]) => void;
      onStart?: (source: WalletRefreshSource) => void;
      onSettled?: (result: WalletDataRefreshResult) => void;
    }) => {
      refresh: (
        cAddress: string,
        options?: WalletDataRefreshOptions,
      ) => Promise<WalletDataRefreshResult>;
      cancel: () => void;
    };
    createSseRefreshScheduler: (options: {
      onRefresh: () => void | Promise<unknown>;
      debounceMs?: number;
    }) => {
      schedule: () => void;
      dispose: () => void;
    };
  };
}

export interface PlatformServicesContextValue {
  surface: PlatformSurfaceAdapter;
  assets: PlatformAssetAdapter;
  extension?: PlatformExtensionAdapter;
  services: PlatformServicesAdapter;
}

export interface DefaultPlatformServicesDeps {
  api: PlatformApiClient;
  formatActionableError: PlatformServicesAdapter["formatActionableError"];
  formatActionableErrorDetail?: PlatformServicesAdapter["formatActionableErrorDetail"];
  isApiError: PlatformServicesAdapter["isApiError"];
  cryptoWorker: PlatformCryptoWorker;
  runtime: PlatformServicesAdapter["runtime"];
  loadStellarXdr?: PlatformServicesAdapter["loadStellarXdr"];
  qr?: PlatformServicesAdapter["qr"];
  stroops?: PlatformStroopsHelpers;
  toastQueue?: PlatformServicesAdapter["toastQueue"];
  walletRefresh?: PlatformServicesAdapter["walletRefresh"];
}

const DEFAULT_STROOPS_HELPERS: PlatformStroopsHelpers = {
  NATIVE_XLM_SAC_TESTNET,
  USDC_ISSUER_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  STELLAR_LAB_TESTNET_IMPORT_URL,
  parseUnits7ToStroops,
  parseUserAmountToStroops,
  formatStroopsToUnits7,
  formatStroopsExact,
  formatFriendlyAmount,
  friendlyAssetMeta,
  friendlyApprovalStatus,
  friendlyRiskMeta,
  orderedWalletBalances,
  truncateStrKey,
  ACCOUNT_MENU_SR_LABEL,
  formatAddressPillLabel,
  formatAddressPillActionText,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  stellarLabTxUrl,
  stellarExpertTxUrl,
  stellarExpertContractUrl,
  stellarExpertAccountUrl,
};

const DEFAULT_QR_SERVICE: PlatformServicesAdapter["qr"] = {
  generateQrMatrix: async (text: string) => {
    const { generateQrMatrix } = await import("@turq/wallet-core/qr");
    return generateQrMatrix(text);
  },
};

const DEFAULT_TOAST_QUEUE_SERVICE: PlatformServicesAdapter["toastQueue"] = {
  enqueueToast,
  removeToast,
};

const DEFAULT_WALLET_REFRESH_SERVICE: PlatformServicesAdapter["walletRefresh"] = {
  createHealthLoader,
  createWalletDataRefresher,
  createSseRefreshScheduler,
};

export function createDefaultPlatformServices(
  deps: DefaultPlatformServicesDeps,
): PlatformServicesAdapter {
  return {
    api: deps.api,
    formatActionableError: deps.formatActionableError,
    formatActionableErrorDetail: deps.formatActionableErrorDetail ?? formatActionableErrorDetail,
    isApiError: deps.isApiError,
    cryptoWorker: deps.cryptoWorker,
    loadStellarXdr: deps.loadStellarXdr ?? (() => import("@turq/wallet-core/stellar-xdr")),
    runtime: deps.runtime,
    qr: deps.qr ?? DEFAULT_QR_SERVICE,
    stroops: deps.stroops ?? DEFAULT_STROOPS_HELPERS,
    toastQueue: deps.toastQueue ?? DEFAULT_TOAST_QUEUE_SERVICE,
    walletRefresh: deps.walletRefresh ?? DEFAULT_WALLET_REFRESH_SERVICE,
  };
}

export interface PlatformAdapter extends PlatformServicesContextValue {
  navigation: PlatformNavigationAdapter;
}

export const PlatformServicesContext = createContext<PlatformServicesContextValue | null>(null);
export const PlatformNavigationContext = createContext<PlatformNavigationAdapter | null>(null);

export function PlatformAdapterProvider({
  adapter,
  children,
}: {
  adapter: PlatformAdapter;
  children?: React.ReactNode;
}) {
  const { navigation, surface, assets, extension, services } = adapter;
  const servicesValue = useMemo<PlatformServicesContextValue>(
    () => ({
      surface,
      assets,
      extension,
      services,
    }),
    [surface, assets, extension, services],
  );

  return (
    <PlatformServicesContext value={servicesValue}>
      <PlatformNavigationContext value={navigation}>{children}</PlatformNavigationContext>
    </PlatformServicesContext>
  );
}

export function useOptionalPlatformServices(): PlatformServicesContextValue | null {
  return useContext(PlatformServicesContext);
}

export function usePlatformServices(): PlatformServicesContextValue {
  const ctx = useContext(PlatformServicesContext);
  if (!ctx) {
    throw new Error("usePlatformServices must be used inside <PlatformAdapterProvider>");
  }
  return ctx;
}

export function useOptionalPlatformNavigation(): PlatformNavigationAdapter | null {
  return useContext(PlatformNavigationContext);
}

export function usePlatformNavigation(): PlatformNavigationAdapter {
  const ctx = useContext(PlatformNavigationContext);
  if (!ctx) {
    throw new Error("usePlatformNavigation must be used inside <PlatformAdapterProvider>");
  }
  return ctx;
}
