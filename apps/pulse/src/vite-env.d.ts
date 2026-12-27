/// <reference types="vite/client" />

export interface TurqAccount {
  cAddress: string;
  publicKeyHex: string;
  network: string;
}

export interface TurqSignedTransaction {
  cAddress: string;
  signedXdr: string;
  minResourceFeeStroops: string;
}

export interface TurqSignedMessage {
  signatureHex: string;
  digestHex: string;
  timestamp: number;
  cAddress: string;
  publicKeyHex: string;
  context: string;
  domain: string;
  message: string;
}

export interface TurqProvider {
  isTurq: true;
  isPostQuantum: true;
  algorithm: "ML-DSA-65";
  version: string;
  request<T = unknown>(args: { method: string; params?: Record<string, unknown> }): Promise<T>;
  connect(options?: { appName?: string; onlyIfTrusted?: boolean }): Promise<TurqAccount>;
  disconnect(): Promise<{ disconnected: boolean }>;
  isConnected(): Promise<{ connected: boolean }>;
  getAccount(): Promise<TurqAccount | null>;
  getNetwork(): Promise<{ network: string; networkPassphrase: string }>;
  signMessage(
    message: string,
    options?: { appName?: string; summary?: string },
  ): Promise<TurqSignedMessage>;
  signAuthEntry(
    preimageXdr: string,
    options?: { appName?: string; summary?: string },
  ): Promise<{ cAddress: string; payloadHex: string; signatureHex: string }>;
  signTransaction(
    unsignedXdr: string,
    options?: { networkPassphrase?: string; appName?: string; summary?: string },
  ): Promise<TurqSignedTransaction>;
  on(event: string, listener: (payload: unknown) => void): void;
  off(event: string, listener: (payload: unknown) => void): void;
}

declare global {
  interface Window {
    turq?: TurqProvider;
  }
}
