import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { xdr } from "@stellar/stellar-sdk";
import { ToastViewport } from "@/components/toast-viewport";
import { ApiError, formatActionableError, turqApi } from "@/lib/api-client";
import { appendLocalActivity, readLocalActivity } from "@/lib/crypto/vault-db";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import type { VaultWorkerStatus } from "@/lib/crypto/worker-protocol";
import {
  clearOnboardingDraft,
  subscribeSessionEvents,
  syncBackgroundBadgeCount,
} from "@/lib/extension-bridge";
import {
  getStellarRpcUrl,
  loadStoredEndpoints,
  subscribeEndpointsChanged,
} from "@/lib/runtime-config";
import { deriveBootstrapFactoryId } from "@/lib/stellar-xdr";
import {
  STELLAR_TESTNET_PASSPHRASE,
  formatFriendlyAmount,
  stellarLabTxUrl,
} from "@/lib/stroops";
import {
  enqueueToast,
  removeToast,
  type AnnounceNoticeOptions,
  type ToastKind,
  type ToastMessage,
} from "@/lib/toast-queue";
import type {
  AccountInfoResponse,
  ApprovalRecord,
  DeployAccountResponse,
  ExtensionSurface,
  HealthResponse,
  LocalActivityItem,
  PublicWalletIdentity,
  RiskFlag,
  RuntimeEndpointConfig,
  SponsorTxResponse,
} from "@/lib/types";

export type ApprovalModalTarget =
  | {
      mode: "user";
      originLabel: string;
      contractId: string;
      method: string;
      args: xdr.ScVal[];
      summary: string;
      balanceDeltaLabel: string;
      riskFlags?: RiskFlag[];
      activityKind?: LocalActivityItem["kind"];
      activityAmountStroops?: string;
      activitySymbol?: string;
      resolve: (res: SponsorTxResponse | null) => void;
    }
  | {
      mode: "agent";
      approval: ApprovalRecord;
      resolve: (res: ApprovalRecord | null) => void;
    };

export interface UserApprovalInput {
  originLabel: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  summary: string;
  balanceDeltaLabel: string;
  riskFlags?: RiskFlag[];
  activityKind?: LocalActivityItem["kind"];
  activityAmountStroops?: string;
  activitySymbol?: string;
}

export type { AnnounceNoticeOptions, ToastKind, ToastMessage };

interface WalletContextValue {
  surface: ExtensionSurface;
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
  accountInfo: AccountInfoResponse | null;
  approvals: ApprovalRecord[];
  pendingCount: number;
  localActivity: LocalActivityItem[];
  modalTarget: ApprovalModalTarget | null;
  freezeModalOpen: boolean;
  receiveModalOpen: boolean;
  onboardingCompletePending: boolean;
  tourOpen: boolean;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
  refreshHealth: () => Promise<HealthResponse | null>;
  refreshWalletState: () => Promise<void>;
  refreshEndpoints: () => Promise<RuntimeEndpointConfig>;
  unlock: (passphrase: string) => Promise<void>;
  lock: () => Promise<void>;
  wipeVault: () => Promise<void>;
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
  openAgentApprovalModal: (approval: ApprovalRecord) => Promise<ApprovalRecord | null>;
  closeApprovalModal: () => void;
  completeUserApproval: (receipt: SponsorTxResponse) => Promise<void>;
  completeAgentApproval: (updated: ApprovalRecord) => Promise<void>;
  openFreezeModal: () => void;
  closeFreezeModal: () => void;
}

const TOUR_STORAGE_KEY = "turq_tour_v1_done";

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
    // Ignore storage errors
  }
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({
  surface,
  children,
}: {
  surface: ExtensionSurface;
  children: React.ReactNode;
}) {
  const isCompact = surface === "popup" || surface === "sidepanel" || surface === "confirm";
  const [status, setStatus] = useState<VaultWorkerStatus | "loading">("loading");
  const [identity, setIdentity] = useState<PublicWalletIdentity | null>(null);
  const [autoLockMinutes, setAutoLockMinutesState] = useState<number>(15);
  const [wasmVersion, setWasmVersion] = useState<string>("0.1.0");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [endpoints, setEndpoints] = useState<RuntimeEndpointConfig | null>(null);
  const [accountInfo, setAccountInfo] = useState<AccountInfoResponse | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [localActivity, setLocalActivity] = useState<LocalActivityItem[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [modalTarget, setModalTarget] = useState<ApprovalModalTarget | null>(null);
  const [freezeModalOpen, setFreezeModalOpen] = useState(false);
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [onboardingCompletePending, setOnboardingCompletePending] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);

  const modalRef = useRef<ApprovalModalTarget | null>(null);
  const toastSeqRef = useRef(0);

  useEffect(() => {
    modalRef.current = modalTarget;
  }, [modalTarget]);

  const announceNotice = useCallback(
    (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => {
      const now = Date.now();
      const id = `toast_${++toastSeqRef.current}_${now}`;
      setToasts((prev) =>
        enqueueToast(prev, {
          id,
          kind,
          text,
          action: options?.action,
          durationMs: options?.durationMs,
          createdAt: now,
        }),
      );
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => removeToast(prev, id));
  }, []);

  const refreshHealth = useCallback(async (): Promise<HealthResponse | null> => {
    try {
      const h = await turqApi.getHealth();
      setHealth(h);
      return h;
    } catch {
      return null;
    }
  }, []);

  const refreshEndpoints = useCallback(async (): Promise<RuntimeEndpointConfig> => {
    const loaded = await loadStoredEndpoints();
    setEndpoints(loaded);
    return loaded;
  }, []);

  const refreshWalletData = useCallback(async (cAddress: string) => {
    const [acctRes, appRes, localRes] = await Promise.allSettled([
      turqApi.getAccount(cAddress),
      turqApi.listApprovals(cAddress),
      readLocalActivity(cAddress),
    ]);
    if (acctRes.status === "fulfilled") {
      setAccountInfo(acctRes.value);
    }
    if (appRes.status === "fulfilled") {
      setApprovals(appRes.value);
      const count = appRes.value.filter((a) => a.status === "PENDING_APPROVAL").length;
      void syncBackgroundBadgeCount(count);
    }
    if (localRes.status === "fulfilled") {
      setLocalActivity(localRes.value);
    }
  }, []);

  const refreshWalletState = useCallback(async () => {
    const h = await refreshHealth();
    if (identity?.c_address) {
      await refreshWalletData(identity.c_address);
    } else if (!h) {
      announceNotice("error", "Unable to reach the Turq server. Check your endpoint in Settings.");
    }
  }, [announceNotice, identity, refreshHealth, refreshWalletData]);

  useEffect(() => {
    let active = true;

    const unsubAutoLock = cryptoWorker.onAutoLock((snap) => {
      if (!active) return;
      setStatus(snap.status);
      setIdentity(snap.identity);
      setAutoLockMinutesState(snap.autoLockMinutes);
      announceNotice("info", "Session locked after inactivity.");
    });

    const unsubSession = subscribeSessionEvents({
      onLocked: () => {
        if (!active) return;
        void cryptoWorker.getStatus().then((snap) => {
          if (!active) return;
          setStatus(snap.status);
          setIdentity(snap.identity);
          setAutoLockMinutesState(snap.autoLockMinutes);
        });
      },
      onChanged: () => {
        if (!active) return;
        void cryptoWorker.getStatus().then((snap) => {
          if (!active) return;
          setStatus(snap.status);
          setIdentity(snap.identity);
          setAutoLockMinutesState(snap.autoLockMinutes);
        });
      },
    });

    const unsubEndpoints = subscribeEndpointsChanged((next) => {
      if (!active) return;
      setEndpoints(next);
      void refreshHealth();
    });

    void (async () => {
      const loaded = await loadStoredEndpoints();
      if (!active) return;
      setEndpoints(loaded);
      const [, snapRes] = await Promise.allSettled([refreshHealth(), cryptoWorker.getStatus()]);
      if (!active) return;
      if (snapRes.status === "fulfilled") {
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
      unsubSession();
      unsubEndpoints();
    };
  }, [announceNotice, refreshHealth]);

  const activeCAddress = identity?.c_address ?? null;

  useEffect(() => {
    if (status !== "unlocked" || !activeCAddress || surface === "confirm") return;
    let active = true;
    void Promise.allSettled([
      turqApi.getAccount(activeCAddress),
      turqApi.listApprovals(activeCAddress),
      readLocalActivity(activeCAddress),
    ]).then(([acctRes, appRes, localRes]) => {
      if (!active) return;
      if (acctRes.status === "fulfilled") setAccountInfo(acctRes.value);
      if (appRes.status === "fulfilled") {
        setApprovals(appRes.value);
        const count = appRes.value.filter((a) => a.status === "PENDING_APPROVAL").length;
        void syncBackgroundBadgeCount(count);
      }
      if (localRes.status === "fulfilled") setLocalActivity(localRes.value);
    });
    const unsubscribe = turqApi.subscribeApprovalStream(activeCAddress, (ev) => {
      void refreshWalletData(activeCAddress);
      if (ev.status === "PENDING_APPROVAL") {
        announceNotice("info", `New AI assistant request waiting: ${ev.summary}`, {
          action: { label: "Review", href: "/agents" },
        });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeCAddress, announceNotice, endpoints?.apiUrl, refreshWalletData, status, surface]);

  const factoryContractId = useMemo(() => {
    if (health?.factory_contract_id) return health.factory_contract_id;
    if (health?.relayer_address) {
      try {
        return deriveBootstrapFactoryId(health.relayer_address, STELLAR_TESTNET_PASSPHRASE);
      } catch {
        return identity?.factory_contract_id ?? null;
      }
    }
    return identity?.factory_contract_id ?? null;
  }, [health, identity?.factory_contract_id]);

  const pulseContractId = health?.pulse_contract_id ?? null;
  const relayerGAddress = health?.relayer_address ?? null;

  const unlock = useCallback(async (passphrase: string) => {
    const snap = await cryptoWorker.unlockVault(passphrase);
    setStatus(snap.status);
    setIdentity(snap.identity);
    setAutoLockMinutesState(snap.autoLockMinutes);
    setWasmVersion(snap.wasmVersion);
  }, []);

  const lock = useCallback(async () => {
    const snap = await cryptoWorker.lockVault();
    setStatus(snap.status);
    setIdentity(snap.identity);
    setOnboardingCompletePending(false);
    setTourOpen(false);
    setReceiveModalOpen(false);
  }, []);

  const wipeVault = useCallback(async () => {
    const snap = await cryptoWorker.wipeVault();
    setStatus(snap.status);
    setIdentity(snap.identity);
    setAccountInfo(null);
    setApprovals([]);
    setLocalActivity([]);
    setOnboardingCompletePending(false);
    setTourOpen(false);
    setReceiveModalOpen(false);
    void syncBackgroundBadgeCount(0);
    announceNotice("info", "Wallet removed from this browser.");
  }, [announceNotice]);

  const setAutoLockMinutes = useCallback(
    async (minutes: number) => {
      const snap = await cryptoWorker.setAutoLockMinutes(minutes);
      setAutoLockMinutesState(snap.autoLockMinutes);
      announceNotice("info", `Auto-lock set to ${minutes} minutes.`, { durationMs: 3000 });
    },
    [announceNotice],
  );

  const createOrRestoreAndDeploy = useCallback(
    async (params: { mnemonicPhrase: string; passphrase: string; holdReadyStep?: boolean }) => {
      let currentHealth = health;
      if (!currentHealth) {
        currentHealth = await refreshHealth();
      }
      if (!currentHealth) {
        throw new Error("Could not reach the Turq server. Check your server URL in Settings.");
      }
      const resolvedFactory =
        currentHealth.factory_contract_id ??
        deriveBootstrapFactoryId(currentHealth.relayer_address, STELLAR_TESTNET_PASSPHRASE);

      const snap = await cryptoWorker.createOrImportVault({
        mnemonicPhrase: params.mnemonicPhrase,
        passphrase: params.passphrase,
        factoryCAddress: resolvedFactory,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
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
          STELLAR_TESTNET_PASSPHRASE,
        );
        if (rebound.identity) {
          updatedIdentity = rebound.identity;
        }
      }
      await clearOnboardingDraft();
      setOnboardingCompletePending(Boolean(params.holdReadyStep));
      setStatus(snap.status);
      setIdentity(updatedIdentity);
      setWasmVersion(snap.wasmVersion);
      setAutoLockMinutesState(snap.autoLockMinutes);

      await Promise.all([refreshHealth(), refreshWalletData(deployed.c_address)]);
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
    [announceNotice, health, refreshHealth, refreshWalletData],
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
    if (!identity?.public_key_hex) {
      throw new Error("Unlock your wallet before deploying your Smart Account.");
    }
    const deployed = await turqApi.deployAccount(identity.public_key_hex);
    let updatedIdentity: PublicWalletIdentity = {
      ...identity,
      c_address: deployed.c_address,
      factory_contract_id: deployed.factory_contract_id,
    };
    if (
      deployed.c_address !== identity.c_address ||
      deployed.factory_contract_id !== identity.factory_contract_id
    ) {
      const rebound = await cryptoWorker.rebindFactory(
        deployed.factory_contract_id,
        STELLAR_TESTNET_PASSPHRASE,
      );
      if (rebound.identity) {
        updatedIdentity = rebound.identity;
      }
    }
    setIdentity(updatedIdentity);
    await Promise.all([refreshHealth(), refreshWalletData(updatedIdentity.c_address)]);
    return deployed;
  }, [identity, refreshHealth, refreshWalletData]);

  const fundFromFaucet = useCallback(async () => {
    if (!identity?.c_address) return;
    let targetAddress = identity.c_address;
    const factoryMismatch = Boolean(
      identity.factory_contract_id &&
        factoryContractId &&
        identity.factory_contract_id !== factoryContractId,
    );
    const undeployedOrUnregistered =
      factoryMismatch ||
      !accountInfo ||
      !accountInfo.deployed ||
      !accountInfo.ml_dsa_public_key_hex;

    if (undeployedOrUnregistered) {
      const deployed = await deployCurrentAccount();
      targetAddress = deployed.c_address;
    }

    let res;
    try {
      res = await turqApi.fundAccount(targetAddress);
    } catch (err) {
      if (err instanceof ApiError && err.code === "ACCOUNT_NOT_DEPLOYED") {
        const deployed = await deployCurrentAccount();
        targetAddress = deployed.c_address;
        res = await turqApi.fundAccount(targetAddress);
      } else {
        throw err;
      }
    }

    await appendLocalActivity(targetAddress, {
      id: `faucet_${res.tx_hash}`,
      summary: `Received ${formatFriendlyAmount(res.amount_stroops)} Testnet XLM`,
      tx_hash: res.tx_hash,
      status: "APPROVED_SETTLED",
      amount_stroops: res.amount_stroops,
      kind: "faucet",
      created_at: new Date().toISOString(),
    });
    await refreshWalletData(targetAddress);
    announceNotice(
      "success",
      `Added ${formatFriendlyAmount(res.amount_stroops)} Testnet XLM to your wallet.`,
      {
        action: {
          label: "View receipt",
          href: stellarLabTxUrl(res.tx_hash),
          external: true,
        },
      },
    );
  }, [
    accountInfo,
    announceNotice,
    deployCurrentAccount,
    factoryContractId,
    identity,
    refreshWalletData,
  ]);

  const requestTxApproval = useCallback((input: UserApprovalInput) => {
    return new Promise<SponsorTxResponse | null>((resolve) => {
      setModalTarget({
        mode: "user",
        ...input,
        resolve,
      });
    });
  }, []);

  const openAgentApprovalModal = useCallback((approval: ApprovalRecord) => {
    return new Promise<ApprovalRecord | null>((resolve) => {
      setModalTarget({
        mode: "agent",
        approval,
        resolve,
      });
    });
  }, []);

  const closeApprovalModal = useCallback(() => {
    const cur = modalRef.current;
    if (cur) {
      cur.resolve(null);
      setModalTarget(null);
    }
  }, []);

  const completeUserApproval = useCallback(
    async (receipt: SponsorTxResponse) => {
      const cur = modalRef.current;
      if (!cur || cur.mode !== "user") return;
      if (identity?.c_address) {
        await appendLocalActivity(identity.c_address, {
          id: `tx_${receipt.tx_hash}`,
          summary: cur.summary,
          tx_hash: receipt.tx_hash,
          status: "APPROVED_SETTLED",
          amount_stroops: cur.activityAmountStroops ?? "0",
          symbol: cur.activitySymbol,
          kind: cur.activityKind ?? "transfer",
          created_at: new Date().toISOString(),
        });
        await refreshWalletData(identity.c_address);
      }
      cur.resolve(receipt);
      setModalTarget(null);
    },
    [identity, refreshWalletData],
  );

  const completeAgentApproval = useCallback(
    async (updated: ApprovalRecord) => {
      const cur = modalRef.current;
      if (identity?.c_address) {
        await refreshWalletData(identity.c_address);
      }
      if (cur && cur.mode === "agent") {
        cur.resolve(updated);
      }
      setModalTarget(null);
    },
    [identity, refreshWalletData],
  );

  const openFreezeModal = useCallback(() => setFreezeModalOpen(true), []);
  const closeFreezeModal = useCallback(() => setFreezeModalOpen(false), []);

  const pendingCount = useMemo(
    () => approvals.filter((a) => a.status === "PENDING_APPROVAL").length,
    [approvals],
  );

  const value = useMemo<WalletContextValue>(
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
      accountInfo,
      approvals,
      pendingCount,
      localActivity,
      modalTarget,
      freezeModalOpen,
      receiveModalOpen,
      onboardingCompletePending,
      tourOpen,
      announceNotice,
      refreshHealth,
      refreshWalletState,
      refreshEndpoints,
      unlock,
      lock,
      wipeVault,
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
      openAgentApprovalModal,
      closeApprovalModal,
      completeUserApproval,
      completeAgentApproval,
      openFreezeModal,
      closeFreezeModal,
    }),
    [
      accountInfo,
      announceNotice,
      approvals,
      autoLockMinutes,
      closeApprovalModal,
      closeFreezeModal,
      closeReceiveModal,
      closeTour,
      completeAgentApproval,
      completeUserApproval,
      createOrRestoreAndDeploy,
      deployCurrentAccount,
      endpoints,
      factoryContractId,
      finishOnboarding,
      freezeModalOpen,
      fundFromFaucet,
      health,
      identity,
      isCompact,
      localActivity,
      lock,
      modalTarget,
      onboardingCompletePending,
      openAgentApprovalModal,
      openFreezeModal,
      openReceiveModal,
      pendingCount,
      pulseContractId,
      receiveModalOpen,
      refreshEndpoints,
      refreshHealth,
      refreshWalletState,
      relayerGAddress,
      requestTxApproval,
      setAutoLockMinutes,
      startTour,
      status,
      surface,
      tourOpen,
      unlock,
      wasmVersion,
      wipeVault,
    ],
  );

  return (
    <WalletContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} compact={isCompact} />
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error("useWallet must be used inside <WalletProvider>");
  }
  return ctx;
}

export function getApprovalDefaults(relayerG: string | null) {
  return {
    rpcUrl: getStellarRpcUrl(),
    relayerG: relayerG ?? "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  };
}

export { formatActionableError };
