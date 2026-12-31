import React, { useMemo } from "react";
import { LiveAnnouncerContext, type LiveAnnouncerContextValue } from "../context/live-announcer";
import {
  WalletActionsContext,
  WalletAuthContext,
  WalletDataContext,
  WalletUiContext,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
  type WalletUiContextValue,
} from "../context/wallet-context";

export type WalletTestSlices = Partial<
  WalletAuthContextValue & WalletDataContextValue & WalletUiContextValue & WalletActionsContextValue
>;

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
