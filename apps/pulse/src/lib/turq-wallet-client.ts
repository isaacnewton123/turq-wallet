import {
  TURQ_INITIALIZED_EVENT,
  TURQ_WALLET_RDNS,
  createSep60Discovery,
  encodeConnectPayload,
  type Sep60Discovery,
  type StellarProviderDetail,
} from "@turq/wallet-core/turq-connect";
import { STELLAR_TESTNET_PASSPHRASE, getWebWalletUrl } from "./constants";
import type { TurqAccount, TurqSignedTransaction } from "../vite-env";

export type WalletConnectionMode = "extension" | "web";

const sep60ByWindow = new WeakMap<object, Sep60Discovery>();

function getWindowSep60Discovery(): Sep60Discovery | null {
  if (typeof window === "undefined" || !window) return null;
  const key = window as unknown as object;
  let discovery = sep60ByWindow.get(key);
  if (!discovery) {
    discovery = createSep60Discovery(window);
    sep60ByWindow.set(key, discovery);
  }
  discovery.start();
  return discovery;
}

export function getDiscoveredSep60TurqProvider(): StellarProviderDetail | null {
  return getWindowSep60Discovery()?.findByRdns(TURQ_WALLET_RDNS) ?? null;
}

export function isExtensionInstalled(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(getDiscoveredSep60TurqProvider() || window.turq?.isTurq)
  );
}

export function subscribeExtensionDiscovery(onDetected: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const discovery = getWindowSep60Discovery();
  const unsubscribeSep60 = discovery
    ? discovery.subscribe(() => {
        if (discovery.findByRdns(TURQ_WALLET_RDNS)) {
          onDetected();
        }
      })
    : () => {};
  const onLegacyInit = () => onDetected();
  if (typeof window.addEventListener === "function") {
    window.addEventListener(TURQ_INITIALIZED_EVENT, onLegacyInit);
  }
  return () => {
    unsubscribeSep60();
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener(TURQ_INITIALIZED_EVENT, onLegacyInit);
    }
  };
}

export function waitForExtensionProvider(timeoutMs = 1500): Promise<boolean> {
  if (isExtensionInstalled()) return Promise.resolve(true);
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeSep60 = () => {};
    const discovery = getWindowSep60Discovery();
    const finish = (found: boolean) => {
      if (settled) return;
      settled = true;
      unsubscribeSep60();
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(TURQ_INITIALIZED_EVENT, onInit);
      }
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve(found);
    };
    const onInit = () => finish(true);
    unsubscribeSep60 = discovery
      ? discovery.subscribe(() => {
          if (discovery.findByRdns(TURQ_WALLET_RDNS)) {
            finish(true);
          }
        })
      : () => {};
    if (typeof window.addEventListener === "function") {
      window.addEventListener(TURQ_INITIALIZED_EVENT, onInit, { once: true });
    }
    discovery?.request();
    if (!settled) {
      timer = setTimeout(() => finish(isExtensionInstalled()), timeoutMs);
    }
  });
}

function openWebWalletPopup<T>(
  route: "/connect" | "/sign",
  method: "turq:connect" | "turq:sign_transaction",
  params: Record<string, unknown>,
): Promise<T> {
  const walletOrigin = getWebWalletUrl();
  const expectedOrigin = new URL(walletOrigin).origin;
  const rpcId = `pulse_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const encodedReq = encodeConnectPayload({
    rpcId,
    method,
    origin: window.location.origin,
    appName: "TurqPulse",
    ...params,
  });

  const popup = window.open(
    `${walletOrigin}${route}?request=${encodeURIComponent(encodedReq)}`,
    `turq-wallet-popup-${rpcId}`,
    "width=460,height=720,resizable=yes,scrollbars=yes",
  );
  if (!popup) {
    return Promise.reject(
      new Error(
        "Popup blocked by the browser. Allow popups for pulse.turqwallet.xyz and try again.",
      ),
    );
  }

  return new Promise<T>((resolve, reject) => {
    let sent = false;
    let settled = false;

    const cleanup = () => {
      settled = true;
      window.removeEventListener("message", onMessage);
      clearInterval(closeCheck);
      clearTimeout(timeout);
    };

    const sendRpc = () => {
      if (sent || settled) return;
      try {
        popup.postMessage(
          {
            jsonrpc: "2.0",
            id: rpcId,
            method,
            params: {
              appName: "TurqPulse",
              origin: window.location.origin,
              ...params,
            },
          },
          expectedOrigin,
        );
        sent = true;
      } catch {
        // Popup may still be loading
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin || event.source !== popup) return;
      if (!event.data || typeof event.data !== "object") return;
      const data = event.data as {
        type?: string;
        jsonrpc?: string;
        id?: string;
        result?: T;
        error?: { code?: number; message?: string };
      };
      if (data.type === "turq:ready") {
        sendRpc();
        return;
      }
      if (data.jsonrpc === "2.0" && data.id === rpcId) {
        cleanup();
        try {
          popup.close();
        } catch {
          // Ignore
        }
        if (data.error) {
          reject(new Error(data.error.message || "Request declined in Turq Wallet."));
        } else {
          resolve(data.result as T);
        }
      }
    };

    window.addEventListener("message", onMessage);

    const closeCheck = setInterval(() => {
      if (popup.closed && !settled) {
        cleanup();
        reject(new Error("Turq Wallet window was closed before completing the request."));
      }
    }, 500);

    const timeout = setTimeout(() => {
      if (!settled) {
        cleanup();
        reject(new Error("Turq Wallet request timed out."));
      }
    }, 5 * 60_000);
  });
}

export async function connectWallet(mode: WalletConnectionMode): Promise<TurqAccount> {
  if (mode === "extension") {
    const sep60 = getDiscoveredSep60TurqProvider();
    if (sep60) {
      const res = await sep60.provider.getAddress();
      let publicKeyHex = res.publicKeyHex ?? "";
      let network = res.network ?? "stellar:testnet";
      if (!publicKeyHex && window.turq?.isTurq) {
        const legacyAccount = await window.turq.getAccount().catch(() => null);
        if (legacyAccount?.cAddress === res.address) {
          publicKeyHex = legacyAccount.publicKeyHex;
          network = legacyAccount.network || network;
        }
      }
      return {
        cAddress: res.address,
        publicKeyHex,
        network,
      };
    }
    if (window.turq?.isTurq) {
      return window.turq.connect({ appName: "TurqPulse" });
    }
    throw new Error("Turq Wallet browser extension was not detected.");
  }
  return openWebWalletPopup<TurqAccount>("/connect", "turq:connect", {});
}

export async function signPulseTransaction(params: {
  mode: WalletConnectionMode;
  unsignedXdr: string;
  summary: string;
  address?: string;
}): Promise<TurqSignedTransaction> {
  if (params.mode === "extension") {
    const sep60 = getDiscoveredSep60TurqProvider();
    if (sep60) {
      const res = await sep60.provider.signTransaction(params.unsignedXdr, {
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        ...(params.address ? { address: params.address } : {}),
      });
      return {
        cAddress: res.signerAddress ?? params.address ?? "",
        signedXdr: res.signedTxXdr,
        minResourceFeeStroops: res.minResourceFeeStroops ?? "0",
      };
    }
    if (window.turq?.isTurq) {
      return window.turq.signTransaction(params.unsignedXdr, {
        appName: "TurqPulse",
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        summary: params.summary,
      });
    }
    throw new Error("Turq Wallet browser extension is disconnected.");
  }
  return openWebWalletPopup<TurqSignedTransaction>("/sign", "turq:sign_transaction", {
    unsignedXdr: params.unsignedXdr,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    summary: params.summary,
  });
}
