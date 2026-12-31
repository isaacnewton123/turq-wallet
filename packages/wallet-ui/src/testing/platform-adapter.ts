/**
 * Shared mock `PlatformAdapter` factory, domain fixtures, and render-isolation
 * harness for tests across `@turq/wallet-ui`, `apps/web`, and `apps/extension`.
 *
 * Intentionally avoids importing `vitest` or `react-dom` so it stays compatible
 * across workspace packages running different Vitest versions. All default
 * methods are plain functions; pass `vi.fn(...)` overrides where call spies are
 * needed.
 */

import {
  createSseRefreshScheduler,
  createWalletDataRefresher,
} from "@turq/wallet-core/wallet-refresh";
import React from "react";
import {
  createDefaultPlatformServices,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformAssetAdapter,
  type PlatformCryptoWorker,
  type PlatformExtensionAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
  type PlatformNavigationAdapter,
  type PlatformServicesAdapter,
  type PlatformStroopsHelpers,
  type PlatformSurfaceAdapter,
} from "../context/platform-adapter";
import type {
  AccountInfoResponse,
  AdminProofHeaders,
  ApprovalItemResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  ApprovePairingResponse,
  ClassicAuditReport,
  CreateTokenResponse,
  DeployAccountResponse,
  FundAccountResponse,
  HealthResponse,
  PairingSessionPublic,
  PublicWalletIdentity,
  SponsorTxResponse,
  VaultStatusSnapshot,
  WalletActivityItem,
} from "../types";

export const MOCK_C_ADDRESS = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
export const MOCK_FACTORY_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCTY";
export const MOCK_PUBLIC_KEY_HEX = "aa".repeat(64);
export const MOCK_RELAYER_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const MOCK_NATIVE_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const MOCK_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

export function makeIdentity(
  cAddress = MOCK_C_ADDRESS,
  overrides: Partial<PublicWalletIdentity> = {},
): PublicWalletIdentity {
  return {
    c_address: cAddress,
    public_key_hex: MOCK_PUBLIC_KEY_HEX,
    public_key_sha256_hex: "bb".repeat(32),
    deploy_salt_hex: "cc".repeat(32),
    factory_contract_id: MOCK_FACTORY_ID,
    ...overrides,
  };
}

export function makeHealth(overrides: Partial<HealthResponse> = {}): HealthResponse {
  return {
    status: "ok",
    network: "testnet",
    rpc_healthy: true,
    protocol_version: 22,
    latest_ledger: 100,
    relayer_address: MOCK_RELAYER_ADDRESS,
    relayer_balance_stroops: "1000000000",
    factory_contract_id: MOCK_FACTORY_ID,
    pulse_contract_id: null,
    ...overrides,
  };
}

export function makeAccountInfo(overrides: Partial<AccountInfoResponse> = {}): AccountInfoResponse {
  return {
    c_address: MOCK_C_ADDRESS,
    network: "testnet",
    deployed: true,
    is_frozen: false,
    ml_dsa_public_key_hex: MOCK_PUBLIC_KEY_HEX,
    max_per_tx_stroops: null,
    balances: [],
    ...overrides,
  };
}

export function makeApproval(id: string, overrides: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    approval_id: id,
    c_address: MOCK_C_ADDRESS,
    token_id: "tok_1",
    kind: "transfer",
    status: "PENDING_APPROVAL",
    asset_or_contract: MOCK_NATIVE_XLM_SAC,
    method: "transfer",
    recipient: null,
    amount_stroops: "10000000",
    args_json: null,
    unsigned_xdr: "",
    risk_flags: [],
    summary: `Approve ${id}`,
    tx_hash: null,
    error_message: null,
    expires_at: "2026-01-02T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

export function makeSseEvent(
  id: string,
  summary: string,
  overrides: Partial<ApprovalSseEvent> = {},
): ApprovalSseEvent {
  return {
    approval_id: id,
    c_address: MOCK_C_ADDRESS,
    status: "PENDING_APPROVAL",
    summary,
    tx_hash: null,
    risk_flags: [],
    timestamp: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

export function makeVaultStatusSnapshot(
  overrides: Partial<VaultStatusSnapshot> = {},
): VaultStatusSnapshot {
  return {
    status: "unlocked",
    identity: makeIdentity(),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
    ...overrides,
  };
}

function makeDefaultAdminProof(cAddress = MOCK_C_ADDRESS): AdminProofHeaders {
  return {
    address: cAddress,
    timestamp: 1_700_000_000,
    nonce: "nonce",
    signatureHex: "cc".repeat(32),
  };
}

function makeDefaultPairingSession(
  pairingId: string,
  overrides: Partial<PairingSessionPublic> = {},
): PairingSessionPublic {
  return {
    pairing_id: pairingId,
    user_code: "ABCD-1234",
    client_name: "Test Client",
    client_type: "mcp",
    requested_scopes: ["read:balances"],
    requested_per_tx_limit_stroops: "100000000",
    requested_daily_limit_stroops: "500000000",
    requested_ttl_seconds: 86400,
    status: "PENDING",
    c_address: null,
    token_id: null,
    rejection_reason: null,
    expires_at: "2026-01-02T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function createDefaultMockApi(overrides?: Partial<PlatformApiClient>): PlatformApiClient {
  const base: PlatformApiClient = {
    getHealth: async () => makeHealth(),
    deployAccount: async (): Promise<DeployAccountResponse> => ({
      c_address: MOCK_C_ADDRESS,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_deploy",
      factory_contract_id: MOCK_FACTORY_ID,
    }),
    fundAccount: async (cAddress: string): Promise<FundAccountResponse> => ({
      c_address: cAddress,
      asset_sac: MOCK_NATIVE_XLM_SAC,
      amount_stroops: "100000000",
      tx_hash: "tx_fund",
      ledger: 100,
    }),
    getAccount: async (cAddress: string) => makeAccountInfo({ c_address: cAddress }),
    listAccountActivity: async () => [],
    sponsorTx: async (): Promise<SponsorTxResponse> => ({
      tx_hash: "tx_sponsor",
      status: "SUCCESS",
      ledger: 100,
      fee_stroops: 100,
      stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_sponsor",
    }),
    auditClassicAccount: async (
      gAddress: string,
      _signal?: AbortSignal,
    ): Promise<ClassicAuditReport> => {
      void _signal;
      return {
        g_address: gAddress,
        network: "testnet",
        exposure_tier: "DORMANT_STRKEY_PUBLIC",
        quantum_vulnerable: false,
        master_key_weight: 1,
        thresholds: { low: 1, med: 1, high: 1 },
        ed25519_signers_count: 1,
        outbound_tx_count_sampled: 0,
        xlm_balance_stroops: "0",
        xlm_reserve_stroops: "0",
        xlm_migratable_stroops: "0",
        assets: [],
        recommended_action: "No action required.",
      };
    },
    listDapps: async (_category?: string, _signal?: AbortSignal) => {
      void _category;
      void _signal;
      return [];
    },
    listTokens: async (_cAddress, _signAdmin, _signal?: AbortSignal) => {
      void _cAddress;
      void _signAdmin;
      void _signal;
      return [];
    },
    createScopedToken: async (input): Promise<CreateTokenResponse> => ({
      token: {
        token_id: "tok_1",
        c_address: input.c_address,
        label: input.label,
        scopes: input.scopes,
        per_tx_limit_stroops: input.per_tx_limit_stroops,
        daily_limit_stroops: input.daily_limit_stroops,
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: input.allowed_recipients,
        allowed_contracts: input.allowed_contracts,
        expires_at: "2026-12-31T00:00:00Z",
        revoked_at: null,
        created_at: "2026-01-01T00:00:00Z",
      },
      raw_token: "turq_tok_mock",
    }),
    revokeToken: async (tokenId: string) => ({
      token_id: tokenId,
      revoked: true,
      cancelled_approvals: 0,
    }),
    listApprovals: async () => [],
    getApprovalItem: async (
      approvalId: string,
      _signAdmin,
      _signal?: AbortSignal,
    ): Promise<ApprovalItemResponse> => {
      void _signAdmin;
      void _signal;
      return {
        ...makeApproval(approvalId),
        ml_dsa_pk_hex: MOCK_PUBLIC_KEY_HEX,
        network_passphrase: MOCK_TESTNET_PASSPHRASE,
      };
    },
    submitApproval: async (approvalId: string) => ({
      approval: makeApproval(approvalId, { status: "APPROVED_SETTLED", tx_hash: "tx_hash_123" }),
      stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_hash_123",
    }),
    rejectApproval: async (approvalId: string) => makeApproval(approvalId, { status: "REJECTED" }),
    freezeWallet: async (cAddress: string, isFrozen: boolean) => ({
      c_address: cAddress,
      is_frozen: isFrozen,
      cancelled_approvals: 0,
    }),
    getPairingSession: async (pairingId: string, _signal?: AbortSignal) => {
      void _signal;
      return makeDefaultPairingSession(pairingId);
    },
    approvePairing: async (pairingId: string, input): Promise<ApprovePairingResponse> => ({
      pairing: makeDefaultPairingSession(pairingId, {
        status: "APPROVED",
        c_address: input.c_address,
        token_id: "tok_1",
      }),
      token: {
        token_id: "tok_1",
        c_address: input.c_address,
        label: input.label ?? "Agent",
        scopes: input.scopes,
        per_tx_limit_stroops: input.per_tx_limit_stroops,
        daily_limit_stroops: input.daily_limit_stroops,
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: input.allowed_recipients,
        allowed_contracts: input.allowed_contracts,
        expires_at: "2026-12-31T00:00:00Z",
        revoked_at: null,
        created_at: "2026-01-01T00:00:00Z",
      },
    }),
    rejectPairing: async (pairingId: string, reason?: string) =>
      makeDefaultPairingSession(pairingId, {
        status: "REJECTED",
        rejection_reason: reason ?? null,
      }),
    subscribeApprovalStream: () => () => {},
  };

  return { ...base, ...overrides };
}

function createDefaultMockCryptoWorker(
  overrides?: Partial<PlatformCryptoWorker>,
): PlatformCryptoWorker {
  const defaultSnapshot = makeVaultStatusSnapshot();
  const base: PlatformCryptoWorker = {
    onAutoLock: () => () => {},
    getStatus: async () => defaultSnapshot,
    generateMnemonic: async () => `${"abandon ".repeat(23)}art`,
    validateMnemonic: async () => true,
    previewIdentity: async (_mnemonic, factoryCAddress) =>
      makeIdentity(MOCK_C_ADDRESS, { factory_contract_id: factoryCAddress }),
    createOrImportVault: async () => defaultSnapshot,
    rekeyVault: async () => defaultSnapshot,
    unlockVault: async () => defaultSnapshot,
    lockVault: async () => ({ ...defaultSnapshot, status: "locked" }),
    setAutoLockMinutes: async (minutes: number) => ({
      ...defaultSnapshot,
      autoLockMinutes: minutes,
    }),
    rebindFactory: async (factoryCAddress: string) => ({
      ...defaultSnapshot,
      identity: makeIdentity(MOCK_C_ADDRESS, { factory_contract_id: factoryCAddress }),
    }),
    exportMnemonic: async () => `${"abandon ".repeat(23)}art`,
    wipeVault: async () => ({ ...defaultSnapshot, status: "no_vault", identity: null }),
    signSorobanAuth: async () => "dd".repeat(32),
    signOffchainMessage: async (domain: string, message: string, timestamp = 1_700_000_000) => ({
      signatureHex: "ee".repeat(32),
      digestHex: "ff".repeat(32),
      timestamp,
      cAddress: MOCK_C_ADDRESS,
      publicKeyHex: MOCK_PUBLIC_KEY_HEX,
      context: "turq:message:v1",
      domain,
      message,
    }),
    signAdminProof: async () => makeDefaultAdminProof(),
  };

  return { ...base, ...overrides };
}

function defaultMockLink({ href, children, ...props }: PlatformLinkProps) {
  return React.createElement("a", { href, ...props }, children);
}

function defaultMockImage({ alt, preload, ...rest }: PlatformImageProps) {
  void preload;
  return React.createElement("img", { alt, ...rest });
}

export interface MockPlatformServicesOverrides {
  api?: Partial<PlatformApiClient>;
  formatActionableError?: PlatformServicesAdapter["formatActionableError"];
  isApiError?: PlatformServicesAdapter["isApiError"];
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  loadStellarXdr?: PlatformServicesAdapter["loadStellarXdr"];
  runtime?: Partial<PlatformServicesAdapter["runtime"]>;
  qr?: Partial<PlatformServicesAdapter["qr"]>;
  agentPrompt?: Partial<PlatformServicesAdapter["agentPrompt"]>;
  stroops?: Partial<PlatformStroopsHelpers>;
  toastQueue?: Partial<PlatformServicesAdapter["toastQueue"]>;
  walletRefresh?: Partial<PlatformServicesAdapter["walletRefresh"]>;
}

export interface MockPlatformAdapterOverrides {
  navigation?: Partial<PlatformNavigationAdapter>;
  surface?: Partial<PlatformSurfaceAdapter>;
  assets?: Partial<PlatformAssetAdapter>;
  extension?: PlatformExtensionAdapter;
  services?: MockPlatformServicesOverrides;
}

export function createMockPlatformAdapter(
  overrides: MockPlatformAdapterOverrides = {},
): PlatformAdapter {
  const navOverrides = overrides.navigation;
  const pathname = navOverrides?.pathname ?? "/";
  const searchParams = navOverrides?.searchParams ?? new URLSearchParams();
  const navigation: PlatformNavigationAdapter = {
    pathname,
    searchParams,
    fullPath: navOverrides?.fullPath ?? pathname,
    params: navOverrides?.params ?? {},
    push: navOverrides?.push ?? (() => {}),
    replace: navOverrides?.replace ?? (() => {}),
    Link: navOverrides?.Link ?? defaultMockLink,
    approvalHref: navOverrides?.approvalHref ?? ((id: string) => `/approve/${id}`),
    pairingHref: navOverrides?.pairingHref ?? ((id: string) => `/pair/${id}`),
  };

  const surface: PlatformSurfaceAdapter = {
    surface: "web",
    isCompact: false,
    ...overrides.surface,
  };

  const assets: PlatformAssetAdapter = {
    resolveAssetUrl: (p: string) => p,
    Image: defaultMockImage,
    ...overrides.assets,
  };

  const servicesOverrides = overrides.services;
  const baseServices = createDefaultPlatformServices({
    api: createDefaultMockApi(servicesOverrides?.api),
    formatActionableError:
      servicesOverrides?.formatActionableError ??
      ((err: unknown) => (err instanceof Error ? err.message : String(err))),
    isApiError:
      servicesOverrides?.isApiError ??
      ((err: unknown): err is { message: string; status: number; code?: string } =>
        Boolean(err && typeof err === "object" && "status" in err)),
    cryptoWorker: createDefaultMockCryptoWorker(servicesOverrides?.cryptoWorker),
    loadStellarXdr: servicesOverrides?.loadStellarXdr,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
      getWebAppUrl: () => "http://localhost:3000",
      ...servicesOverrides?.runtime,
    },
    agentPrompt: {
      buildOneLineAgentPrompt: () => "prompt",
      ...servicesOverrides?.agentPrompt,
    },
  });

  const services: PlatformServicesAdapter = {
    ...baseServices,
    qr: servicesOverrides?.qr ? { ...baseServices.qr, ...servicesOverrides.qr } : baseServices.qr,
    stroops: servicesOverrides?.stroops
      ? { ...baseServices.stroops, ...servicesOverrides.stroops }
      : baseServices.stroops,
    toastQueue: servicesOverrides?.toastQueue
      ? { ...baseServices.toastQueue, ...servicesOverrides.toastQueue }
      : baseServices.toastQueue,
    walletRefresh: servicesOverrides?.walletRefresh
      ? { ...baseServices.walletRefresh, ...servicesOverrides.walletRefresh }
      : baseServices.walletRefresh,
  };

  return {
    navigation,
    surface,
    assets,
    ...(overrides.extension !== undefined ? { extension: overrides.extension } : {}),
    services,
  };
}

export interface RenderIsolationHarness {
  makeAdapter: (pathname: string, search?: string) => PlatformAdapter;
  setNextData: (next: {
    account?: AccountInfoResponse;
    approvals?: ApprovalRecord[];
    activity?: WalletActivityItem[];
  }) => void;
  triggerSse: (ev: ApprovalSseEvent) => void;
}

export function createRenderIsolationHarness(): RenderIsolationHarness {
  let accountData = makeAccountInfo();
  let approvalsData: ApprovalRecord[] = [];
  let activityData: WalletActivityItem[] = [];
  let emitSseEvent: ((ev: ApprovalSseEvent) => void) | null = null;

  const health = makeHealth();
  const snapshot = makeVaultStatusSnapshot();

  // Build once so `surface`, `assets`, and `services` maintain stable object
  // references across every `makeAdapter(pathname, search)` call.
  const base = createMockPlatformAdapter({
    services: {
      api: {
        getHealth: async () => health,
        getAccount: async () => accountData,
        listApprovals: async () => approvalsData,
        listAccountActivity: async () => activityData,
        listDapps: async () => [],
        listTokens: async () => [],
        subscribeApprovalStream: (_c, _sign, onEvent) => {
          emitSseEvent = onEvent;
          return () => {
            emitSseEvent = null;
          };
        },
      },
      cryptoWorker: {
        onAutoLock: () => () => {},
        getStatus: async () => snapshot,
        unlockVault: async () => snapshot,
        lockVault: async () => ({ ...snapshot, status: "locked" }),
        wipeVault: async () => ({ ...snapshot, status: "no_vault", identity: null }),
        setAutoLockMinutes: async (minutes: number) => ({
          ...snapshot,
          autoLockMinutes: minutes,
        }),
      },
      qr: {
        generateQrMatrix: async () => ({ size: 1, margin: 2, rows: [[true]] }),
      },
      walletRefresh: {
        createWalletDataRefresher,
        createSseRefreshScheduler: (opts) => createSseRefreshScheduler({ ...opts, debounceMs: 0 }),
      },
    },
  });

  const { surface, assets, services } = base;

  function makeAdapter(pathname: string, search = ""): PlatformAdapter {
    const searchParams = new URLSearchParams(search);
    return {
      navigation: {
        pathname,
        searchParams,
        fullPath: search ? `${pathname}?${search}` : pathname,
        params: {},
        push: () => {},
        replace: () => {},
        Link: defaultMockLink,
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface,
      assets,
      services,
    };
  }

  return {
    makeAdapter,
    setNextData(next) {
      if (next.account) accountData = next.account;
      if (next.approvals) approvalsData = next.approvals;
      if (next.activity) activityData = next.activity;
    },
    triggerSse(ev) {
      emitSseEvent?.(ev);
    },
  };
}
