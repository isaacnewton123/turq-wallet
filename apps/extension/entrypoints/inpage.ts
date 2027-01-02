import {
  SEP60_ANNOUNCE_PROVIDER,
  SEP60_REQUEST_PROVIDER,
  STELLAR_TESTNET_NETWORK_PASSPHRASE,
  TURQ_INITIALIZED_EVENT,
  TURQ_WALLET_ICON_DATA_URI,
  TURQ_WALLET_NAME,
  TURQ_WALLET_RDNS,
  createSep43Error,
  hexToBase64,
  mapPassphraseToSep43Network,
  mapTurqRpcErrorToSep43,
  type Sep43SignOptions,
  type Sep43SignTransactionOptions,
  type StellarProvider,
  type StellarProviderDetail,
  type StellarProviderInfo,
  type TurqAccount,
  type TurqEventListener,
  type TurqNetworkInfo,
  type TurqProvider,
  type TurqSignedAuthEntry,
  type TurqSignedMessage,
  type TurqSignedTransaction,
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

  window.dispatchEvent(new CustomEvent(TURQ_INITIALIZED_EVENT));

  async function ensureConnectedAccount(requestedAddress?: string): Promise<TurqAccount> {
    const status = await sendRequest<{ connected: boolean }>("turq:is_connected");
    let acct: TurqAccount | null = null;
    if (status.connected) {
      acct = await sendRequest<TurqAccount | null>("turq:get_account");
    }
    if (!status.connected || !acct?.cAddress) {
      acct = await sendRequest<TurqAccount>("turq:connect", {
        appName: document.title,
        onlyIfTrusted: false,
      });
    }
    const trimmedRequested = requestedAddress?.trim();
    if (trimmedRequested && trimmedRequested !== acct.cAddress) {
      throw createSep43Error(
        -3,
        `Requested signer address ${trimmedRequested} does not match active Turq Wallet Smart Account ${acct.cAddress}.`,
      );
    }
    return acct;
  }

  const stellarProvider: StellarProvider = Object.freeze({
    async getAddress() {
      try {
        const acct = await sendRequest<TurqAccount>("turq:connect", {
          appName: document.title,
          onlyIfTrusted: false,
        });
        return {
          address: acct.cAddress,
          publicKeyHex: acct.publicKeyHex,
          network: acct.network,
        };
      } catch (err) {
        throw mapTurqRpcErrorToSep43(err);
      }
    },

    async getNetwork() {
      try {
        const net = await sendRequest<TurqNetworkInfo>("turq:get_network");
        return {
          network: mapPassphraseToSep43Network(net.networkPassphrase, net.network),
          networkPassphrase: net.networkPassphrase,
        };
      } catch (err) {
        throw mapTurqRpcErrorToSep43(err);
      }
    },

    async signTransaction(xdr: string, opts?: Sep43SignTransactionOptions) {
      if (typeof xdr !== "string" || !xdr.trim()) {
        throw createSep43Error(-3, "Missing transaction XDR.");
      }
      try {
        await ensureConnectedAccount(opts?.address);
        const res = await sendRequest<TurqSignedTransaction>("turq:sign_transaction", {
          unsignedXdr: xdr,
          networkPassphrase: opts?.networkPassphrase,
          appName: document.title,
        });
        return {
          signedTxXdr: res.signedXdr,
          signerAddress: res.cAddress,
          minResourceFeeStroops: res.minResourceFeeStroops,
        };
      } catch (err) {
        throw mapTurqRpcErrorToSep43(err);
      }
    },

    async signAuthEntry(authEntry: string, opts?: Sep43SignOptions) {
      if (typeof authEntry !== "string" || !authEntry.trim()) {
        throw createSep43Error(-3, "Missing Soroban authorization entry XDR.");
      }
      if (
        opts?.networkPassphrase &&
        opts.networkPassphrase !== STELLAR_TESTNET_NETWORK_PASSPHRASE
      ) {
        throw createSep43Error(
          -3,
          `Unsupported network passphrase "${opts.networkPassphrase}". Turq Wallet is configured for Stellar Testnet.`,
        );
      }
      try {
        await ensureConnectedAccount(opts?.address);
        const res = await sendRequest<TurqSignedAuthEntry>("turq:sign_auth_entry", {
          preimageXdr: authEntry,
          appName: document.title,
        });
        return {
          signedAuthEntry: hexToBase64(res.signatureHex),
          signerAddress: res.cAddress,
          payloadHex: res.payloadHex,
          signatureHex: res.signatureHex,
        };
      } catch (err) {
        throw mapTurqRpcErrorToSep43(err);
      }
    },

    async signMessage(message: string, opts?: Sep43SignOptions) {
      if (typeof message !== "string" || !message.trim()) {
        throw createSep43Error(-3, "Message must be a non-empty string.");
      }
      if (
        opts?.networkPassphrase &&
        opts.networkPassphrase !== STELLAR_TESTNET_NETWORK_PASSPHRASE
      ) {
        throw createSep43Error(
          -3,
          `Unsupported network passphrase "${opts.networkPassphrase}". Turq Wallet is configured for Stellar Testnet.`,
        );
      }
      try {
        await ensureConnectedAccount(opts?.address);
        const res = await sendRequest<TurqSignedMessage>("turq:sign_message", {
          message,
          appName: document.title,
        });
        return {
          signedMessage: hexToBase64(res.signatureHex),
          signerAddress: res.cAddress,
          signatureHex: res.signatureHex,
          digestHex: res.digestHex,
          timestamp: res.timestamp,
          publicKeyHex: res.publicKeyHex,
          context: res.context,
          domain: res.domain,
          message: res.message,
        };
      } catch (err) {
        throw mapTurqRpcErrorToSep43(err);
      }
    },
  });

  const isTopFrame = !window.top || window.top === (window as unknown as Window);
  if (expectedOrigin && isTopFrame) {
    const providerUuid =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `turq-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const providerInfo: StellarProviderInfo = Object.freeze({
      uuid: providerUuid,
      name: TURQ_WALLET_NAME,
      icon: TURQ_WALLET_ICON_DATA_URI,
      rdns: TURQ_WALLET_RDNS,
      version: EXTENSION_VERSION,
    });
    const providerDetail: StellarProviderDetail = Object.freeze({
      info: providerInfo,
      provider: stellarProvider,
    });
    const announceSep60Provider = () => {
      window.dispatchEvent(new CustomEvent(SEP60_ANNOUNCE_PROVIDER, { detail: providerDetail }));
    };
    window.addEventListener(SEP60_REQUEST_PROVIDER, announceSep60Provider);
    announceSep60Provider();
  }
});
