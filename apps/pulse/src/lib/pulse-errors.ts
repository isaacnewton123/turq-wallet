import { ApiError, formatActionableErrorDetail } from "@turq/wallet-core/api-client";
import { WalletClientError, isKnownApiErrorCode } from "@turq/wallet-core/error-catalog";
import {
  isAbortError as isCoreAbortError,
  isTimeoutError as isCoreTimeoutError,
} from "@turq/wallet-core/fetch-with-timeout";

export interface PulseUiError {
  message: string;
  technicalDetails?: string;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message.trim();
  if (typeof err === "string") return err.trim();
  return "";
}

function formatStructuredError(err: unknown): PulseUiError | null {
  if (err instanceof ApiError && isKnownApiErrorCode(err.code)) {
    const detail = formatActionableErrorDetail(err);
    return detail.technicalDetail
      ? { message: detail.summary, technicalDetails: detail.technicalDetail }
      : { message: detail.summary };
  }
  if (err instanceof WalletClientError) {
    const detail = formatActionableErrorDetail(err);
    return detail.technicalDetail
      ? { message: detail.summary, technicalDetails: detail.technicalDetail }
      : { message: detail.summary };
  }
  return null;
}

function isTimeoutError(err: unknown, raw: string): boolean {
  if (isCoreAbortError(err)) return false;
  if (isCoreTimeoutError(err)) return true;
  return /\b(timeout|timed out)\b/i.test(raw);
}

const PLAIN_WALLET_ERROR_PATTERNS = [
  /^Popup blocked by the browser\./i,
  /^Request declined in Turq Wallet\./i,
  /^Turq Wallet window was closed before completing the request\./i,
  /^Turq Wallet request timed out\./i,
  /^Turq Wallet browser extension (?:was not detected|is disconnected)\./i,
  /^Amount exceeds your /i,
];

function isPlainWalletMessage(raw: string): boolean {
  return PLAIN_WALLET_ERROR_PATTERNS.some((pattern) => pattern.test(raw));
}

export function formatHealthError(err: unknown): PulseUiError {
  const structured = formatStructuredError(err);
  if (structured) return structured;
  const raw = extractErrorMessage(err);
  const message = isTimeoutError(err, raw)
    ? "Connection to the TurqPulse service timed out. Please try again."
    : "Could not connect to the TurqPulse service right now. Please try again in a moment.";
  return raw && raw !== message ? { message, technicalDetails: raw } : { message };
}

export function formatBalanceError(err: unknown): PulseUiError {
  const structured = formatStructuredError(err);
  if (structured) return structured;
  const raw = extractErrorMessage(err);
  const message = isTimeoutError(err, raw)
    ? "Loading your balances timed out. Try refreshing again."
    : "Could not load your balances from Stellar Testnet. Try refreshing again.";
  return raw && raw !== message ? { message, technicalDetails: raw } : { message };
}

export function formatTransactionError(err: unknown): PulseUiError {
  const structured = formatStructuredError(err);
  if (structured) return structured;
  const raw = extractErrorMessage(err);
  if (raw && isPlainWalletMessage(raw)) {
    return { message: raw };
  }

  let message: string;
  if (isTimeoutError(err, raw)) {
    message = "The transaction took too long to complete. Please try again.";
  } else if (/simulation|hosterror|contract/i.test(raw)) {
    message =
      "Could not prepare this transaction on Stellar Testnet. Check your balance and try again.";
  } else if (/broadcast|http\s+\d+|relayer|failed to fetch|network|rpc/i.test(raw)) {
    message = "Could not submit your transaction right now. Please try again in a moment.";
  } else {
    message = "Something went wrong while processing your transaction. Please try again.";
  }

  return raw && raw !== message ? { message, technicalDetails: raw } : { message };
}

export function formatConnectError(err: unknown): PulseUiError {
  const structured = formatStructuredError(err);
  if (structured) return structured;
  const raw = extractErrorMessage(err);
  if (raw && isPlainWalletMessage(raw)) {
    return { message: raw };
  }
  const message = "Could not connect Turq Wallet. Please try again.";
  return raw && raw !== message ? { message, technicalDetails: raw } : { message };
}
