/// <reference types="vite/client" />

export interface TurqAccount {
  cAddress: string;
  publicKeyHex: string;
  network: string;
}

export interface TurqNetwork {
  network: string;
  networkPassphrase: string;
}

export interface TurqSignedMessage {
  cAddress: string;
  domain: string;
  context: string;
  message: string;
  digestHex: string;
  signatureHex: string;
}

export interface TurqSignedTransaction {
  cAddress: string;
  signedXdr: string;
  minResourceFeeStroops: string;
}

export interface TurqProvider {
  isTurq: true;
  isPostQuantum: true;
  algorithm: string;
  version: string;
  connect: (options?: { appName?: string; onlyIfTrusted?: boolean }) => Promise<TurqAccount>;
  disconnect: () => Promise<{ disconnected: boolean }>;
  isConnected: () => Promise<{ connected: boolean }>;
  getAccount: () => Promise<TurqAccount | null>;
  getNetwork: () => Promise<TurqNetwork>;
  signMessage: (
    message: string,
    options?: { appName?: string; summary?: string },
  ) => Promise<TurqSignedMessage>;
  signTransaction: (
    unsignedXdr: string,
    options?: { networkPassphrase?: string; appName?: string; summary?: string },
  ) => Promise<TurqSignedTransaction>;
  on: (event: string, listener: (payload: unknown) => void) => void;
  off: (event: string, listener: (payload: unknown) => void) => void;
}

declare global {
  interface Window {
    turq?: TurqProvider;
  }
}
