"use client";

import type { xdr } from "@stellar/stellar-sdk";
import { WalletClientError, formatWalletError } from "@turq/wallet-core/error-catalog";
import type {
  ResourceSettlement,
  WalletDataRefreshOptions,
  WalletDataRefreshResult,
  WalletRefreshSource,
} from "@turq/wallet-core/wallet-refresh";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ToastViewport } from "../components/toast-viewport";
import {
  LiveAnnouncerProvider,
  type LiveAnnouncerContextValue,
  type LiveRegionPoliteness,
} from "./live-announcer";
import { usePlatformServices } from "./platform-adapter";
import type {
  AccountInfoResponse,
  AnnounceNoticeOptions,
  ApprovalSummary,
  DeployAccountResponse,
  HealthResponse,
  PublicWalletIdentity,
  RiskFlag,
  RuntimeEndpointConfig,
  SponsorTxResponse,
  ToastKind,
  ToastMessage,
  VaultStatusSnapshot,
  VaultWorkerStatus,
  WalletActivityItem,
  WalletSurface,
} from "../types";

export type ApprovalModalTarget = {
  mode: "user";
  originLabel: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  summary: string;
  balanceDeltaLabel: string;
  riskFlags?: RiskFlag[];
  resolve: (res: SponsorTxResponse | null) => void;
};

export interface UserApprovalInput {
  originLabel: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  summary: string;
  balanceDeltaLabel: string;
  riskFlags?: RiskFlag[];
}

export type { AnnounceNoticeOptions, ToastKind, ToastMessage };

export interface WalletAuthContextValue {
  surface: WalletSurface;
  isCompact: boolean;
  status: VaultWorkerStatus | "loading";
  identity: PublicWalletIdentity | null;
  autoLockMinutes: number;
  wasmVersion: string;
  health: HealthResponse | null;
  endpoints: RuntimeEndpointConfig | null;
  factoryContractId: string | null;
  pulseContractId: string | null;
  relayerGAddress: string | null;
  onboardingCompletePending: boolean;
}

export interface ResourceStatus {
  loading: boolean;
  error: string | null;
  lastUpdatedAt: number | null;
}

export const INITIAL_RESOURCE_STATUS: ResourceStatus = Object.freeze({
  loading: false,
  error: null,
  lastUpdatedAt: null,
});

function updateResourceStatus(prev: ResourceStatus, next: ResourceStatus): ResourceStatus {
  if (
    prev.loading === next.loading &&
    prev.error === next.error &&
    prev.lastUpdatedAt === next.lastUpdatedAt
  ) {
    return prev;
  }
  return next;
}

function setLoadingResourceStatus(prev: ResourceStatus): ResourceStatus {
  return updateResourceStatus(prev, {
    loading: true,
    error: null,
    lastUpdatedAt: prev.lastUpdatedAt,
  });
}

function applySettledResourceStatus<T>(
  prev: ResourceStatus,
  settlement: ResourceSettlement<T>,
  now: number,
  formatError: (err: unknown) => string,
): ResourceStatus {
  if (settlement.status === "fulfilled") {
    return updateResourceStatus(prev, {
      loading: false,
      error: null,
      lastUpdatedAt: now,
    });
  }
  if (settlement.status === "rejected") {
    return updateResourceStatus(prev, {
      loading: false,
      error: formatError(settlement.reason),
      lastUpdatedAt: prev.lastUpdatedAt,
    });
  }
  return updateResourceStatus(prev, {
    loading: false,
    error: prev.error,
    lastUpdatedAt: prev.lastUpdatedAt,
  });
}

export interface WalletDataContextValue {
  accountInfo: AccountInfoResponse | null;
  approvals: ApprovalSummary[];
  pendingCount: number;
  activity: WalletActivityItem[];
  accountStatus: ResourceStatus;
  activityStatus: ResourceStatus;
  approvalsStatus: ResourceStatus;
}

export interface WalletUiContextValue {
  modalTarget: ApprovalModalTarget | null;
  freezeModalOpen: boolean;
  receiveModalOpen: boolean;
  tourOpen: boolean;
}

export interface WalletActionsContextValue {
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
  announceLive?: (politeness: LiveRegionPoliteness, text: string) => void;
  ensureHealth: (
    baseUrl?: string,
    options?: { throwOnError?: boolean; priority?: "high" | "low" | "auto" },
  ) => Promise<HealthResponse | null>;
  refreshHealth: (
    baseUrl?: string,
    options?: { throwOnError?: boolean; priority?: "high" | "low" | "auto" },
  ) => Promise<HealthResponse | null>;
  refreshWalletState: () => Promise<void>;
  refreshEndpoints: () => Promise<RuntimeEndpointConfig | null>;
  unlock: (passphrase: string) => Promise<void>;
  lock: () => Promise<void>;
  wipeVault: () => Promise<void>;
  rekeyVault: (mnemonicPhrase: string, passphrase?: string) => Promise<VaultStatusSnapshot>;
  setAutoLockMinutes: (minutes: number) => Promise<void>;
  createOrRestoreAndDeploy: (params: {
    mnemonicPhrase: string;
    passphrase: string;
    holdReadyStep?: boolean;
  }) => Promise<DeployAccountResponse>;
  finishOnboarding: (options?: { startTour?: boolean }) => void;
  startTour: () => void;
  closeTour: () => void;
  openReceiveModal: () => void;
  closeReceiveModal: () => void;
  fundFromFaucet: () => Promise<void>;
  deployCurrentAccount: () => Promise<DeployAccountResponse>;
  requestTxApproval: (input: UserApprovalInput) => Promise<SponsorTxResponse | null>;
  closeApprovalModal: () => void;
  completeUserApproval: (receipt: SponsorTxResponse) => Promise<void>;
  openFreezeModal: () => void;
  closeFreezeModal: () => void;
  consumeFullActionTrigger?: () => Element | null;
}

const TOUR_STORAGE_KEY = "turq_tour_v1_done";

function normalizeApiUrl(url: string | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

function readTourCompleted(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function markTourCompleted() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export const WalletAuthContext = createContext<WalletAuthContextValue | null>(null);
export const WalletDataContext = createContext<WalletDataContextValue | null>(null);
export const WalletUiContext = createContext<WalletUiContextValue | null>(null);
export const WalletActionsContext = createContext<WalletActionsContextValue | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const { surface: surfaceAdapter, extension, services } = usePlatformServices();
  const { surface, isCompact } = surfaceAdapter;
  const {
    api: turqApi,
    formatActionableError,
    isApiError,
    cryptoWorker,
    loadStellarXdr,
    stroops,
    toastQueue,
    walletRefresh,
  } = services;

  const [status, setStatus] = useState<VaultWorkerStatus | "loading">("loading");
  const [identity, setIdentity] = useState<PublicWalletIdentity | null>(null);
  const [autoLockMinutes, setAutoLockMinutesState] = useState<number>(15);
  const [wasmVersion, setWasmVersion] = useState<string>("0.1.0");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [endpoints, setEndpoints] = useState<RuntimeEndpointConfig | null>(null);
  const [accountInfo, setAccountInfo] = useState<AccountInfoResponse | null>(null);
  const [approvals, setApprovals] = useState<ApprovalSummary[]>([]);
  const [activity, setActivity] = useState<WalletActivityItem[]>([]);
  const [accountStatus, setAccountStatus] = useState<ResourceStatus>(INITIAL_RESOURCE_STATUS);
  const [activityStatus, setActivityStatus] = useState<ResourceStatus>(INITIAL_RESOURCE_STATUS);
  const [approvalsStatus, setApprovalsStatus] = useState<ResourceStatus>(INITIAL_RESOURCE_STATUS);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [modalTarget, setModalTarget] = useState<ApprovalModalTarget | null>(null);
  const [freezeModalOpen, setFreezeModalOpen] = useState(false);
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [onboardingCompletePending, setOnboardingCompletePending] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);

  const modalRef = useRef<ApprovalModalTarget | null>(null);
  const freezeModalOpenRef = useRef(freezeModalOpen);
  const fullActionTriggerRef = useRef<Element | null>(null);
  const toastSeqRef = useRef(0);
  const liveAnnouncerFnRef = useRef<LiveAnnouncerContextValue["announceLive"] | null>(null);
  const registerLiveAnnouncer = useCallback(
    (fn: LiveAnnouncerContextValue["announceLive"] | null) => {
      liveAnnouncerFnRef.current = fn;
    },
    [],
  );
  const announceLive = useCallback((politeness: LiveRegionPoliteness, text: string) => {
    liveAnnouncerFnRef.current?.(politeness, text);
  }, []);
  const endpointsRef = useRef<RuntimeEndpointConfig | null>(null);
  const statusRef = useRef<VaultWorkerStatus | "loading">(status);
  const activeCAddressRef = useRef<string | null>(identity?.c_address ?? null);
  const identityRef = useRef<PublicWalletIdentity | null>(identity);
  const healthRef = useRef<HealthResponse | null>(health);
  const accountInfoRef = useRef<AccountInfoResponse | null>(accountInfo);
  const factoryContractIdRef = useRef<string | null>(null);

  useEffect(() => {
    modalRef.current = modalTarget;
  }, [modalTarget]);

  useEffect(() => {
    freezeModalOpenRef.current = freezeModalOpen;
  }, [freezeModalOpen]);

  const announceNotice = useCallback(
    (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => {
      const now = Date.now();
      const id = `toast_${++toastSeqRef.current}_${now}`;
      setToasts((prev) =>
        toastQueue.enqueueToast(prev, {
          id,
          kind,
          text,
          action: options?.action,
          durationMs: options?.durationMs,
          createdAt: now,
        }),
      );
    },
    [toastQueue],
  );

  const dismissToast = useCallback(
    (id: string) => {
      setToasts((prev) => toastQueue.removeToast(prev, id));
    },
    [toastQueue],
  );

  const healthLoader = useMemo(
    () =>
      walletRefresh.createHealthLoader({
        getHealth: (baseUrl, options) => turqApi.getHealth(baseUrl, options),
        getBaseUrl: () => services.runtime?.getTurqApiBaseUrl?.(),
        onHealth: setHealth,
      }),
    [services.runtime, turqApi, walletRefresh],
  );

  useEffect(() => () => healthLoader.cancel(), [healthLoader]);

  const ensureHealth = useCallback(
    async (
      baseUrl?: string,
      options?: { throwOnError?: boolean; priority?: "high" | "low" | "auto" },
    ): Promise<HealthResponse | null> => {
      try {
        const next = await healthLoader.ensureHealth(
          baseUrl,
          options?.priority ? { priority: options.priority } : undefined,
        );
        healthRef.current = next;
        return next;
      } catch (err) {
        if (options?.throwOnError) {
          throw err;
        }
        return null;
      }
    },
    [healthLoader],
  );

  const refreshHealth = useCallback(
    async (
      baseUrl?: string,
      options?: { throwOnError?: boolean; priority?: "high" | "low" | "auto" },
    ): Promise<HealthResponse | null> => {
      try {
        const next = await healthLoader.refreshHealth(
          baseUrl,
          options?.priority ? { priority: options.priority } : undefined,
        );
        healthRef.current = next;
        return next;
      } catch (err) {
        if (options?.throwOnError) {
          throw err;
        }
        return null;
      }
    },
    [healthLoader],
  );

  const refreshEndpoints = useCallback(async (): Promise<RuntimeEndpointConfig | null> => {
    if (!extension?.endpoints) return null;
    const loaded = await extension.endpoints.load();
    endpointsRef.current = loaded;
    setEndpoints(loaded);
    return loaded;
  }, [extension]);

  const handleRefreshStart = useCallback((source: WalletRefreshSource) => {
    if (source === "initial" || source === "manual") {
      setAccountStatus(setLoadingResourceStatus);
      setApprovalsStatus(setLoadingResourceStatus);
      setActivityStatus(setLoadingResourceStatus);
    }
  }, []);

  const handleRefreshSettled = useCallback(
    (result: WalletDataRefreshResult) => {
      const now = Date.now();
      setAccountStatus((prev) =>
        applySettledResourceStatus(prev, result.account, now, formatActionableError),
      );
      setApprovalsStatus((prev) =>
        applySettledResourceStatus(prev, result.approvals, now, formatActionableError),
      );
      setActivityStatus((prev) =>
        applySettledResourceStatus(prev, result.activity, now, formatActionableError),
      );
    },
    [formatActionableError],
  );

  const walletRefresher = useMemo(
    () =>
      walletRefresh.createWalletDataRefresher({
        getAccount: (cAddress, signal) => turqApi.getAccount(cAddress, signal),
        listApprovals: (cAddress, approvalStatus, signal) =>
          turqApi.listApprovals(
            cAddress,
            (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
            approvalStatus,
            signal,
          ),
        listAccountActivity: (cAddress, limit, signal) =>
          turqApi.listAccountActivity(cAddress, limit, signal),
        onAccount: setAccountInfo,
        onApprovals: (nextApprovals) => {
          setApprovals(nextApprovals);
          if (extension?.badge) {
            const count = nextApprovals.filter((a) => a.status === "PENDING_APPROVAL").length;
            void extension.badge.syncCount(count);
          }
        },
        onActivity: setActivity,
        onStart: handleRefreshStart,
        onSettled: handleRefreshSettled,
      }),
    [cryptoWorker, extension, handleRefreshSettled, handleRefreshStart, turqApi, walletRefresh],
  );

  useEffect(() => () => walletRefresher.cancel(), [walletRefresher]);

  const refreshWalletData = useCallback(
    (cAddress: string, options?: WalletDataRefreshOptions) =>
      walletRefresher.refresh(cAddress, options),
    [walletRefresher],
  );

  const refreshWalletState = useCallback(async () => {
    const currentCAddress = identityRef.current?.c_address;
    if (currentCAddress) {
      const [, result] = await Promise.all([
        refreshHealth(),
        refreshWalletData(currentCAddress, { source: "manual" }),
      ]);
      if (result.stale) {
        return;
      }
      const firstFailure =
        result.account.status === "rejected"
          ? result.account.reason
          : result.approvals.status === "rejected"
            ? result.approvals.reason
            : result.activity.status === "rejected"
              ? result.activity.reason
              : null;
      if (firstFailure !== null) {
        announceNotice("error", formatActionableError(firstFailure));
      }
      return;
    }
    const h = await refreshHealth();
    if (!h) {
      announceNotice(
        "error",
        formatWalletError(
          extension?.endpoints ? "EXTENSION_ENDPOINT_UNREACHABLE" : "NETWORK_UNREACHABLE",
        ),
      );
    }
  }, [announceNotice, extension, formatActionableError, refreshHealth, refreshWalletData]);

  useEffect(() => {
    let active = true;

    const unsubAutoLock = cryptoWorker.onAutoLock((snap) => {
      if (!active) return;
      identityRef.current = snap.identity;
      setStatus(snap.status);
      setIdentity(snap.identity);
      setAutoLockMinutesState(snap.autoLockMinutes);
      announceNotice("info", "Session locked after inactivity.");
    });

    const unsubSession = extension?.session?.subscribeEvents({
      onLocked: () => {
        if (!active) return;
        void cryptoWorker.getStatus().then((snap) => {
          if (!active) return;
          identityRef.current = snap.identity;
          setStatus(snap.status);
          setIdentity(snap.identity);
          setAutoLockMinutesState(snap.autoLockMinutes);
        });
      },
      onChanged: () => {
        if (!active) return;
        void cryptoWorker.getStatus().then((snap) => {
          if (!active) return;
          identityRef.current = snap.identity;
          setStatus(snap.status);
          setIdentity(snap.identity);
          setAutoLockMinutesState(snap.autoLockMinutes);
        });
      },
    });

    const unsubEndpoints = extension?.endpoints?.subscribeChanged((next) => {
      if (!active) return;
      const prevUrl = normalizeApiUrl(endpointsRef.current?.apiUrl);
      const nextUrl = normalizeApiUrl(next.apiUrl);
      endpointsRef.current = next;
      setEndpoints(next);
      if (nextUrl !== prevUrl) {
        healthLoader.cancel(prevUrl);
        void healthLoader.refreshHealth(next.apiUrl, { priority: "low" }).catch(() => null);
      }
    });

    void (async () => {
      const statusPromise = cryptoWorker.getStatus().then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
      if (extension?.endpoints) {
        const loaded = await extension.endpoints.load();
        if (!active) return;
        endpointsRef.current = loaded;
        setEndpoints(loaded);
      }
      void ensureHealth(undefined, { priority: "low" });
      const snapRes = await statusPromise;
      if (!active) return;
      if (snapRes.status === "fulfilled") {
        identityRef.current = snapRes.value.identity;
        setStatus(snapRes.value.status);
        setIdentity(snapRes.value.identity);
        setAutoLockMinutesState(snapRes.value.autoLockMinutes);
        setWasmVersion(snapRes.value.wasmVersion);
      } else {
        setStatus("no_vault");
      }
    })();

    return () => {
      active = false;
      unsubAutoLock();
      unsubSession?.();
      unsubEndpoints?.();
    };
  }, [announceNotice, cryptoWorker, ensureHealth, extension, healthLoader]);

  const activeCAddress = identity?.c_address ?? null;
  const [prevActiveCAddress, setPrevActiveCAddress] = useState<string | null>(activeCAddress);
  if (prevActiveCAddress !== activeCAddress) {
    setPrevActiveCAddress(activeCAddress);
    setAccountStatus(INITIAL_RESOURCE_STATUS);
    setActivityStatus(INITIAL_RESOURCE_STATUS);
    setApprovalsStatus(INITIAL_RESOURCE_STATUS);
  }

  useEffect(() => {
    statusRef.current = status;
    activeCAddressRef.current = activeCAddress;
  }, [activeCAddress, status]);

  useEffect(() => {
    if (status !== "unlocked" || !activeCAddress || surface === "confirm") return;
    void refreshWalletData(activeCAddress, { source: "initial" });
    const scheduler = walletRefresh.createSseRefreshScheduler({
      onRefresh: () => refreshWalletData(activeCAddress, { source: "background" }),
    });
    const unsubscribe = turqApi.subscribeApprovalStream(
      activeCAddress,
      (m, p, b) => cryptoWorker.signAdminProof(m, p, b),
      (ev) => {
        scheduler.schedule();
        if (ev.status === "PENDING_APPROVAL") {
          announceNotice("info", `New AI assistant request waiting: ${ev.summary}`, {
            action: { label: "Review", href: "/agents" },
          });
        }
      },
      undefined,
      () => {
        scheduler.schedule();
      },
    );
    return () => {
      scheduler.dispose();
      unsubscribe();
      walletRefresher.cancel();
    };
  }, [
    activeCAddress,
    announceNotice,
    cryptoWorker,
    endpoints?.apiUrl,
    refreshWalletData,
    status,
    surface,
    turqApi,
    walletRefresh,
    walletRefresher,
  ]);

  const [derivedFactory, setDerivedFactory] = useState<{
    relayerAddress: string;
    factoryId: string;
  } | null>(null);

  useEffect(() => {
    if (health?.factory_contract_id || !health?.relayer_address) {
      return;
    }
    const relayerAddress = health.relayer_address;
    let active = true;
    void loadStellarXdr()
      .then(({ deriveBootstrapFactoryId }) => {
        if (!active) return;
        try {
          const factoryId = deriveBootstrapFactoryId(
            relayerAddress,
            stroops.STELLAR_TESTNET_PASSPHRASE,
          );
          setDerivedFactory({ relayerAddress, factoryId });
        } catch {
          setDerivedFactory(null);
        }
      })
      .catch(() => {
        if (active) setDerivedFactory(null);
      });
    return () => {
      active = false;
    };
  }, [health?.factory_contract_id, health?.relayer_address, loadStellarXdr, stroops]);

  const factoryContractId = useMemo(() => {
    if (health?.factory_contract_id) return health.factory_contract_id;
    if (
      health?.relayer_address &&
      derivedFactory &&
      derivedFactory.relayerAddress === health.relayer_address
    ) {
      return derivedFactory.factoryId;
    }
    return identity?.factory_contract_id ?? null;
  }, [
    derivedFactory,
    health?.factory_contract_id,
    health?.relayer_address,
    identity?.factory_contract_id,
  ]);

  const pulseContractId = health?.pulse_contract_id ?? null;
  const relayerGAddress = health?.relayer_address ?? null;

  useEffect(() => {
    identityRef.current = identity;
    healthRef.current = health;
    accountInfoRef.current = accountInfo;
    factoryContractIdRef.current = factoryContractId;
  }, [accountInfo, factoryContractId, health, identity]);

  const unlock = useCallback(
    async (passphrase: string) => {
      const snap = await cryptoWorker.unlockVault(passphrase);
      identityRef.current = snap.identity;
      setStatus(snap.status);
      setIdentity(snap.identity);
      setAutoLockMinutesState(snap.autoLockMinutes);
      setWasmVersion(snap.wasmVersion);
    },
    [cryptoWorker],
  );

  const lock = useCallback(async () => {
    const snap = await cryptoWorker.lockVault();
    identityRef.current = snap.identity;
    setStatus(snap.status);
    setIdentity(snap.identity);
    setOnboardingCompletePending(false);
    setTourOpen(false);
    setReceiveModalOpen(false);
    fullActionTriggerRef.current = null;
  }, [cryptoWorker]);

  const wipeVault = useCallback(async () => {
    const snap = await cryptoWorker.wipeVault();
    identityRef.current = snap.identity;
    accountInfoRef.current = null;
    setStatus(snap.status);
    setIdentity(snap.identity);
    setAccountInfo(null);
    setApprovals([]);
    setActivity([]);
    setAccountStatus(INITIAL_RESOURCE_STATUS);
    setActivityStatus(INITIAL_RESOURCE_STATUS);
    setApprovalsStatus(INITIAL_RESOURCE_STATUS);
    setOnboardingCompletePending(false);
    setTourOpen(false);
    setReceiveModalOpen(false);
    fullActionTriggerRef.current = null;
    if (extension?.badge) {
      void extension.badge.syncCount(0);
    }
    announceNotice("info", "Wallet removed from this browser.");
  }, [announceNotice, cryptoWorker, extension]);

  const setAutoLockMinutes = useCallback(
    async (minutes: number) => {
      const snap = await cryptoWorker.setAutoLockMinutes(minutes);
      setAutoLockMinutesState(snap.autoLockMinutes);
      announceNotice("info", `Auto-lock set to ${minutes} minutes.`, { durationMs: 3000 });
    },
    [announceNotice, cryptoWorker],
  );

  const rekeyVault = useCallback(
    async (mnemonicPhrase: string, passphrase?: string): Promise<VaultStatusSnapshot> => {
      const snap = await cryptoWorker.rekeyVault(mnemonicPhrase, passphrase);
      identityRef.current = snap.identity;
      setStatus(snap.status);
      setIdentity(snap.identity);
      setAutoLockMinutesState(snap.autoLockMinutes);
      setWasmVersion(snap.wasmVersion);
      if (snap.identity?.c_address) {
        await refreshWalletData(snap.identity.c_address, { source: "initial" });
      }
      return snap;
    },
    [cryptoWorker, refreshWalletData],
  );

  const createOrRestoreAndDeploy = useCallback(
    async (params: { mnemonicPhrase: string; passphrase: string; holdReadyStep?: boolean }) => {
      let currentHealth = healthRef.current;
      if (!currentHealth) {
        currentHealth = await refreshHealth();
      }
      if (!currentHealth) {
        throw new WalletClientError(
          extension?.endpoints ? "EXTENSION_ENDPOINT_UNREACHABLE" : "NETWORK_UNREACHABLE",
        );
      }
      let resolvedFactory = currentHealth.factory_contract_id;
      if (!resolvedFactory) {
        const { deriveBootstrapFactoryId } = await loadStellarXdr();
        resolvedFactory = deriveBootstrapFactoryId(
          currentHealth.relayer_address,
          stroops.STELLAR_TESTNET_PASSPHRASE,
        );
      }

      const snap = await cryptoWorker.createOrImportVault({
        mnemonicPhrase: params.mnemonicPhrase,
        passphrase: params.passphrase,
        factoryCAddress: resolvedFactory,
        networkPassphrase: stroops.STELLAR_TESTNET_PASSPHRASE,
      });
      if (!snap.identity) {
        throw new Error("Failed deriving wallet identity");
      }

      const deployed = await turqApi.deployAccount(snap.identity.public_key_hex);
      let updatedIdentity: PublicWalletIdentity = {
        ...snap.identity,
        c_address: deployed.c_address,
        factory_contract_id: deployed.factory_contract_id,
      };
      if (
        deployed.c_address !== snap.identity.c_address ||
        deployed.factory_contract_id !== resolvedFactory
      ) {
        const rebound = await cryptoWorker.rebindFactory(
          deployed.factory_contract_id,
          stroops.STELLAR_TESTNET_PASSPHRASE,
        );
        if (rebound.identity) {
          updatedIdentity = rebound.identity;
        }
      }
      if (extension?.onboardingDraft) {
        await extension.onboardingDraft.clear();
      }
      const willTriggerActiveEffect =
        surface !== "confirm" &&
        snap.status === "unlocked" &&
        (statusRef.current !== "unlocked" ||
          activeCAddressRef.current !== updatedIdentity.c_address);

      identityRef.current = updatedIdentity;
      setOnboardingCompletePending(Boolean(params.holdReadyStep));
      setStatus(snap.status);
      setIdentity(updatedIdentity);
      setWasmVersion(snap.wasmVersion);
      setAutoLockMinutesState(snap.autoLockMinutes);

      if (willTriggerActiveEffect) {
        await refreshHealth();
      } else {
        await Promise.all([
          refreshHealth(),
          refreshWalletData(updatedIdentity.c_address, { source: "initial" }),
        ]);
      }
      if (!params.holdReadyStep) {
        announceNotice(
          "success",
          deployed.already_deployed
            ? "Wallet restored and ready."
            : "Your new quantum-safe wallet is ready.",
        );
      }
      return deployed;
    },
    [
      announceNotice,
      cryptoWorker,
      extension,
      refreshHealth,
      refreshWalletData,
      loadStellarXdr,
      stroops,
      surface,
      turqApi,
    ],
  );

  const finishOnboarding = useCallback((options?: { startTour?: boolean }) => {
    setOnboardingCompletePending(false);
    if (options?.startTour && !readTourCompleted()) {
      setTourOpen(true);
    } else if (options?.startTour === false) {
      markTourCompleted();
      setTourOpen(false);
    }
  }, []);

  const startTour = useCallback(() => {
    setTourOpen(true);
  }, []);

  const closeTour = useCallback(() => {
    markTourCompleted();
    setTourOpen(false);
  }, []);

  const openReceiveModal = useCallback(() => setReceiveModalOpen(true), []);
  const closeReceiveModal = useCallback(() => setReceiveModalOpen(false), []);

  const deployCurrentAccount = useCallback(async () => {
    const currentIdentity = identityRef.current;
    if (!currentIdentity?.public_key_hex) {
      throw new WalletClientError("WALLET_LOCKED");
    }
    const deployed = await turqApi.deployAccount(currentIdentity.public_key_hex);
    let updatedIdentity: PublicWalletIdentity = {
      ...currentIdentity,
      c_address: deployed.c_address,
      factory_contract_id: deployed.factory_contract_id,
    };
    if (
      deployed.c_address !== currentIdentity.c_address ||
      deployed.factory_contract_id !== currentIdentity.factory_contract_id
    ) {
      const rebound = await cryptoWorker.rebindFactory(
        deployed.factory_contract_id,
        stroops.STELLAR_TESTNET_PASSPHRASE,
      );
      if (rebound.identity) {
        updatedIdentity = rebound.identity;
      }
    }
    const willTriggerActiveEffect =
      surface !== "confirm" &&
      statusRef.current === "unlocked" &&
      activeCAddressRef.current !== updatedIdentity.c_address;

    identityRef.current = updatedIdentity;
    setIdentity(updatedIdentity);
    if (willTriggerActiveEffect) {
      await refreshHealth();
    } else {
      await Promise.all([
        refreshHealth(),
        refreshWalletData(updatedIdentity.c_address, { source: "background" }),
      ]);
    }
    return deployed;
  }, [cryptoWorker, refreshHealth, refreshWalletData, stroops, surface, turqApi]);

  const fundFromFaucet = useCallback(async () => {
    const currentIdentity = identityRef.current;
    if (!currentIdentity?.c_address) return;
    let targetAddress = currentIdentity.c_address;
    const currentFactoryId = factoryContractIdRef.current;
    const currentAccountInfo = accountInfoRef.current;
    const factoryMismatch = Boolean(
      currentIdentity.factory_contract_id &&
      currentFactoryId &&
      currentIdentity.factory_contract_id !== currentFactoryId,
    );
    const undeployedOrUnregistered =
      factoryMismatch ||
      !currentAccountInfo ||
      !currentAccountInfo.deployed ||
      !currentAccountInfo.ml_dsa_public_key_hex;

    if (undeployedOrUnregistered) {
      const deployed = await deployCurrentAccount();
      targetAddress = deployed.c_address;
    }

    let res;
    try {
      res = await turqApi.fundAccount(targetAddress);
    } catch (err) {
      if (isApiError(err) && err.code === "ACCOUNT_NOT_DEPLOYED") {
        const deployed = await deployCurrentAccount();
        targetAddress = deployed.c_address;
        res = await turqApi.fundAccount(targetAddress);
      } else {
        throw err;
      }
    }

    await refreshWalletData(targetAddress, { source: "background" });
    announceNotice(
      "success",
      `Added ${stroops.formatFriendlyAmount(res.amount_stroops)} Testnet XLM to your wallet.`,
      {
        action: {
          label: "View receipt",
          href: stroops.stellarLabTxUrl(res.tx_hash),
          external: true,
        },
      },
    );
  }, [announceNotice, deployCurrentAccount, isApiError, refreshWalletData, stroops, turqApi]);

  const captureFullActionTrigger = useCallback(() => {
    if (typeof document === "undefined") return;
    if (modalRef.current?.mode === "user" || freezeModalOpenRef.current) return;
    fullActionTriggerRef.current = document.activeElement;
  }, []);

  const consumeFullActionTrigger = useCallback((): Element | null => {
    const trigger = fullActionTriggerRef.current;
    fullActionTriggerRef.current = null;
    return trigger;
  }, []);

  const requestTxApproval = useCallback(
    (input: UserApprovalInput) => {
      captureFullActionTrigger();
      return new Promise<SponsorTxResponse | null>((resolve) => {
        const nextTarget: ApprovalModalTarget = {
          mode: "user",
          ...input,
          resolve,
        };
        modalRef.current = nextTarget;
        setModalTarget(nextTarget);
      });
    },
    [captureFullActionTrigger],
  );

  const closeApprovalModal = useCallback(() => {
    const cur = modalRef.current;
    if (cur) {
      modalRef.current = null;
      cur.resolve(null);
      setModalTarget(null);
    }
  }, []);

  const completeUserApproval = useCallback(
    async (receipt: SponsorTxResponse) => {
      const cur = modalRef.current;
      if (!cur || cur.mode !== "user") return;
      const currentCAddress = identityRef.current?.c_address;
      if (currentCAddress) {
        await refreshWalletData(currentCAddress, { source: "background" });
      }
      modalRef.current = null;
      cur.resolve(receipt);
      setModalTarget(null);
    },
    [refreshWalletData],
  );

  const openFreezeModal = useCallback(() => {
    captureFullActionTrigger();
    freezeModalOpenRef.current = true;
    setFreezeModalOpen(true);
  }, [captureFullActionTrigger]);

  const closeFreezeModal = useCallback(() => {
    freezeModalOpenRef.current = false;
    setFreezeModalOpen(false);
  }, []);

  const pendingCount = useMemo(
    () => approvals.filter((a) => a.status === "PENDING_APPROVAL").length,
    [approvals],
  );

  const authValue = useMemo<WalletAuthContextValue>(
    () => ({
      surface,
      isCompact,
      status,
      identity,
      autoLockMinutes,
      wasmVersion,
      health,
      endpoints,
      factoryContractId,
      pulseContractId,
      relayerGAddress,
      onboardingCompletePending,
    }),
    [
      autoLockMinutes,
      endpoints,
      factoryContractId,
      health,
      identity,
      isCompact,
      onboardingCompletePending,
      pulseContractId,
      relayerGAddress,
      status,
      surface,
      wasmVersion,
    ],
  );

  const dataValue = useMemo<WalletDataContextValue>(
    () => ({
      accountInfo,
      approvals,
      pendingCount,
      activity,
      accountStatus,
      activityStatus,
      approvalsStatus,
    }),
    [
      accountInfo,
      accountStatus,
      activity,
      activityStatus,
      approvals,
      approvalsStatus,
      pendingCount,
    ],
  );

  const uiValue = useMemo<WalletUiContextValue>(
    () => ({
      modalTarget,
      freezeModalOpen,
      receiveModalOpen,
      tourOpen,
    }),
    [freezeModalOpen, modalTarget, receiveModalOpen, tourOpen],
  );

  const actionsValue = useMemo<WalletActionsContextValue>(
    () => ({
      announceNotice,
      announceLive,
      ensureHealth,
      refreshHealth,
      refreshWalletState,
      refreshEndpoints,
      unlock,
      lock,
      wipeVault,
      rekeyVault,
      setAutoLockMinutes,
      createOrRestoreAndDeploy,
      finishOnboarding,
      startTour,
      closeTour,
      openReceiveModal,
      closeReceiveModal,
      fundFromFaucet,
      deployCurrentAccount,
      requestTxApproval,
      closeApprovalModal,
      completeUserApproval,
      openFreezeModal,
      closeFreezeModal,
      consumeFullActionTrigger,
    }),
    [
      announceLive,
      announceNotice,
      closeApprovalModal,
      closeFreezeModal,
      closeReceiveModal,
      closeTour,
      completeUserApproval,
      consumeFullActionTrigger,
      createOrRestoreAndDeploy,
      deployCurrentAccount,
      ensureHealth,
      finishOnboarding,
      fundFromFaucet,
      lock,
      openFreezeModal,
      openReceiveModal,
      refreshEndpoints,
      refreshHealth,
      refreshWalletState,
      rekeyVault,
      requestTxApproval,
      setAutoLockMinutes,
      startTour,
      unlock,
      wipeVault,
    ],
  );

  return (
    <LiveAnnouncerProvider onRegisterAnnouncer={registerLiveAnnouncer}>
      <WalletAuthContext value={authValue}>
        <WalletDataContext value={dataValue}>
          <WalletUiContext value={uiValue}>
            <WalletActionsContext value={actionsValue}>
              {children}
              <ToastViewport toasts={toasts} onDismiss={dismissToast} compact={isCompact} />
            </WalletActionsContext>
          </WalletUiContext>
        </WalletDataContext>
      </WalletAuthContext>
    </LiveAnnouncerProvider>
  );
}

export function useWalletAuth(): WalletAuthContextValue {
  const ctx = useContext(WalletAuthContext);
  if (!ctx) {
    throw new Error("useWalletAuth must be used inside <WalletProvider>");
  }
  return ctx;
}

export function useWalletData(): WalletDataContextValue {
  const ctx = useContext(WalletDataContext);
  if (!ctx) {
    throw new Error("useWalletData must be used inside <WalletProvider>");
  }
  return ctx;
}

export function useWalletUi(): WalletUiContextValue {
  const ctx = useContext(WalletUiContext);
  if (!ctx) {
    throw new Error("useWalletUi must be used inside <WalletProvider>");
  }
  return ctx;
}

export function useWalletActions(): WalletActionsContextValue {
  const ctx = useContext(WalletActionsContext);
  if (!ctx) {
    throw new Error("useWalletActions must be used inside <WalletProvider>");
  }
  return ctx;
}

export function getApprovalDefaults(relayerG: string | null, rpcUrl: string) {
  return {
    rpcUrl,
    relayerG: relayerG ?? "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  };
}
