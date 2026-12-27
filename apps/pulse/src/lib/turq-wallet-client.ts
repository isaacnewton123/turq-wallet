import { STELLAR_TESTNET_PASSPHRASE, getWebWalletUrl } from "./constants";
import type { TurqAccount, TurqSignedMessage, TurqSignedTransaction } from "../vite-env";

export type WalletConnectionMode = "extension" | "web";

export function encodeConnectPayload(payload: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function isExtensionInstalled(): boolean {
  return typeof window !== "undefined" && Boolean(window.turq?.isTurq);
}

export function waitForExtensionProvider(timeoutMs = 1500): Promise<boolean> {
  if (isExtensionInstalled()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (found: boolean) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("turq#initialized", onInit);
      clearTimeout(timer);
      resolve(found);
    };
    const onInit = () => finish(true);
    const timer = setTimeout(() => finish(isExtensionInstalled()), timeoutMs);
    window.addEventListener("turq#initialized", onInit, { once: true });
  });
}

function openWebWalletPopup<T>(
  route: "/connect" | "/sign",
  method: "turq:connect" | "turq:sign_message" | "turq:sign_transaction",
  params: Record<string, unknown>,
): Promise<T> {
  const walletOrigin = getWebWalletUrl();
  const expectedOrigin = new URL(walletOrigin).origin;
  const encodedReq = encodeConnectPayload({
    method,
    origin: window.location.origin,
    appName: "TurqPulse",
    ...params,
  });

  const popup = window.open(
    `${walletOrigin}${route}?request=${encodeURIComponent(encodedReq)}`,
    "turq-wallet-popup",
    "width=460,height=720,resizable=yes,scrollbars=yes",
  );
  if (!popup) {
    return Promise.reject(
      new Error("Popup blocked by the browser. Allow popups for pulse.turqwallet.xyz and try again."),
    );
  }

  const rpcId = `pulse_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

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
    if (!window.turq?.isTurq) {
      throw new Error("Turq Wallet browser extension was not detected.");
    }
    return window.turq.connect({ appName: "TurqPulse" });
  }
  return openWebWalletPopup<TurqAccount>("/connect", "turq:connect", {});
}

export async function signPulseTransaction(params: {
  mode: WalletConnectionMode;
  unsignedXdr: string;
  summary: string;
}): Promise<TurqSignedTransaction> {
  if (params.mode === "extension") {
    if (!window.turq?.isTurq) {
      throw new Error("Turq Wallet browser extension is disconnected.");
    }
    return window.turq.signTransaction(params.unsignedXdr, {
      appName: "TurqPulse",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      summary: params.summary,
    });
  }
  return openWebWalletPopup<TurqSignedTransaction>("/sign", "turq:sign_transaction", {
    unsignedXdr: params.unsignedXdr,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    summary: params.summary,
  });
}

export async function signPulseMessage(params: {
  mode: WalletConnectionMode;
  message: string;
  summary: string;
}): Promise<TurqSignedMessage> {
  if (params.mode === "extension") {
    if (!window.turq?.isTurq) {
      throw new Error("Turq Wallet browser extension is disconnected.");
    }
    return window.turq.signMessage(params.message, {
      appName: "TurqPulse",
      summary: params.summary,
    });
  }
  return openWebWalletPopup<TurqSignedMessage>("/sign", "turq:sign_message", {
    message: params.message,
    summary: params.summary,
  });
}
