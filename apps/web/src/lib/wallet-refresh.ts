import type { AccountInfoResponse, ApprovalRecord, WalletActivityItem } from "@turq/wallet-core/types";

export const SSE_REFRESH_DEBOUNCE_MS = 200;

export interface WalletDataRefresherDeps {
  getAccount: (cAddress: string, signal?: AbortSignal) => Promise<AccountInfoResponse>;
  listApprovals: (
    cAddress: string,
    status?: string,
    signal?: AbortSignal,
  ) => Promise<ApprovalRecord[]>;
  listAccountActivity: (
    cAddress: string,
    limit?: number,
    signal?: AbortSignal,
  ) => Promise<WalletActivityItem[]>;
  onAccount: (account: AccountInfoResponse) => void;
  onApprovals: (approvals: ApprovalRecord[]) => void;
  onActivity: (activity: WalletActivityItem[]) => void;
}

export interface WalletDataRefresher {
  refresh: (cAddress: string) => Promise<void>;
  cancel: () => void;
}

export function createWalletDataRefresher(deps: WalletDataRefresherDeps): WalletDataRefresher {
  let latestSeq = 0;
  let activeController: AbortController | null = null;

  const cancel = () => {
    latestSeq += 1;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const refresh = async (cAddress: string): Promise<void> => {
    const seq = ++latestSeq;
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    const [acctRes, appRes, activityRes] = await Promise.allSettled([
      deps.getAccount(cAddress, controller.signal),
      deps.listApprovals(cAddress, undefined, controller.signal),
      deps.listAccountActivity(cAddress, 50, controller.signal),
    ]);

    if (activeController === controller) {
      activeController = null;
    }

    if (seq !== latestSeq || controller.signal.aborted) {
      return;
    }

    if (acctRes.status === "fulfilled") {
      deps.onAccount(acctRes.value);
    }
    if (appRes.status === "fulfilled") {
      deps.onApprovals(appRes.value);
    }
    if (activityRes.status === "fulfilled") {
      deps.onActivity(activityRes.value);
    }
  };

  return { refresh, cancel };
}

export interface VisibilityDocument {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener: (type: "visibilitychange", listener: EventListener) => void;
  removeEventListener: (type: "visibilitychange", listener: EventListener) => void;
}

export interface SseRefreshSchedulerOptions {
  onRefresh: () => void | Promise<void>;
  debounceMs?: number;
  doc?: VisibilityDocument | null;
}

export interface SseRefreshScheduler {
  schedule: () => void;
  dispose: () => void;
}

export function createSseRefreshScheduler(
  options: SseRefreshSchedulerOptions,
): SseRefreshScheduler {
  const debounceMs = options.debounceMs ?? SSE_REFRESH_DEBOUNCE_MS;
  const doc = options.doc !== undefined ? options.doc : typeof document !== "undefined" ? document : null;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingWhileHidden = false;
  let disposed = false;

  const isHidden = () => doc?.visibilityState === "hidden";

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    if (disposed) return;
    if (isHidden()) {
      pendingWhileHidden = true;
      clearTimer();
      return;
    }
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      if (isHidden()) {
        pendingWhileHidden = true;
        return;
      }
      void options.onRefresh();
    }, debounceMs);
  };

  const handleVisibilityChange: EventListener = () => {
    if (disposed) return;
    if (isHidden()) {
      if (timer !== null) {
        clearTimer();
        pendingWhileHidden = true;
      }
      return;
    }
    if (pendingWhileHidden) {
      pendingWhileHidden = false;
      clearTimer();
      void options.onRefresh();
    }
  };

  doc?.addEventListener("visibilitychange", handleVisibilityChange);

  const dispose = () => {
    disposed = true;
    pendingWhileHidden = false;
    clearTimer();
    doc?.removeEventListener("visibilitychange", handleVisibilityChange);
  };

  return { schedule, dispose };
}
