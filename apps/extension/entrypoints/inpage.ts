import type {
  TurqAccount,
  TurqEventListener,
  TurqNetworkInfo,
  TurqProvider,
  TurqSignedAuthEntry,
  TurqSignedMessage,
  TurqSignedTransaction,
} from "@turq/wallet-core/turq-connect";
import { isAllowedDappOrigin } from "@/lib/dapp-origin";
import { version as EXTENSION_VERSION } from "../package.json";

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error & { code?: number }) => void;
}

export default defineUnlistedScript(() => {
  const existing = (window as unknown as { turq?: { isTurq?: boolean } }).turq;
  if (existing?.isTurq) {
    return;
  }

  const expectedOrigin = isAllowedDappOrigin(window.location.origin);

  let seq = 0;
  const pending = new Map<string, PendingRpc>();
  const listeners = new Map<string, Set<TurqEventListener>>();

  function emit(event: string, data: unknown) {
    const set = listeners.get(event);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(data);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  window.addEventListener("message", (event) => {
    if (
      !expectedOrigin ||
      event.source !== window ||
      event.origin !== expectedOrigin ||
      !event.data ||
      typeof event.data !== "object"
    ) {
      return;
    }
    const data = event.data as {
      channel?: string;
      id?: string;
      ok?: boolean;
      result?: unknown;
      error?: { code?: number; message?: string };
      event?: string;
      data?: unknown;
    };

    if (data.channel === "turq:content->inpage" && typeof data.id === "string") {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.ok) {
        entry.resolve(data.result);
      } else {
        const err = new Error(
          data.error?.message ?? "Request declined in Turq Wallet.",
        ) as Error & {
          code?: number;
        };
        if (typeof data.error?.code === "number") {
          err.code = data.error.code;
        }
        entry.reject(err);
      }
    } else if (data.channel === "turq:content->inpage:event" && typeof data.event === "string") {
      emit(data.event, data.data);
    }
  });

  function sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const targetOrigin = isAllowedDappOrigin(window.location.origin);
    if (!targetOrigin || targetOrigin !== expectedOrigin) {
      const err = new Error("Turq Wallet only connects to http:// or https:// sites.") as Error & {
        code?: number;
      };
      err.code = 4100;
      return Promise.reject(err);
    }
    const id = `turq_${Date.now()}_${++seq}`;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      window.postMessage(
        {
          channel: "turq:inpage->content",
          id,
          method,
          params,
        },
        targetOrigin,
      );
    });
  }

  const provider: TurqProvider = Object.freeze({
    isTurq: true as const,
    isPostQuantum: true as const,
    algorithm: "ML-DSA-65" as const,
    version: EXTENSION_VERSION,

    request<T = unknown>(args: { method: string; params?: Record<string, unknown> }): Promise<T> {
      if (!args || typeof args.method !== "string") {
        return Promise.reject(new Error("Missing RPC method"));
      }
      return sendRequest<T>(args.method, args.params ?? {});
    },

    connect(options?: { appName?: string; onlyIfTrusted?: boolean }) {
      return sendRequest<TurqAccount>("turq:connect", {
        appName: options?.appName ?? document.title,
        onlyIfTrusted: Boolean(options?.onlyIfTrusted),
      });
    },

    disconnect() {
      return sendRequest<{ disconnected: boolean }>("turq:disconnect");
    },

    isConnected() {
      return sendRequest<{ connected: boolean }>("turq:is_connected");
    },

    getAccount() {
      return sendRequest<TurqAccount | null>("turq:get_account");
    },

    getNetwork() {
      return sendRequest<TurqNetworkInfo>("turq:get_network");
    },

    signMessage(message: string, options?: { appName?: string; summary?: string }) {
      return sendRequest<TurqSignedMessage>("turq:sign_message", {
        message,
        appName: options?.appName ?? document.title,
        summary: options?.summary,
      });
    },

    signAuthEntry(preimageXdr: string, options?: { appName?: string; summary?: string }) {
      return sendRequest<TurqSignedAuthEntry>("turq:sign_auth_entry", {
        preimageXdr,
        appName: options?.appName ?? document.title,
        summary: options?.summary,
      });
    },

    signTransaction(
      unsignedXdr: string,
      options?: { networkPassphrase?: string; appName?: string; summary?: string },
    ) {
      return sendRequest<TurqSignedTransaction>("turq:sign_transaction", {
        unsignedXdr,
        networkPassphrase: options?.networkPassphrase,
        appName: options?.appName ?? document.title,
        summary: options?.summary,
      });
    },

    on(event: string, listener: TurqEventListener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },

    off(event: string, listener: TurqEventListener) {
      listeners.get(event)?.delete(listener);
    },
  });

  try {
    Object.defineProperty(window, "turq", {
      value: provider,
      writable: false,
      configurable: false,
      enumerable: true,
    });
  } catch {
    (window as unknown as { turq?: unknown }).turq = provider;
  }

  window.dispatchEvent(new CustomEvent("turq#initialized"));
});
