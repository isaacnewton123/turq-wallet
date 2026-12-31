import type { WalletCryptoErrorCode } from "./crypto/worker-protocol";
import type { AmountValidationErrorCode } from "./stroops-format";

export const KNOWN_API_ERROR_CODES = [
  "RATE_LIMITED",
  "ACCOUNT_NOT_DEPLOYED",
  "WALLET_FROZEN",
  "TOKEN_REVOKED",
  "ADMIN_PROOF_REPLAYED",
  "APPROVAL_SUBMISSION_IN_PROGRESS",
  "APPROVAL_NOT_PENDING",
  "PAIRING_NOT_FOUND",
  "PAIRING_EXPIRED",
  "PAIRING_NOT_PENDING",
  "SIMULATION_FAILED",
  "TX_FAILED_ONCHAIN",
] as const;

export type KnownApiErrorCode = (typeof KNOWN_API_ERROR_CODES)[number];

const KNOWN_API_ERROR_CODE_SET: ReadonlySet<string> = new Set(KNOWN_API_ERROR_CODES);

export function isKnownApiErrorCode(code: string): code is KnownApiErrorCode {
  return KNOWN_API_ERROR_CODE_SET.has(code);
}

export const WALLET_CLIENT_ERROR_CODES = [
  "NETWORK_UNREACHABLE",
  "EXTENSION_ENDPOINT_UNREACHABLE",
  "WALLET_LOCKED",
] as const;

export type WalletClientErrorCode = (typeof WALLET_CLIENT_ERROR_CODES)[number];

const WALLET_CLIENT_ERROR_CODE_SET: ReadonlySet<string> = new Set(WALLET_CLIENT_ERROR_CODES);

export function isWalletClientErrorCode(code: string): code is WalletClientErrorCode {
  return WALLET_CLIENT_ERROR_CODE_SET.has(code);
}

export class WalletClientError extends Error {
  readonly code: WalletClientErrorCode;

  constructor(code: WalletClientErrorCode, message?: string) {
    super(message ?? formatWalletError(code));
    this.name = "WalletClientError";
    this.code = code;
  }
}

export function formatWalletError(code: WalletClientErrorCode): string {
  switch (code) {
    case "NETWORK_UNREACHABLE":
      return "Unable to connect right now. Check your internet connection and try again.";
    case "EXTENSION_ENDPOINT_UNREACHABLE":
      return "Unable to reach the Turq server. Check your endpoint in Settings.";
    case "WALLET_LOCKED":
      return "Unlock your wallet before activating it.";
    default:
      return assertNever(code);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled error code: ${String(value)}`);
}

export function formatCryptoError(code: WalletCryptoErrorCode): string {
  switch (code) {
    case "VAULT_CRYPTO_FAILED":
      return "Incorrect password. Check your password and try again.";
    case "INVALID_MNEMONIC":
      return "Enter all 24 words from your recovery phrase in order, checking for typos.";
    case "EMPTY_PASSPHRASE":
      return "Enter your password to continue.";
    case "VAULT_INTEGRITY_MISMATCH":
      return "Your saved wallet data could not be verified. Restore your wallet using your 24-word recovery phrase.";
    case "INVALID_ADDRESS":
      return "Enter a valid Stellar address and try again.";
    case "INVALID_PROOF":
      return "This security verification could not be completed. Please try again.";
    case "INVALID_SIGNATURE":
      return "This signature could not be verified. Please try again.";
    case "SIGNING_FAILED":
      return "Could not sign this request. Unlock your wallet and try again.";
    case "KEY_DERIVATION_FAILED":
      return "Could not prepare your wallet keys. Please try again.";
    case "ENTROPY_FAILURE":
      return "Your browser could not generate secure random data. Refresh the page and try again.";
    default:
      return assertNever(code);
  }
}

export function formatAmountValidationError(code: AmountValidationErrorCode): string {
  switch (code) {
    case "EMPTY":
      return "Enter an amount.";
    case "INVALID_FORMAT":
      return "Enter a valid number, such as 25 or 1,000.50.";
    case "TOO_MANY_DECIMALS":
      return "Enter an amount with up to 7 decimal places.";
    case "EXCEEDS_MAX":
      return "That amount is too large. Enter a smaller amount.";
    case "NON_POSITIVE":
      return "Enter an amount greater than 0.";
    default:
      return assertNever(code);
  }
}

export function formatKnownApiError(code: KnownApiErrorCode, fallbackMessage: string): string {
  switch (code) {
    case "RATE_LIMITED":
      return `${fallbackMessage}. Wait for the cooldown timer before retrying.`;
    case "ACCOUNT_NOT_DEPLOYED":
      return "Your wallet is not activated yet. Select Activate wallet on Portfolio.";
    case "WALLET_FROZEN":
      return "Wallet is paused. Select Unpause wallet in Settings or the account menu before signing.";
    case "TOKEN_REVOKED":
      return "This approval belongs to a revoked AI assistant token and can no longer be executed.";
    case "ADMIN_PROOF_REPLAYED":
      return "This security check has expired. Please try again.";
    case "APPROVAL_SUBMISSION_IN_PROGRESS":
      return "Approval submission is already in progress. Wait for confirmation.";
    case "APPROVAL_NOT_PENDING":
      return "This approval request has already resolved and is no longer pending.";
    case "PAIRING_NOT_FOUND":
      return "Pairing request not found. Ask your assistant to start a new connection.";
    case "PAIRING_EXPIRED":
      return "This pairing link has expired. Ask your assistant to start a new connection.";
    case "PAIRING_NOT_PENDING":
      return "This pairing request has already been handled.";
    case "SIMULATION_FAILED":
    case "TX_FAILED_ONCHAIN":
      return `${fallbackMessage}. Check your XLM balance (select Free XLM if empty) and try again.`;
    default:
      return assertNever(code);
  }
}
