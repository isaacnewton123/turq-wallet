import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletClientError, formatWalletError } from "@turq/wallet-core/error-catalog";
import type {
  AccountInfoResponse,
  ApprovalItemResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  DeployAccountResponse,
  HealthResponse,
  PublicWalletIdentity,
  ToastMessage,
  VaultStatusSnapshot,
  WalletActivityItem,
} from "@turq/wallet-core";
import {
  ApproveDetailView,
  INITIAL_RESOURCE_STATUS,
  OnboardingStudio,
  PlatformAdapterProvider,
  SettingsView,
  WalletProvider,
  useWalletActions,
  useWalletAuth,
  useWalletData,
  type PlatformAdapter,
  type RuntimeEndpointConfig,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
  type WalletSurface,
} from "../../index";
import { FakeEvent } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import {
  MOCK_C_ADDRESS,
  MOCK_FACTORY_ID,
  MOCK_PUBLIC_KEY_HEX,
  createMockPlatformAdapter,
  makeAccountInfo,
  makeApproval as makeBaseApproval,
  makeHealth as makeBaseHealth,
  makeIdentity as makeBaseIdentity,
} from "../../testing/platform-adapter";
import { WalletTestProvider } from "../../testing/wallet-test-provider";

const TEST_C_OLD = MOCK_C_ADDRESS;
const TEST_C_NEW = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ7Q7";
const TEST_FACTORY = MOCK_FACTORY_ID;
const TEST_PK_HEX = MOCK_PUBLIC_KEY_HEX;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeIdentity(cAddress: string, factoryId = TEST_FACTORY): PublicWalletIdentity {
  return makeBaseIdentity(cAddress, { factory_contract_id: factoryId });
}

function makeHealth(protocolVersion = 30): HealthResponse {
  return makeBaseHealth({
    protocol_version: protocolVersion,
    latest_ledger: 1000,
    relayer_balance_stroops: "10000000000",
  });
}

function makeAccount(cAddress: string, deployed = true): AccountInfoResponse {
  return makeAccountInfo({ c_address: cAddress, deployed });
}

function makeApproval(
  id: string,
  status: ApprovalRecord["status"],
  updatedAt: string,
  cAddress = TEST_C_OLD,
): ApprovalRecord {
  return makeBaseApproval(id, {
    c_address: cAddress,
    status,
    asset_or_contract: "CXLM",
    recipient: "CRECIPIENT",
    args_json: [],
    unsigned_xdr: "AAAA",
    summary: `Transfer ${id}`,
    tx_hash: status === "APPROVED_SETTLED" ? "tx_hash_123" : null,
    expires_at: "2026-01-01T01:00:00Z",
    updated_at: updatedAt,
  });
}

function makeApprovalItem(
  id: string,
  status: ApprovalRecord["status"],
  updatedAt: string,
  cAddress = TEST_C_OLD,
): ApprovalItemResponse {
  return {
    ...makeApproval(id, status, updatedAt, cAddress),
    network_passphrase: "Test SDF Network ; September 2015",
    ml_dsa_pk_hex: TEST_PK_HEX,
  };
}

function createHarnessAdapter(options?: {
  surface?: WalletSurface;
  initialStatus?: VaultStatusSnapshot;
  withEndpoints?: boolean;
  initialApiUrl?: string;
  emitSubscribeOnSave?: "sync" | "after" | "none";
  approvalId?: string;
}) {
  const surface = options?.surface ?? "web";
  const initialApiUrl = options?.initialApiUrl ?? "https://api.turqwallet.xyz";
  const emitSubscribeOnSave = options?.emitSubscribeOnSave ?? "sync";
  const initialSnapshot: VaultStatusSnapshot = options?.initialStatus ?? {
    status: "unlocked",
    identity: makeIdentity(TEST_C_OLD),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  };

  let storedEndpoints: RuntimeEndpointConfig = {
    apiUrl: initialApiUrl,
    rpcUrl: "https://soroban-testnet.stellar.org",
    webAppUrl: "https://app.turqwallet.xyz",
  };
  const endpointListeners = new Set<(next: RuntimeEndpointConfig) => void>();

  const toastsRecorded: Array<{ kind: string; text: string }> = [];

  const getHealth = vi.fn(
    async (
      baseUrl?: string,
      healthOptions?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
    ) => {
      void baseUrl;
      void healthOptions;
      return makeHealth(30);
    },
  );
  const getAccount = vi.fn(async (cAddress: string, signal?: AbortSignal) => {
    void signal;
    return makeAccount(cAddress, true);
  });
  const listApprovals = vi.fn(
    async (
      cAddress: string,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
      status?: string,
      signal?: AbortSignal,
    ): Promise<ApprovalRecord[]> => {
      void status;
      void signal;
      await signAdmin("GET", `/api/v1/approvals/${cAddress}`, "");
      return [];
    },
  );
  const listAccountActivity = vi.fn(
    async (
      cAddress: string,
      limit?: number,
      signal?: AbortSignal,
    ): Promise<WalletActivityItem[]> => {
      void cAddress;
      void limit;
      void signal;
      return [];
    },
  );
  const deployAccount = vi.fn(async (pkHex: string): Promise<DeployAccountResponse> => {
    void pkHex;
    return {
      c_address: TEST_C_OLD,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_deploy",
    };
  });
  const getApprovalItem = vi.fn(
    async (
      approvalId: string,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
    ): Promise<ApprovalItemResponse> => {
      await signAdmin("GET", `/api/v1/approvals/item/${approvalId}`, "");
      return makeApprovalItem(approvalId, "PENDING_APPROVAL", "2026-01-01T00:00:00Z");
    },
  );
  const submitApproval = vi.fn(async (approvalId: string, signedTxXdr: string) => {
    void signedTxXdr;
    return {
      approval: makeApproval(approvalId, "APPROVED_SETTLED", "2026-01-01T00:05:00Z"),
      stellar_lab_url: "https://stellar.expert/explorer/testnet/tx/tx_hash_123",
    };
  });
  const rejectApproval = vi.fn(
    async (
      approvalId: string,
      reason: string | undefined,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
    ) => {
      await signAdmin("POST", `/api/v1/approvals/${approvalId}/reject`, JSON.stringify({ reason }));
      return makeApproval(approvalId, "REJECTED", "2026-01-01T00:05:00Z");
    },
  );
  const subscribeApprovalStream = vi.fn(
    (
      cAddress: string,
      signAdmin: (m: string, p: string, b: string) => Promise<unknown>,
      onEvent?: (event: ApprovalSseEvent) => void,
      onError?: () => void,
      onReconnect?: () => void,
    ) => {
      void onEvent;
      void onError;
      void onReconnect;
      void signAdmin("GET", `/api/v1/approvals/${cAddress}/stream`, "");
      return () => {};
    },
  );

  const signAdminProof = vi.fn(async () => ({
    address: TEST_C_OLD,
    timestamp: 1_700_000_000,
    nonce: "nonce_1",
    signatureHex: "cc".repeat(32),
  }));
  const signSorobanAuth = vi.fn(async () => "dd".repeat(32));
  const createOrImportVault = vi.fn(async (): Promise<VaultStatusSnapshot> => ({
    status: "unlocked",
    identity: makeIdentity(TEST_C_NEW),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  }));
  const rebindFactory = vi.fn(async (): Promise<VaultStatusSnapshot> => ({
    status: "unlocked",
    identity: makeIdentity(TEST_C_NEW),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
  }));

  const endpointsAdapter = options?.withEndpoints
    ? {
        load: vi.fn(async () => ({ ...storedEndpoints })),
        save: vi.fn(async (next: Partial<RuntimeEndpointConfig>) => {
          storedEndpoints = {
            apiUrl: (next.apiUrl ?? storedEndpoints.apiUrl).trim().replace(/\/+$/, ""),
            rpcUrl: (next.rpcUrl ?? storedEndpoints.rpcUrl).trim().replace(/\/+$/, ""),
            webAppUrl: (next.webAppUrl ?? storedEndpoints.webAppUrl).trim().replace(/\/+$/, ""),
          };
          if (emitSubscribeOnSave === "sync") {
            for (const listener of [...endpointListeners]) {
              listener({ ...storedEndpoints });
            }
          } else if (emitSubscribeOnSave === "after") {
            setTimeout(() => {
              for (const listener of [...endpointListeners]) {
                listener({ ...storedEndpoints });
              }
            }, 0);
          }
          return { ...storedEndpoints };
        }),
        getCached: vi.fn(() => ({ ...storedEndpoints })),
        subscribeChanged: vi.fn((listener: (next: RuntimeEndpointConfig) => void) => {
          endpointListeners.add(listener);
          return () => {
            endpointListeners.delete(listener);
          };
        }),
        defaults: {
          prodApiUrl: "https://api.turqwallet.xyz",
          localApiUrl: "http://127.0.0.1:4000",
          testnetRpcUrl: "https://soroban-testnet.stellar.org",
        },
      }
    : undefined;

  const adapter = createMockPlatformAdapter({
    navigation: {
      pathname: options?.approvalId ? `/approve/${options.approvalId}` : "/",
      fullPath: options?.approvalId ? `/approve/${options.approvalId}` : "/",
      params: options?.approvalId ? { approvalId: options.approvalId } : {},
      push: vi.fn(),
      replace: vi.fn(),
    },
    surface: { surface, isCompact: surface !== "web" },
    extension: endpointsAdapter ? { endpoints: endpointsAdapter } : undefined,
    services: {
      api: {
        getHealth,
        deployAccount,
        fundAccount: vi.fn(),
        getAccount,
        listAccountActivity,
        sponsorTx: vi.fn(),
        auditClassicAccount: vi.fn(),
        listDapps: vi.fn(),
        listTokens: vi.fn(),
        createScopedToken: vi.fn(),
        revokeToken: vi.fn(),
        listApprovals,
        getApprovalItem,
        submitApproval,
        rejectApproval,
        freezeWallet: vi.fn(),
        getPairingSession: vi.fn(),
        approvePairing: vi.fn(),
        rejectPairing: vi.fn(),
        subscribeApprovalStream,
      },
      isApiError: (err: unknown): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: {
        onAutoLock: vi.fn(() => () => {}),
        getStatus: vi.fn(async () => initialSnapshot),
        generateMnemonic: vi.fn(),
        previewIdentity: vi.fn(),
        createOrImportVault,
        unlockVault: vi.fn(),
        lockVault: vi.fn(),
        setAutoLockMinutes: vi.fn(),
        rebindFactory,
        exportMnemonic: vi.fn(),
        wipeVault: vi.fn(),
        signSorobanAuth,
        signOffchainMessage: vi.fn(),
        signAdminProof,
      },
      loadStellarXdr: vi.fn(async () => ({
        deriveBootstrapFactoryId: () => TEST_FACTORY,
        encodeTypedScVal: vi.fn(),
        runRecordingSimulation: vi.fn(),
        signAndEnforceEnvelope: vi.fn(async () => ({
          recordingTxXdr: "REC",
          enforcingTxXdr: "ENF",
          minResourceFeeStroops: "100",
          latestLedger: 100,
          expirationLedger: 200,
          returnValue: null,
        })),
        resolveExpirationLedger: vi.fn(async () => 200),
        buildClassicMigrationXdrAndCli: vi.fn(),
        inspectSorobanTransactionAuthXdr: vi.fn(() => ({
          ok: true as const,
          data: {
            networkPassphrase: "Test SDF Network ; September 2015",
            networkLabel: "Stellar Testnet (Verified)",
            networkMatchesExpected: true,
            outerContractId: "CXLM",
            outerMethod: "transfer",
            outerArgs: [],
            entries: [],
            risks: {
              isHighRisk: false,
              warnings: [],
            },
          },
        })),
      })) as unknown as PlatformAdapter["services"]["loadStellarXdr"],
      runtime: {
        getStellarRpcUrl: () => storedEndpoints.rpcUrl,
        getTurqApiBaseUrl: () => storedEndpoints.apiUrl,
        getWebAppUrl: () => storedEndpoints.webAppUrl,
      },
      qr: {
        generateQrMatrix: vi.fn(async () => ({ size: 1, margin: 2, rows: [[true]] })),
      },
      toastQueue: {
        enqueueToast: (queue: ToastMessage[], next) => {
          toastsRecorded.push({ kind: next.kind, text: next.text });
          return [...queue, { ...next, durationMs: next.durationMs ?? 4000 }];
        },
        removeToast: (queue: ToastMessage[], id: string) => queue.filter((t) => t.id !== id),
      },
    },
  });

  return {
    adapter,
    mocks: {
      getHealth,
      getAccount,
      listApprovals,
      listAccountActivity,
      deployAccount,
      getApprovalItem,
      submitApproval,
      rejectApproval,
      subscribeApprovalStream,
      signAdminProof,
      signSorobanAuth,
      createOrImportVault,
      rebindFactory,
      endpointsAdapter,
    },
    toastsRecorded,
    emitCrossTabEndpoints(next: RuntimeEndpointConfig) {
      storedEndpoints = { ...next };
      for (const listener of [...endpointListeners]) {
        listener({ ...next });
      }
    },
  };
}

let env: FakeDomMountEnv<Root> | null = null;

beforeEach(() => {
  env = createFakeDomMount({ createRoot, act });
});

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("wallet UI fetch parallelization and deduplication", () => {
  it("runs refreshHealth and refreshWalletData concurrently in refreshWalletState when unlocked", async () => {
    const harness = createHarnessAdapter();
    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.signAdminProof.mockClear();

    const callOrder: string[] = [];
    const healthDeferred = createDeferred<HealthResponse>();
    const accountDeferred = createDeferred<AccountInfoResponse>();
    const approvalsDeferred = createDeferred<ApprovalRecord[]>();
    const activityDeferred = createDeferred<WalletActivityItem[]>();

    harness.mocks.getHealth.mockImplementation(() => {
      callOrder.push("getHealth:start");
      return healthDeferred.promise;
    });
    harness.mocks.getAccount.mockImplementation(() => {
      callOrder.push("getAccount:start");
      return accountDeferred.promise;
    });
    harness.mocks.listApprovals.mockImplementation(async (cAddress, signAdmin) => {
      callOrder.push("listApprovals:start");
      await signAdmin("GET", `/api/v1/approvals/${cAddress}`, "");
      return approvalsDeferred.promise;
    });
    harness.mocks.listAccountActivity.mockImplementation(() => {
      callOrder.push("listAccountActivity:start");
      return activityDeferred.promise;
    });

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latestWallet!.refreshWalletState();
      await Promise.resolve();
    });

    // All 4 independent network calls start before getHealth resolves
    expect(callOrder).toEqual([
      "getHealth:start",
      "getAccount:start",
      "listApprovals:start",
      "listAccountActivity:start",
    ]);

    healthDeferred.resolve(makeHealth(30));
    accountDeferred.resolve(makeAccount(TEST_C_OLD, true));
    approvalsDeferred.resolve([]);
    activityDeferred.resolve([]);

    await act(async () => {
      await refreshPromise;
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);
  });

  it("keeps sequential refreshHealth and error toast when identity is absent on web", async () => {
    const harness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "locked",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;
    harness.mocks.getHealth.mockRejectedValueOnce(new Error("Offline"));

    await act(async () => {
      await latestWallet!.refreshWalletState();
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(0);
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "error",
        text: formatWalletError("NETWORK_UNREACHABLE"),
      },
    ]);
    expect(harness.toastsRecorded[0]?.text).not.toContain("turq-server");
    expect(harness.toastsRecorded[0]?.text).not.toContain("port 4000");
  });

  it("keeps extension endpoint error toast when identity is absent and health fails on popup", async () => {
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialStatus: {
        status: "locked",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;
    harness.mocks.getHealth.mockRejectedValueOnce(new Error("Offline"));

    await act(async () => {
      await latestWallet!.refreshWalletState();
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(0);
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "error",
        text: "Unable to reach the Turq server. Check your endpoint in Settings.",
      },
    ]);
  });

  it("throws plain WalletClientError from createOrRestoreAndDeploy when health checks fail on web and extension", async () => {
    const webHarness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    webHarness.mocks.getHealth.mockRejectedValue(new Error("Offline"));

    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: webHarness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    let webErr: unknown;
    await act(async () => {
      try {
        await latestWallet!.createOrRestoreAndDeploy({
          mnemonicPhrase: "word ".repeat(24).trim(),
          passphrase: "test-password",
        });
      } catch (err) {
        webErr = err;
      }
    });

    expect(webErr).toBeInstanceOf(WalletClientError);
    expect((webErr as WalletClientError).code).toBe("NETWORK_UNREACHABLE");
    expect((webErr as Error).message).toBe(formatWalletError("NETWORK_UNREACHABLE"));
    expect((webErr as Error).message).not.toContain("Verify the backend is running");

    const extHarness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    extHarness.mocks.getHealth.mockRejectedValue(new Error("Offline"));

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: extHarness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    let extErr: unknown;
    await act(async () => {
      try {
        await latestWallet!.createOrRestoreAndDeploy({
          mnemonicPhrase: "word ".repeat(24).trim(),
          passphrase: "test-password",
        });
      } catch (err) {
        extErr = err;
      }
    });

    expect(extErr).toBeInstanceOf(WalletClientError);
    expect((extErr as WalletClientError).code).toBe("EXTENSION_ENDPOINT_UNREACHABLE");
    expect((extErr as Error).message).toBe(formatWalletError("EXTENSION_ENDPOINT_UNREACHABLE"));
    expect((extErr as Error).message).toContain("Settings");
  });

  it("throws plain WalletClientError from deployCurrentAccount when wallet is locked", async () => {
    const harness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "locked",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });

    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    let lockedErr: unknown;
    await act(async () => {
      try {
        await latestWallet!.deployCurrentAccount();
      } catch (err) {
        lockedErr = err;
      }
    });

    expect(lockedErr).toBeInstanceOf(WalletClientError);
    expect((lockedErr as WalletClientError).code).toBe("WALLET_LOCKED");
    expect((lockedErr as Error).message).toBe(formatWalletError("WALLET_LOCKED"));
    expect((lockedErr as Error).message).not.toContain("Smart Account");
  });

  it("issues a single post-deploy refreshWalletData wave in createOrRestoreAndDeploy and deployCurrentAccount", async () => {
    const harness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_1",
    });

    const seenSignals: AbortSignal[] = [];
    harness.mocks.getAccount.mockImplementation(async (cAddress, signal) => {
      if (signal) seenSignals.push(signal);
      return makeAccount(cAddress, true);
    });

    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.signAdminProof.mockClear();

    await act(async () => {
      await latestWallet!.createOrRestoreAndDeploy({
        mnemonicPhrase: "test ".repeat(24).trim(),
        passphrase: "strong-passphrase",
      });
    });

    // Only the activeCAddress effect runs refreshWalletData (1 wave, 0 aborts)
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
    expect(seenSignals.filter((s) => s.aborted)).toHaveLength(0);

    // Re-deploying the same unlocked c_address still refreshes explicitly so accountInfo.deployed updates
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: true,
      tx_hash: "tx_2",
    });

    await act(async () => {
      await latestWallet!.deployCurrentAccount();
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);

    // Re-deploying to a new c_address lets the activeCAddress effect own the single refresh wave
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_OLD,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_3",
    });
    harness.mocks.rebindFactory.mockResolvedValueOnce({
      status: "unlocked",
      identity: makeIdentity(TEST_C_OLD),
      autoLockMinutes: 15,
      wasmVersion: "0.1.0",
    });

    await act(async () => {
      await latestWallet!.deployCurrentAccount();
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledWith(TEST_C_OLD, expect.any(AbortSignal));
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
  });

  it("runs a single post-deploy refresh wave on popup surface", async () => {
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_ext_1",
    });

    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    await act(async () => {
      await latestWallet!.createOrRestoreAndDeploy({
        mnemonicPhrase: "test ".repeat(24).trim(),
        passphrase: "strong-passphrase",
      });
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);

    // Same-address deployCurrentAccount refreshes explicitly
    harness.mocks.getAccount.mockClear();
    harness.mocks.listApprovals.mockClear();
    harness.mocks.listAccountActivity.mockClear();
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: true,
      tx_hash: "tx_ext_2",
    });

    await act(async () => {
      await latestWallet!.deployCurrentAccount();
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
  });

  it("still refreshes explicitly after createOrRestoreAndDeploy on confirm surface", async () => {
    const harness = createHarnessAdapter({
      surface: "confirm",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_confirm",
    });

    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
    });

    await act(async () => {
      await latestWallet!.createOrRestoreAndDeploy({
        mnemonicPhrase: "test ".repeat(24).trim(),
        passphrase: "strong-passphrase",
      });
    });

    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
  });

  it("triggers 0 getApprovalItem or signAdminProof calls on unrelated approvals updates and local mutations", async () => {
    const harness = createHarnessAdapter({ approvalId: "apr_1" });
    const initialApproval = makeApproval("apr_1", "PENDING_APPROVAL", "2026-01-01T00:00:00Z");
    const refreshWalletState = vi.fn(async () => {});
    const announceNotice = vi.fn();

    let setExternalApprovals!: React.Dispatch<React.SetStateAction<ApprovalRecord[]>>;
    function HarnessWrapper() {
      const [approvals, setApprovals] = React.useState<ApprovalRecord[]>([initialApproval]);
      setExternalApprovals = setApprovals;
      const auth = React.useMemo(
        () => ({
          status: "unlocked" as const,
          identity: makeIdentity(TEST_C_OLD),
        }),
        [],
      );
      const data = React.useMemo(() => ({ approvals }), [approvals]);
      const actions = React.useMemo(() => ({ refreshWalletState, announceNotice }), []);
      return React.createElement(
        PlatformAdapterProvider,
        { adapter: harness.adapter },
        React.createElement(
          WalletTestProvider,
          { auth, data, actions },
          React.createElement(ApproveDetailView),
        ),
      );
    }

    await act(async () => {
      env!.root.render(React.createElement(HarnessWrapper));
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    // Unrelated approval added / new array reference with unchanged apr_1 status & updated_at -> 0 refetches
    await act(async () => {
      setExternalApprovals([
        { ...initialApproval },
        makeApproval("apr_other", "PENDING_APPROVAL", "2026-01-01T00:01:00Z"),
      ]);
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    // Local reject followed by approvals updating to the same status/updated_at -> 0 redundant getApprovalItem calls
    refreshWalletState.mockImplementationOnce(async () => {
      setExternalApprovals([
        makeApproval("apr_1", "REJECTED", "2026-01-01T00:05:00Z"),
        makeApproval("apr_other", "PENDING_APPROVAL", "2026-01-01T00:01:00Z"),
      ]);
    });

    const declineBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Decline",
    )[0];
    expect(declineBtn).toBeDefined();

    await act(async () => {
      declineBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.rejectApproval).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    // 1 for initial getApprovalItem + 1 for rejectApproval POST (0 for redundant refetch)
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(2);

    // Genuine remote status/updated_at change DOES refetch
    await act(async () => {
      setExternalApprovals([makeApproval("apr_1", "CANCELLED_BY_FREEZE", "2026-01-01T00:09:00Z")]);
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(2);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(3);
  });

  it("skips redundant getApprovalItem refetch after local handleApproveAndSign", async () => {
    const harness = createHarnessAdapter({ approvalId: "apr_approve_1" });
    const initialApproval = makeApproval(
      "apr_approve_1",
      "PENDING_APPROVAL",
      "2026-01-01T00:00:00Z",
    );
    const refreshWalletState = vi.fn(async () => {});
    const announceNotice = vi.fn();

    let setExternalApprovals!: React.Dispatch<React.SetStateAction<ApprovalRecord[]>>;
    function HarnessWrapper() {
      const [approvals, setApprovals] = React.useState<ApprovalRecord[]>([initialApproval]);
      setExternalApprovals = setApprovals;
      const auth = React.useMemo(
        () => ({
          status: "unlocked" as const,
          identity: makeIdentity(TEST_C_OLD),
        }),
        [],
      );
      const data = React.useMemo(() => ({ approvals }), [approvals]);
      const actions = React.useMemo(() => ({ refreshWalletState, announceNotice }), []);
      return React.createElement(
        PlatformAdapterProvider,
        { adapter: harness.adapter },
        React.createElement(
          WalletTestProvider,
          { auth, data, actions },
          React.createElement(ApproveDetailView),
        ),
      );
    }

    await act(async () => {
      env!.root.render(React.createElement(HarnessWrapper));
    });

    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);

    refreshWalletState.mockImplementationOnce(async () => {
      setExternalApprovals([
        makeApproval("apr_approve_1", "APPROVED_SETTLED", "2026-01-01T00:05:00Z"),
      ]);
    });

    const approveBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "approve-detail-sign-btn",
    )[0];
    expect(approveBtn).toBeDefined();

    await act(async () => {
      approveBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.submitApproval).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getApprovalItem).toHaveBeenCalledTimes(1);
    expect(harness.mocks.signAdminProof).toHaveBeenCalledTimes(1);
  });

  it("sends exactly 1 /api/v1/health call on handleSaveEndpoints with sync subscribeChanged and preserves cross-tab refreshes", async () => {
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
      emitSubscribeOnSave: "sync",
    });

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(SettingsView)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;

    // Click the Local (127.0.0.1:4000) preset button, then submit the endpoints form
    const localPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("127.0.0.1:4000"),
    )[0];
    expect(localPresetBtn).toBeDefined();

    await act(async () => {
      localPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    const endpointForm = env!.container.findAll(
      (el) =>
        el.tagName === "FORM" && el.findAll((child) => child.id === "settings-api-url").length > 0,
    )[0];
    expect(endpointForm).toBeDefined();

    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("http://127.0.0.1:4000", {
      signal: expect.any(AbortSignal),
      priority: "low",
    });
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "success",
        text: "Connected to http://127.0.0.1:4000 (Protocol 30).",
      },
    ]);

    // Error case: still 1 health check and preserves error toast
    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;
    harness.mocks.getHealth.mockRejectedValueOnce(new Error("Connection refused"));

    const prodPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("api.turqwallet.xyz"),
    )[0];
    expect(prodPresetBtn).toBeDefined();

    await act(async () => {
      prodPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "error",
        text: "Endpoint check failed: Connection refused",
      },
    ]);

    // Cross-tab endpoint update still refreshes health once
    harness.mocks.getHealth.mockClear();
    harness.mocks.getHealth.mockResolvedValueOnce(makeHealth(31));

    await act(async () => {
      harness.emitCrossTabEndpoints({
        apiUrl: "https://staging.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("https://staging.turqwallet.xyz", {
      signal: expect.any(AbortSignal),
      priority: "low",
    });
  });

  it("sends exactly 1 /api/v1/health call on handleSaveEndpoints with delayed storage.onChanged", async () => {
    const harness = createHarnessAdapter({
      surface: "sidepanel",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
      emitSubscribeOnSave: "after",
    });

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(SettingsView)),
        ),
      );
    });

    harness.mocks.getHealth.mockClear();
    harness.toastsRecorded.length = 0;

    const localPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("127.0.0.1:4000"),
    )[0];
    expect(localPresetBtn).toBeDefined();

    await act(async () => {
      localPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });

    const endpointForm = env!.container.findAll(
      (el) =>
        el.tagName === "FORM" && el.findAll((child) => child.id === "settings-api-url").length > 0,
    )[0];
    expect(endpointForm).toBeDefined();

    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    // Wait for delayed storage.onChanged timer to flush
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("http://127.0.0.1:4000", {
      signal: expect.any(AbortSignal),
    });
    expect(harness.toastsRecorded).toEqual([
      {
        kind: "success",
        text: "Connected to http://127.0.0.1:4000 (Protocol 30).",
      },
    ]);

    // Cross-tab update still triggers 1 health refresh
    harness.mocks.getHealth.mockClear();
    harness.mocks.getHealth.mockResolvedValueOnce(makeHealth(31));

    await act(async () => {
      harness.emitCrossTabEndpoints({
        apiUrl: "https://staging.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("https://staging.turqwallet.xyz", {
      signal: expect.any(AbortSignal),
      priority: "low",
    });
  });

  it("passes priority: 'low' on background startup and endpoint-change health checks but not on interactive refresh or endpoint save", async () => {
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
      emitSubscribeOnSave: "after",
    });
    let latestWallet: WalletActionsContextValue | null = null;
    function Capture() {
      latestWallet = useWalletActions();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(
            WalletProvider,
            null,
            React.createElement(Capture),
            React.createElement(SettingsView),
          ),
        ),
      );
    });

    // Startup background health check uses low priority
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith(undefined, {
      signal: expect.any(AbortSignal),
      priority: "low",
    });

    // Interactive refreshWalletState keeps default priority (signal only) and bypasses freshness cache
    harness.mocks.getHealth.mockClear();
    await act(async () => {
      await latestWallet!.refreshWalletState();
    });
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith(undefined, {
      signal: expect.any(AbortSignal),
    });

    // Interactive endpoint save keeps default priority (signal only) and bypasses freshness cache
    harness.mocks.getHealth.mockClear();
    const localPresetBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("127.0.0.1:4000"),
    )[0];
    expect(localPresetBtn).toBeDefined();
    await act(async () => {
      localPresetBtn!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    });
    const endpointForm = env!.container.findAll(
      (el) =>
        el.tagName === "FORM" && el.findAll((child) => child.id === "settings-api-url").length > 0,
    )[0];
    expect(endpointForm).toBeDefined();
    await act(async () => {
      endpointForm!.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("http://127.0.0.1:4000", {
      signal: expect.any(AbortSignal),
    });

    // Background cross-tab endpoint update uses low priority
    harness.mocks.getHealth.mockClear();
    await act(async () => {
      harness.emitCrossTabEndpoints({
        apiUrl: "https://staging.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
    });
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledWith("https://staging.turqwallet.xyz", {
      signal: expect.any(AbortSignal),
      priority: "low",
    });
  });

  it("exits loading and starts all 4 unlocked startup fetches before a pending getHealth settles", async () => {
    const events: string[] = [];
    const pendingHealth = createDeferred<HealthResponse>();
    const harness = createHarnessAdapter({ surface: "web" });

    harness.mocks.getHealth.mockImplementation(() => {
      events.push("getHealth:start");
      return pendingHealth.promise.then((h) => {
        events.push("getHealth:resolve");
        return h;
      });
    });
    harness.mocks.getAccount.mockImplementation(async (cAddress) => {
      events.push("getAccount");
      return makeAccount(cAddress);
    });
    harness.mocks.listApprovals.mockImplementation(async () => {
      events.push("listApprovals");
      return [];
    });
    harness.mocks.listAccountActivity.mockImplementation(async () => {
      events.push("listAccountActivity");
      return [];
    });
    harness.mocks.subscribeApprovalStream.mockImplementation(() => {
      events.push("subscribeApprovalStream");
      return () => {};
    });

    let latestAuth: WalletAuthContextValue | null = null;
    function CaptureAuth() {
      latestAuth = useWalletAuth();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(CaptureAuth)),
        ),
      );
    });

    // While getHealth is still pending, WalletProvider must already be unlocked and all 4 calls started
    expect(latestAuth!.status).toBe("unlocked");
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getAccount).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listApprovals).toHaveBeenCalledTimes(1);
    expect(harness.mocks.listAccountActivity).toHaveBeenCalledTimes(1);
    expect(harness.mocks.subscribeApprovalStream).toHaveBeenCalledTimes(1);
    expect(events).not.toContain("getHealth:resolve");

    await act(async () => {
      pendingHealth.resolve(makeHealth(30));
      await pendingHealth.promise;
    });

    expect(latestAuth!.health?.protocol_version).toBe(30);
    expect(events.indexOf("getAccount")).toBeLessThan(events.indexOf("getHealth:resolve"));
    expect(events.indexOf("listApprovals")).toBeLessThan(events.indexOf("getHealth:resolve"));
    expect(events.indexOf("listAccountActivity")).toBeLessThan(events.indexOf("getHealth:resolve"));
    expect(events.indexOf("subscribeApprovalStream")).toBeLessThan(
      events.indexOf("getHealth:resolve"),
    );
  });

  it("awaits extension.endpoints.load() before starting any network call", async () => {
    const events: string[] = [];
    const endpointsDeferred = createDeferred<RuntimeEndpointConfig>();
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
    });

    harness.adapter.extension!.endpoints!.load = vi.fn(() => {
      events.push("endpoints.load:start");
      return endpointsDeferred.promise.then((cfg) => {
        events.push("endpoints.load:resolve");
        return cfg;
      });
    });
    harness.mocks.getHealth.mockImplementation(async () => {
      events.push("getHealth");
      return makeHealth(30);
    });
    harness.mocks.getAccount.mockImplementation(async (cAddress) => {
      events.push("getAccount");
      return makeAccount(cAddress);
    });
    harness.mocks.listApprovals.mockImplementation(async () => {
      events.push("listApprovals");
      return [];
    });
    harness.mocks.listAccountActivity.mockImplementation(async () => {
      events.push("listAccountActivity");
      return [];
    });
    harness.mocks.subscribeApprovalStream.mockImplementation(() => {
      events.push("subscribeApprovalStream");
      return () => {};
    });

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement("div")),
        ),
      );
    });

    // No network calls may start before endpoints.load resolves
    expect(events).toEqual(["endpoints.load:start"]);
    expect(harness.mocks.getHealth).not.toHaveBeenCalled();
    expect(harness.mocks.getAccount).not.toHaveBeenCalled();
    expect(harness.mocks.subscribeApprovalStream).not.toHaveBeenCalled();

    await act(async () => {
      endpointsDeferred.resolve({
        apiUrl: "http://127.0.0.1:4000",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
      await endpointsDeferred.promise;
    });

    const loadResolveIdx = events.indexOf("endpoints.load:resolve");
    expect(loadResolveIdx).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("getHealth")).toBeGreaterThan(loadResolveIdx);
    expect(events.indexOf("getAccount")).toBeGreaterThan(loadResolveIdx);
    expect(events.indexOf("listApprovals")).toBeGreaterThan(loadResolveIdx);
    expect(events.indexOf("listAccountActivity")).toBeGreaterThan(loadResolveIdx);
    expect(events.indexOf("subscribeApprovalStream")).toBeGreaterThan(loadResolveIdx);
  });

  it("runs OnboardingStudio generateMnemonic immediately while getHealth is pending and deduplicates startup health", async () => {
    const pendingHealth = createDeferred<HealthResponse>();
    const harness = createHarnessAdapter({
      surface: "web",
      initialStatus: {
        status: "no_vault",
        identity: null,
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
      },
    });

    harness.mocks.getHealth.mockImplementation(() => pendingHealth.promise);
    const generateMnemonic = vi.fn(
      async () =>
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    );
    const previewIdentity = vi.fn(async () => makeIdentity(TEST_C_NEW));
    harness.adapter.services.cryptoWorker.generateMnemonic = generateMnemonic;
    harness.adapter.services.cryptoWorker.previewIdentity = previewIdentity;

    let showOnboarding = true;
    let triggerRender: (() => void) | null = null;
    function OnboardingGate() {
      const { status } = useWalletAuth();
      const [, setTick] = React.useState(0);
      triggerRender = () => setTick((t) => t + 1);
      if (status === "no_vault" && showOnboarding) {
        return React.createElement(OnboardingStudio);
      }
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(OnboardingGate)),
        ),
      );
    });

    // generateMnemonic ran while getHealth is still pending, and only 1 getHealth call was sent
    expect(generateMnemonic).toHaveBeenCalledTimes(1);
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(previewIdentity).not.toHaveBeenCalled();

    await act(async () => {
      pendingHealth.resolve(makeHealth(30));
      await pendingHealth.promise;
    });

    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
    expect(previewIdentity).toHaveBeenCalledTimes(1);

    // Remounting OnboardingStudio within the freshness window reuses cached health without another getHealth call
    showOnboarding = false;
    await act(async () => {
      triggerRender?.();
    });
    showOnboarding = true;
    await act(async () => {
      triggerRender?.();
    });
    expect(harness.mocks.getHealth).toHaveBeenCalledTimes(1);
  });

  it("aborts in-flight getHealth AbortSignal on WalletProvider unmount and on endpoint switch and ignores late resolutions", async () => {
    const firstHealth = createDeferred<HealthResponse>();
    const secondHealth = createDeferred<HealthResponse>();
    const seenSignals: Array<AbortSignal | undefined> = [];
    const harness = createHarnessAdapter({
      surface: "popup",
      withEndpoints: true,
      initialApiUrl: "https://api.turqwallet.xyz",
    });

    harness.mocks.getHealth.mockImplementation(
      (
        _baseUrl?: string,
        options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
      ) => {
        seenSignals.push(options?.signal);
        return seenSignals.length === 1 ? firstHealth.promise : secondHealth.promise;
      },
    );

    let latestAuth: WalletAuthContextValue | null = null;
    function CaptureAuth() {
      latestAuth = useWalletAuth();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(CaptureAuth)),
        ),
      );
    });

    expect(seenSignals).toHaveLength(1);
    expect(seenSignals[0]?.aborted).toBe(false);

    // Endpoint switch aborts the stale startup health signal
    await act(async () => {
      harness.emitCrossTabEndpoints({
        apiUrl: "https://staging.turqwallet.xyz",
        rpcUrl: "https://soroban-testnet.stellar.org",
        webAppUrl: "https://app.turqwallet.xyz",
      });
    });

    expect(seenSignals).toHaveLength(2);
    expect(seenSignals[0]?.aborted).toBe(true);
    expect(seenSignals[1]?.aborted).toBe(false);

    // Late resolution from aborted first endpoint is ignored
    await act(async () => {
      firstHealth.resolve(makeHealth(29));
      await firstHealth.promise;
    });
    expect(latestAuth!.health).toBeNull();

    // Unmounting WalletProvider aborts the active second health signal
    await act(async () => {
      env!.root.unmount();
    });
    expect(seenSignals[1]?.aborted).toBe(true);

    // Late resolution after unmount does not throw or update state
    secondHealth.resolve(makeHealth(31));
    await secondHealth.promise;
  });

  it("emits error toast on manual refresh failure, suppresses toast on background SSE failure with cached data, and preserves cached data", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarnessAdapter();
      let onSseReconnect: (() => void) | undefined;
      harness.mocks.subscribeApprovalStream.mockImplementation(
        (_cAddress, _signAdmin, _onEvent, _onError, onReconnect) => {
          onSseReconnect = onReconnect;
          return () => {};
        },
      );

      let latestActions: WalletActionsContextValue | null = null;
      let latestData: WalletDataContextValue | null = null;
      function Capture() {
        latestActions = useWalletActions();
        latestData = useWalletData();
        return null;
      }

      await act(async () => {
        env!.root.render(
          React.createElement(
            PlatformAdapterProvider,
            { adapter: harness.adapter },
            React.createElement(WalletProvider, null, React.createElement(Capture)),
          ),
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(latestData!.accountInfo?.c_address).toBe(TEST_C_OLD);
      expect(latestData!.accountStatus.loading).toBe(false);
      expect(latestData!.accountStatus.error).toBeNull();
      expect(latestData!.accountStatus.lastUpdatedAt).not.toBeNull();
      expect(latestData!.activityStatus.error).toBeNull();
      expect(latestData!.activityStatus.lastUpdatedAt).not.toBeNull();

      // 1. Background SSE refresh fails on activity while account succeeds ->
      //    updates activityStatus.error, preserves cached accountInfo, and emits 0 error toasts.
      harness.toastsRecorded.length = 0;
      harness.mocks.listAccountActivity.mockRejectedValueOnce(new Error("Activity backend down"));

      await act(async () => {
        onSseReconnect?.();
        await vi.advanceTimersByTimeAsync(250);
      });

      expect(latestData!.accountInfo?.c_address).toBe(TEST_C_OLD);
      expect(latestData!.accountStatus.error).toBeNull();
      expect(latestData!.activityStatus.loading).toBe(false);
      expect(latestData!.activityStatus.error).toContain("Activity backend down");
      expect(latestData!.activityStatus.lastUpdatedAt).not.toBeNull();
      expect(harness.toastsRecorded.filter((t) => t.kind === "error")).toEqual([]);

      // 2. Manual refresh fails on account ->
      //    updates accountStatus.error, preserves cached accountInfo, and fires announceNotice("error", ...).
      harness.toastsRecorded.length = 0;
      harness.mocks.getAccount.mockRejectedValueOnce(new Error("Balances endpoint unavailable"));

      await act(async () => {
        await latestActions!.refreshWalletState();
      });

      expect(latestData!.accountInfo?.c_address).toBe(TEST_C_OLD);
      expect(latestData!.accountStatus.loading).toBe(false);
      expect(latestData!.accountStatus.error).toContain("Balances endpoint unavailable");
      expect(latestData!.activityStatus.error).toBeNull();
      expect(harness.toastsRecorded).toHaveLength(1);
      expect(harness.toastsRecorded[0]?.kind).toBe("error");
      expect(harness.toastsRecorded[0]?.text).toContain("Balances endpoint unavailable");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets per-resource status on wipeVault and when active c_address changes", async () => {
    const harness = createHarnessAdapter();
    harness.mocks.listAccountActivity.mockRejectedValueOnce(new Error("Initial activity failure"));
    harness.adapter.services.cryptoWorker.wipeVault = vi.fn(async () => ({
      status: "no_vault" as const,
      identity: null,
      autoLockMinutes: 15,
      wasmVersion: "0.1.0",
    }));

    let latestActions: WalletActionsContextValue | null = null;
    let latestData: WalletDataContextValue | null = null;
    function Capture() {
      latestActions = useWalletActions();
      latestData = useWalletData();
      return null;
    }

    await act(async () => {
      env!.root.render(
        React.createElement(
          PlatformAdapterProvider,
          { adapter: harness.adapter },
          React.createElement(WalletProvider, null, React.createElement(Capture)),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(latestData!.activityStatus.error).toContain("Initial activity failure");
    expect(latestData!.accountStatus.lastUpdatedAt).not.toBeNull();

    // Changing active c_address via deployCurrentAccount resets prior status before new load
    const nextAccountDeferred = createDeferred<AccountInfoResponse>();
    harness.mocks.getAccount.mockImplementationOnce(() => nextAccountDeferred.promise);
    harness.mocks.deployAccount.mockResolvedValueOnce({
      c_address: TEST_C_NEW,
      factory_contract_id: TEST_FACTORY,
      deployed: true,
      already_deployed: false,
      tx_hash: "tx_rebind",
    });

    await act(async () => {
      await latestActions!.deployCurrentAccount();
    });

    expect(latestData!.accountStatus.loading).toBe(true);
    expect(latestData!.accountStatus.error).toBeNull();
    expect(latestData!.accountStatus.lastUpdatedAt).toBeNull();
    expect(latestData!.activityStatus.error).toBeNull();

    nextAccountDeferred.resolve(makeAccount(TEST_C_NEW, true));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(latestData!.accountStatus.loading).toBe(false);
    expect(latestData!.accountStatus.lastUpdatedAt).not.toBeNull();

    // Wiping vault resets all three resource statuses to INITIAL_RESOURCE_STATUS
    await act(async () => {
      await latestActions!.wipeVault();
    });

    expect(latestData!.accountStatus).toEqual(INITIAL_RESOURCE_STATUS);
    expect(latestData!.activityStatus).toEqual(INITIAL_RESOURCE_STATUS);
    expect(latestData!.approvalsStatus).toEqual(INITIAL_RESOURCE_STATUS);
  });
});
