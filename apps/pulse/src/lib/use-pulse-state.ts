import { useReducer, type Dispatch } from "react";
import type { VaultAssetKey } from "./constants";
import type { PulseBalances } from "./pulse-chain";
import type { PulseUiError } from "./pulse-errors";
import type { PulseHealthInfo } from "./pulse-health";
import type { WalletConnectionMode } from "./turq-wallet-client";
import type { TurqAccount } from "../vite-env";

export type VaultAction = "deposit" | "withdraw";
export type BalanceStatus = "idle" | "loading" | "ready" | "error";
export type BalanceDisplayMode = "disconnected" | "loading" | "unavailable" | "ready";

export interface SessionReceipt {
  id: string;
  label: string;
  txHash: string;
  explorerUrl: string;
}

export interface PulseState {
  health: PulseHealthInfo | null;
  healthError: PulseUiError | null;
  extensionReady: boolean;
  account: TurqAccount | null;
  walletMode: WalletConnectionMode | null;
  connectBusyMode: WalletConnectionMode | null;
  connectMenuOpen: boolean;
  vaultAsset: VaultAssetKey;
  vaultAction: VaultAction;
  amountInput: string;
  balanceStatus: BalanceStatus;
  balances: PulseBalances | null;
  balanceError: PulseUiError | null;
  txStep: string | null;
  txCompletionMessage: string | null;
  connectError: PulseUiError | null;
  actionError: PulseUiError | null;
  amountError: string | null;
  receipts: SessionReceipt[];
}

export type PulseAction =
  | { type: "HEALTH_LOAD_START" }
  | { type: "HEALTH_LOAD_SUCCESS"; health: PulseHealthInfo }
  | { type: "HEALTH_LOAD_ERROR"; error: PulseUiError }
  | { type: "EXTENSION_READY_SET"; ready: boolean }
  | { type: "CONNECT_MENU_OPEN_SET"; open: boolean }
  | { type: "CONNECT_START"; mode: WalletConnectionMode }
  | { type: "CONNECT_SUCCESS"; account: TurqAccount; mode: WalletConnectionMode }
  | { type: "CONNECT_ERROR"; error: PulseUiError; source: "header" | "dialog" }
  | { type: "CONNECT_ERROR_SET"; error: PulseUiError | null }
  | { type: "ACCOUNT_HYDRATED"; account: TurqAccount; mode: WalletConnectionMode }
  | { type: "ACCOUNT_CHANGED"; cAddress: string }
  | { type: "DISCONNECT" }
  | { type: "BALANCE_LOAD_START" }
  | { type: "BALANCE_LOAD_SUCCESS"; balances: PulseBalances }
  | { type: "BALANCE_LOAD_ERROR"; error: PulseUiError }
  | { type: "VAULT_ASSET_SELECT"; asset: VaultAssetKey }
  | { type: "VAULT_ACTION_SELECT"; action: VaultAction }
  | { type: "AMOUNT_INPUT_CHANGE"; value: string }
  | { type: "AMOUNT_ERROR_SET"; error: string | null }
  | { type: "ACTION_ERROR_SET"; error: PulseUiError | null }
  | { type: "TX_START"; step: string }
  | { type: "TX_STEP_SET"; step: string }
  | { type: "TX_SUCCESS"; receipt: SessionReceipt; completionMessage: string }
  | { type: "TX_ERROR"; error: PulseUiError }
  | { type: "TX_COMPLETION_DISMISS" };

export function createInitialPulseState(extensionReady = false): PulseState {
  return {
    health: null,
    healthError: null,
    extensionReady,
    account: null,
    walletMode: null,
    connectBusyMode: null,
    connectMenuOpen: false,
    vaultAsset: "xlm",
    vaultAction: "deposit",
    amountInput: "",
    balanceStatus: "idle",
    balances: null,
    balanceError: null,
    txStep: null,
    txCompletionMessage: null,
    connectError: null,
    actionError: null,
    amountError: null,
    receipts: [],
  };
}

export function getBalanceDisplayMode(state: PulseState): BalanceDisplayMode {
  if (!state.account) {
    return "disconnected";
  }
  if (state.healthError || state.balanceError || state.balanceStatus === "error") {
    return "unavailable";
  }
  if (state.balanceStatus === "ready" && state.balances !== null) {
    return "ready";
  }
  return "loading";
}

export function pulseReducer(state: PulseState, action: PulseAction): PulseState {
  switch (action.type) {
    case "HEALTH_LOAD_START":
      return {
        ...state,
        healthError: null,
        balanceStatus: state.account && state.balances === null ? "loading" : state.balanceStatus,
      };
    case "HEALTH_LOAD_SUCCESS":
      return {
        ...state,
        health: action.health,
        healthError: null,
      };
    case "HEALTH_LOAD_ERROR":
      return {
        ...state,
        healthError: action.error,
        balanceStatus: state.account && state.balances === null ? "error" : state.balanceStatus,
      };
    case "EXTENSION_READY_SET":
      return {
        ...state,
        extensionReady: action.ready,
      };
    case "CONNECT_MENU_OPEN_SET":
      return {
        ...state,
        connectMenuOpen: action.open,
      };
    case "CONNECT_START":
      return {
        ...state,
        connectBusyMode: action.mode,
        connectError: null,
        actionError: null,
      };
    case "CONNECT_SUCCESS":
      return {
        ...state,
        account: action.account,
        walletMode: action.mode,
        connectBusyMode: null,
        connectMenuOpen: false,
        connectError: null,
        actionError: null,
        amountError: null,
        balances: null,
        balanceError: null,
        balanceStatus: state.healthError && !state.health ? "error" : "loading",
      };
    case "CONNECT_ERROR":
      return {
        ...state,
        connectBusyMode: null,
        connectMenuOpen: false,
        connectError: action.source === "header" ? action.error : state.connectError,
        actionError: action.source === "dialog" ? action.error : state.actionError,
      };
    case "CONNECT_ERROR_SET":
      return {
        ...state,
        connectError: action.error,
      };
    case "ACCOUNT_HYDRATED":
      return {
        ...state,
        account: action.account,
        walletMode: action.mode,
        connectBusyMode: null,
        connectMenuOpen: false,
        connectError: null,
        balances: null,
        balanceError: null,
        balanceStatus: state.healthError && !state.health ? "error" : "loading",
      };
    case "ACCOUNT_CHANGED":
      if (!state.account || state.account.cAddress === action.cAddress) {
        return state;
      }
      return {
        ...state,
        account: { ...state.account, cAddress: action.cAddress },
        balances: null,
        balanceError: null,
        balanceStatus: state.healthError && !state.health ? "error" : "loading",
        connectError: null,
        actionError: null,
        amountError: null,
        txCompletionMessage: null,
      };
    case "DISCONNECT":
      return {
        ...state,
        account: null,
        walletMode: null,
        connectBusyMode: null,
        connectMenuOpen: false,
        balances: null,
        balanceStatus: "idle",
        balanceError: null,
        connectError: null,
        actionError: null,
        amountError: null,
        txStep: null,
        txCompletionMessage: null,
      };
    case "BALANCE_LOAD_START":
      return {
        ...state,
        balanceStatus: "loading",
        balanceError: null,
      };
    case "BALANCE_LOAD_SUCCESS":
      return {
        ...state,
        balanceStatus: "ready",
        balances: action.balances,
        balanceError: null,
      };
    case "BALANCE_LOAD_ERROR":
      return {
        ...state,
        balanceStatus: "error",
        balances: null,
        balanceError: action.error,
      };
    case "VAULT_ASSET_SELECT":
      return {
        ...state,
        vaultAsset: action.asset,
        amountError: null,
        actionError: null,
      };
    case "VAULT_ACTION_SELECT":
      return {
        ...state,
        vaultAction: action.action,
        amountError: null,
        actionError: null,
      };
    case "AMOUNT_INPUT_CHANGE":
      return {
        ...state,
        amountInput: action.value,
        amountError: null,
        actionError: null,
      };
    case "AMOUNT_ERROR_SET":
      return {
        ...state,
        amountError: action.error,
      };
    case "ACTION_ERROR_SET":
      return {
        ...state,
        actionError: action.error,
      };
    case "TX_START":
      return {
        ...state,
        txStep: action.step,
        txCompletionMessage: null,
        actionError: null,
        amountError: null,
      };
    case "TX_STEP_SET":
      return {
        ...state,
        txStep: action.step,
      };
    case "TX_SUCCESS":
      return {
        ...state,
        txStep: null,
        txCompletionMessage: action.completionMessage,
        amountInput: "",
        receipts: [action.receipt, ...state.receipts.slice(0, 7)],
      };
    case "TX_ERROR":
      return {
        ...state,
        txStep: null,
        txCompletionMessage: null,
        actionError: action.error,
      };
    case "TX_COMPLETION_DISMISS":
      return {
        ...state,
        txCompletionMessage: null,
      };
  }
}

export function usePulseState(
  initialExtensionReady: () => boolean,
): [PulseState, Dispatch<PulseAction>] {
  return useReducer(pulseReducer, undefined, () =>
    createInitialPulseState(initialExtensionReady()),
  );
}
