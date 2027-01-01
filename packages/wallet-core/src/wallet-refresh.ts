import { isAbortError } from "./fetch-with-timeout";
import type { AccountInfoResponse, ApprovalSummary, WalletActivityItem } from "./types";

export const SSE_REFRESH_DEBOUNCE_MS = 200;

export type WalletRefreshSource = "initial" | "manual" | "background";

export interface WalletDataRefreshOptions {
  source?: WalletRefreshSource;
}

export type ResourceSettlement<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: unknown }
  | { status: "aborted" };

export interface WalletDataRefreshResult {
  source: WalletRefreshSource;
  stale: boolean;
  account: ResourceSettlement<AccountInfoResponse>;
  approvals: ResourceSettlement<ApprovalSummary[]>;
  activity: ResourceSettlement<WalletActivityItem[]>;
}

export interface WalletDataRefresherDeps {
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
}

export interface WalletDataRefresher {
  refresh: (
    cAddress: string,
    options?: WalletDataRefreshOptions,
  ) => Promise<WalletDataRefreshResult>;
  cancel: () => void;
}

export interface LatestRequestHandle {
  readonly signal: AbortSignal;
  isCurrent: () => boolean;
  finish: () => void;
}

export interface LatestRequestController {
  start: () => LatestRequestHandle;
  cancel: () => void;
}

export function createLatestRequestController(): LatestRequestController {
  let latestSeq = 0;
  let activeController: AbortController | null = null;

  const cancel = () => {
    latestSeq += 1;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const start = (): LatestRequestHandle => {
    const seq = ++latestSeq;
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    return {
      signal: controller.signal,
      isCurrent: () => seq === latestSeq && !controller.signal.aborted,
      finish: () => {
        if (activeController === controller) {
          activeController = null;
        }
      },
    };
  };

  return { start, cancel };
}

function toResourceSettlement<T>(settled: PromiseSettledResult<T>): ResourceSettlement<T> {
  if (settled.status === "fulfilled") {
    return { status: "fulfilled", value: settled.value };
  }
  if (isAbortError(settled.reason)) {
    return { status: "aborted" };
  }
  return { status: "rejected", reason: settled.reason };
}

export function createWalletDataRefresher(deps: WalletDataRefresherDeps): WalletDataRefresher {
  const requestController = createLatestRequestController();

  const cancel = () => {
    requestController.cancel();
  };

  const refresh = async (
    cAddress: string,
    options?: WalletDataRefreshOptions,
  ): Promise<WalletDataRefreshResult> => {
    const source: WalletRefreshSource = options?.source ?? "background";
    const req = requestController.start();
    deps.onStart?.(source);

    try {
      const [acctRes, appRes, activityRes] = await Promise.allSettled([
        deps.getAccount(cAddress, req.signal),
        deps.listApprovals(cAddress, undefined, req.signal),
        deps.listAccountActivity(cAddress, 50, req.signal),
      ]);

      if (!req.isCurrent()) {
        return {
          source,
          stale: true,
          account: { status: "aborted" },
          approvals: { status: "aborted" },
          activity: { status: "aborted" },
        };
      }

      const account = toResourceSettlement(acctRes);
      const approvals = toResourceSettlement(appRes);
      const activity = toResourceSettlement(activityRes);

      if (account.status === "fulfilled") {
        deps.onAccount(account.value);
      }
      if (approvals.status === "fulfilled") {
        deps.onApprovals(approvals.value);
      }
      if (activity.status === "fulfilled") {
        deps.onActivity(activity.value);
      }

      const result: WalletDataRefreshResult = {
        source,
        stale: false,
        account,
        approvals,
        activity,
      };
      deps.onSettled?.(result);
      return result;
    } finally {
      req.finish();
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
  onRefresh: () => void | Promise<unknown>;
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
  const doc =
    options.doc !== undefined ? options.doc : typeof document !== "undefined" ? document : null;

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
