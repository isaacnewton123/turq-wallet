import React, { useMemo } from "react";
import { LiveAnnouncerContext, type LiveAnnouncerContextValue } from "../context/live-announcer";
import {
  INITIAL_RESOURCE_STATUS,
  WalletActionsContext,
  WalletAuthContext,
  WalletDataContext,
  WalletUiContext,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
  type WalletUiContextValue,
} from "../context/wallet-context";
import {
  MOCK_C_ADDRESS,
  MOCK_FACTORY_ID,
  MOCK_RELAYER_ADDRESS,
  makeAccountInfo,
  makeIdentity,
} from "./platform-adapter";

export type WalletTestSlices = Partial<
  WalletAuthContextValue & WalletDataContextValue & WalletUiContextValue & WalletActionsContextValue
>;

/**
 * Returns standard unlocked wallet context slice defaults merged with caller
 * overrides. All action callbacks are plain functions (no `vitest` import);
 * pass `vi.fn(...)` overrides where call assertions are needed.
 */
export function createWalletTestSlices(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    surface: "web",
    isCompact: false,
    status: "unlocked",
    identity: makeIdentity(),
    autoLockMinutes: 15,
    wasmVersion: "0.1.0",
    health: null,
    endpoints: null,
    factoryContractId: MOCK_FACTORY_ID,
    pulseContractId: null,
    relayerGAddress: MOCK_RELAYER_ADDRESS,
    onboardingCompletePending: false,
    accountInfo: makeAccountInfo(),
    approvals: [],
    pendingCount: 0,
    activity: [],
    accountStatus: INITIAL_RESOURCE_STATUS,
    activityStatus: INITIAL_RESOURCE_STATUS,
    approvalsStatus: INITIAL_RESOURCE_STATUS,
    modalTarget: null,
    freezeModalOpen: false,
    receiveModalOpen: false,
    tourOpen: false,
    announceNotice: () => {},
    ensureHealth: async () => null,
    refreshHealth: async () => null,
    refreshWalletState: async () => {},
    refreshEndpoints: async () => null,
    unlock: async () => {},
    lock: async () => {},
    wipeVault: async () => {},
    setAutoLockMinutes: async () => {},
    createOrRestoreAndDeploy: async () => ({
      c_address: MOCK_C_ADDRESS,
      factory_contract_id: MOCK_FACTORY_ID,
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    }),
    finishOnboarding: () => {},
    startTour: () => {},
    closeTour: () => {},
    openReceiveModal: () => {},
    closeReceiveModal: () => {},
    fundFromFaucet: async () => {},
    deployCurrentAccount: async () => ({
      c_address: MOCK_C_ADDRESS,
      factory_contract_id: MOCK_FACTORY_ID,
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    }),
    requestTxApproval: async () => null,
    closeApprovalModal: () => {},
    completeUserApproval: async () => {},
    openFreezeModal: () => {},
    closeFreezeModal: () => {},
    ...overrides,
  };
}

export interface WalletTestProviderProps {
  value?: WalletTestSlices;
  auth?: Partial<WalletAuthContextValue>;
  data?: Partial<WalletDataContextValue>;
  ui?: Partial<WalletUiContextValue>;
  actions?: Partial<WalletActionsContextValue>;
  children?: React.ReactNode;
}

const EMPTY_SLICE = Object.freeze({});

export function WalletTestProvider({
  value,
  auth,
  data,
  ui,
  actions,
  children,
}: WalletTestProviderProps) {
  const authValue = useMemo(
    () => (auth ? { ...value, ...auth } : (value ?? EMPTY_SLICE)) as WalletAuthContextValue,
    [value, auth],
  );
  const dataValue = useMemo(
    () => (data ? { ...value, ...data } : (value ?? EMPTY_SLICE)) as WalletDataContextValue,
    [value, data],
  );
  const uiValue = useMemo(
    () => (ui ? { ...value, ...ui } : (value ?? EMPTY_SLICE)) as WalletUiContextValue,
    [value, ui],
  );
  const actionsValue = useMemo(
    () =>
      (actions ? { ...value, ...actions } : (value ?? EMPTY_SLICE)) as WalletActionsContextValue,
    [value, actions],
  );
  const liveAnnouncerValue = useMemo<LiveAnnouncerContextValue | null>(
    () => (actionsValue.announceLive ? { announceLive: actionsValue.announceLive } : null),
    [actionsValue.announceLive],
  );

  const content = (
    <WalletAuthContext value={authValue}>
      <WalletDataContext value={dataValue}>
        <WalletUiContext value={uiValue}>
          <WalletActionsContext value={actionsValue}>{children}</WalletActionsContext>
        </WalletUiContext>
      </WalletDataContext>
    </WalletAuthContext>
  );

  return liveAnnouncerValue ? (
    <LiveAnnouncerContext value={liveAnnouncerValue}>{content}</LiveAnnouncerContext>
  ) : (
    content
  );
}
