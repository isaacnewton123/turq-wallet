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

export const WALLET_CRYPTO_ERROR_CODES = [
  "ENTROPY_FAILURE",
  "INVALID_MNEMONIC",
  "KEY_DERIVATION_FAILED",
  "SIGNING_FAILED",
  "INVALID_SIGNATURE",
  "INVALID_ADDRESS",
  "INVALID_PROOF",
  "VAULT_CRYPTO_FAILED",
  "VAULT_INTEGRITY_MISMATCH",
  "EMPTY_PASSPHRASE",
] as const;

export type WalletCryptoErrorCode = (typeof WALLET_CRYPTO_ERROR_CODES)[number];

const WALLET_CRYPTO_ERROR_CODE_SET: ReadonlySet<string> = new Set(WALLET_CRYPTO_ERROR_CODES);

export function isWalletCryptoErrorCode(value: unknown): value is WalletCryptoErrorCode {
  return typeof value === "string" && WALLET_CRYPTO_ERROR_CODE_SET.has(value);
}

export class WalletCryptoError extends Error {
  readonly code: WalletCryptoErrorCode;

  constructor(code: WalletCryptoErrorCode, message: string) {
    super(message);
    this.name = "WalletCryptoError";
    this.code = code;
  }
}

export function parseWasmCryptoError(err: unknown): {
  code?: WalletCryptoErrorCode;
  message: string;
} {
  if (err instanceof WalletCryptoError) {
    return { code: err.code, message: err.message };
  }
  if (err && typeof err === "object") {
    const candidate = err as { code?: unknown; message?: unknown };
    if (isWalletCryptoErrorCode(candidate.code) && typeof candidate.message === "string") {
      return { code: candidate.code, message: candidate.message };
    }
  }
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : String(err);
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as { code?: unknown; message?: unknown };
      if (isWalletCryptoErrorCode(parsed.code) && typeof parsed.message === "string") {
        return { code: parsed.code, message: parsed.message };
      }
    } catch {
      // Fall back to raw message string when error payload is not valid JSON.
    }
  }
  return { message: raw };
}

export type WorkerRequestMessage = WorkerMethod & { id: string };

export type WorkerResponseMessage =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string; errorCode?: WalletCryptoErrorCode }
  | { id: "__event_locked__"; ok: true; result: VaultStatusSnapshot };
