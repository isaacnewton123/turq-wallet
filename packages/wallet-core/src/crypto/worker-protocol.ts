import type { PublicWalletIdentity } from "../types";

export type VaultWorkerStatus = "no_vault" | "locked" | "unlocked";

export interface VaultStatusSnapshot {
  status: VaultWorkerStatus;
  identity: PublicWalletIdentity | null;
  autoLockMinutes: number;
  wasmVersion: string;
}

export interface VaultStatusWithSeed extends VaultStatusSnapshot {
  signingSeed?: Uint8Array;
}

export interface SignedOffchainMessageResult {
  signatureHex: string;
  digestHex: string;
  timestamp: number;
  cAddress: string;
  publicKeyHex: string;
  context: "turq:message:v1";
  domain: string;
  message: string;
}

export interface AdminProofResult {
  address: string;
  timestamp: number;
  nonce: string;
  signatureHex: string;
}

export type WorkerMethod =
  | { type: "INIT_WASM"; wasmBytes: ArrayBuffer }
  | { type: "GET_STATUS" }
  | { type: "GENERATE_MNEMONIC" }
  | { type: "VALIDATE_MNEMONIC"; mnemonicPhrase: string }
  | {
      type: "PREVIEW_IDENTITY";
      mnemonicPhrase: string;
      factoryCAddress: string;
      networkPassphrase: string;
    }
  | {
      type: "CREATE_OR_IMPORT_VAULT";
      mnemonicPhrase: string;
      passphrase: string;
      factoryCAddress: string;
      networkPassphrase: string;
      includeSigningSeed?: boolean;
    }
  | {
      type: "REKEY_VAULT";
      mnemonicPhrase: string;
      passphrase?: string;
      includeSigningSeed?: boolean;
    }
  | {
      type: "REBIND_FACTORY";
      factoryCAddress: string;
      networkPassphrase: string;
    }
  | { type: "UNLOCK_VAULT"; passphrase: string; includeSigningSeed?: boolean }
  | {
      type: "HYDRATE_SESSION";
      passphrase: string;
      autoLockMinutes: number;
      signingSeed?: Uint8Array;
      publicKeyHex?: string;
      skipIfUnlocked?: boolean;
    }
  | { type: "LOCK_VAULT" }
  | { type: "WIPE_VAULT" }
  | { type: "SET_AUTO_LOCK_MINUTES"; minutes: number }
  | { type: "EXPORT_MNEMONIC"; passphrase: string }
  | { type: "SIGN_SOROBAN_AUTH"; signaturePayloadHex: string }
  | {
      type: "SIGN_OFFCHAIN_MESSAGE";
      domain: string;
      message: string;
      timestamp?: number;
    }
  | {
      type: "SIGN_ADMIN_PROOF";
      method: string;
      pathAndQuery: string;
      rawBody: string;
    };

export type WorkerRequestMessage = WorkerMethod & { id: string };

export type WorkerResponseMessage =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string }
  | { id: "__event_locked__"; ok: true; result: VaultStatusSnapshot };
