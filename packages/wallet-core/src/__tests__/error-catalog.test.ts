import { describe, expect, it } from "vitest";
import { ApiError, formatActionableError } from "../api-client";
import {
  WALLET_CRYPTO_ERROR_CODES,
  WalletCryptoError,
  type WalletCryptoErrorCode,
} from "../crypto/worker-protocol";
import {
  KNOWN_API_ERROR_CODES,
  WALLET_CLIENT_ERROR_CODES,
  WalletClientError,
  formatAmountValidationError,
  formatCryptoError,
  formatKnownApiError,
  formatWalletError,
  isWalletClientErrorCode,
} from "../error-catalog";
import {
  AmountValidationError,
  parseUnits7ToStroops,
  parseUserAmountToStroops,
  type AmountValidationErrorCode,
} from "../stroops-format";

const ALL_AMOUNT_CODES: readonly AmountValidationErrorCode[] = [
  "EMPTY",
  "INVALID_FORMAT",
  "TOO_MANY_DECIMALS",
  "EXCEEDS_MAX",
  "NON_POSITIVE",
];

describe("central typed error catalog", () => {
  it("maps every WalletCryptoErrorCode to plain language without leaking raw Rust strings", () => {
    for (const code of WALLET_CRYPTO_ERROR_CODES) {
      const err = new WalletCryptoError(code, `raw rust detail for ${code}`);
      const formatted = formatActionableError(err);
      const direct = formatCryptoError(code);
      expect(formatted).toBe(direct);
      expect(formatted.length).toBeGreaterThan(0);
      expect(formatted).not.toContain("raw rust detail");
      expect(formatted).not.toContain("ML-DSA");
    }

    expect(formatCryptoError("VAULT_CRYPTO_FAILED" satisfies WalletCryptoErrorCode)).toBe(
      "Incorrect password. Check your password and try again.",
    );
    expect(formatCryptoError("INVALID_MNEMONIC" satisfies WalletCryptoErrorCode)).toBe(
      "Enter all 24 words from your recovery phrase in order, checking for typos.",
    );
    expect(formatCryptoError("EMPTY_PASSPHRASE" satisfies WalletCryptoErrorCode)).toBe(
      "Enter your password to continue.",
    );
  });

  it("maps structured WASM JSON error strings via fallback when not wrapped in WalletCryptoError", () => {
    const rawWasmErr = new Error(
      JSON.stringify({
        code: "VAULT_CRYPTO_FAILED",
        message: "vault encryption/decryption failed",
      }),
    );
    expect(formatActionableError(rawWasmErr)).toBe(
      "Incorrect password. Check your password and try again.",
    );
  });

  it("maps every AmountValidationErrorCode to plain language", () => {
    for (const code of ALL_AMOUNT_CODES) {
      const err = new AmountValidationError(code, `raw parser error ${code}`);
      const formatted = formatActionableError(err);
      expect(formatted).toBe(formatAmountValidationError(code));
      expect(formatted).not.toContain("raw parser error");
      expect(formatted).not.toContain("stroop");
    }
  });

  it("maps every KnownApiErrorCode with updated consumer CTA labels", () => {
    for (const code of KNOWN_API_ERROR_CODES) {
      const err = new ApiError(400, code, `Server detail for ${code}`);
      const formatted = formatActionableError(err);
      expect(formatted).toBe(formatKnownApiError(code, err.message));
      expect(formatted.length).toBeGreaterThan(0);
    }

    const notDeployed = formatActionableError(
      new ApiError(400, "ACCOUNT_NOT_DEPLOYED", "not deployed"),
    );
    expect(notDeployed).toContain("Activate wallet");
    expect(notDeployed).toContain("Portfolio");
    expect(notDeployed).not.toContain("on Wallet");

    const proofReplayed = formatActionableError(
      new ApiError(400, "ADMIN_PROOF_REPLAYED", "replayed"),
    );
    expect(proofReplayed).toContain("security check");
    expect(proofReplayed).toContain("expired");
    expect(proofReplayed).not.toContain("Signature nonce");

    expect(
      formatActionableError(new ApiError(400, "SIMULATION_FAILED", "Simulation failed")),
    ).toContain("Free XLM");
    expect(
      formatActionableError(new ApiError(400, "TX_FAILED_ONCHAIN", "Transaction failed")),
    ).toContain("Free XLM");
  });

  it("maps every WalletClientErrorCode via formatWalletError and formatActionableError", () => {
    for (const code of WALLET_CLIENT_ERROR_CODES) {
      expect(isWalletClientErrorCode(code)).toBe(true);
      const defaultErr = new WalletClientError(code);
      const customErr = new WalletClientError(code, `raw client detail for ${code}`);
      const direct = formatWalletError(code);
      expect(defaultErr.message).toBe(direct);
      expect(formatActionableError(defaultErr)).toBe(direct);
      expect(formatActionableError(customErr)).toBe(direct);
      expect(direct.length).toBeGreaterThan(0);
    }

    expect(isWalletClientErrorCode("UNKNOWN_CODE")).toBe(false);
    expect(formatWalletError("NETWORK_UNREACHABLE")).toContain("internet connection");
    expect(formatWalletError("EXTENSION_ENDPOINT_UNREACHABLE")).toContain("Settings");
    expect(formatWalletError("WALLET_LOCKED")).toContain("Unlock your wallet");
  });

  it("enforces banned-term regression guard across every cataloged error formatter", () => {
    const bannedPatterns = [
      /localhost/i,
      /port 4000/i,
      /turq-server/i,
      /smart account/i,
      /signature nonce/i,
    ];

    const allMessages: Array<{ label: string; message: string }> = [
      ...WALLET_CRYPTO_ERROR_CODES.map((code) => ({
        label: `crypto:${code}`,
        message: formatCryptoError(code),
      })),
      ...ALL_AMOUNT_CODES.map((code) => ({
        label: `amount:${code}`,
        message: formatAmountValidationError(code),
      })),
      ...KNOWN_API_ERROR_CODES.map((code) => ({
        label: `api:${code}`,
        message: formatKnownApiError(code, "Request failed"),
      })),
      ...WALLET_CLIENT_ERROR_CODES.map((code) => ({
        label: `client:${code}`,
        message: formatWalletError(code),
      })),
    ];

    for (const { label, message } of allMessages) {
      for (const pattern of bannedPatterns) {
        expect(message, `${label} matched banned pattern ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("preserves plain Error, timeout, abort, and network fallback behavior", () => {
    expect(formatActionableError(new Error("Custom error message"))).toBe("Custom error message");

    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    expect(formatActionableError(abortErr)).toBe("Request was cancelled.");

    const timeoutErr = new Error("Timed out");
    timeoutErr.name = "TimeoutError";
    expect(formatActionableError(timeoutErr)).toContain("timed out");
  });
});

describe("parseUserAmountToStroops and strict parseUnits7ToStroops", () => {
  it("accepts leading decimals and properly grouped thousands commas", () => {
    expect(parseUserAmountToStroops(".5")).toBe(5_000_000n);
    expect(parseUserAmountToStroops("0.5")).toBe(5_000_000n);
    expect(parseUserAmountToStroops("1,000.00")).toBe(10_000_000_000n);
    expect(parseUserAmountToStroops("1,234,567.1234567")).toBe(12_345_671_234_567n);
    expect(parseUserAmountToStroops("1000")).toBe(10_000_000_000n);
    expect(parseUserAmountToStroops("0", true)).toBe(0n);
  });

  it("rejects malformed commas, trailing dots, negative values, zero, overflow, and excess decimals with typed codes", () => {
    const expectCode = (
      input: string,
      expectedCode: AmountValidationErrorCode,
      allowZero = false,
    ) => {
      try {
        parseUserAmountToStroops(input, allowZero);
        expect.fail(`Expected "${input}" to throw ${expectedCode}`);
      } catch (err) {
        expect(err).toBeInstanceOf(AmountValidationError);
        expect((err as AmountValidationError).code).toBe(expectedCode);
      }
    };

    expectCode("", "EMPTY");
    expectCode("   ", "EMPTY");
    expectCode("1,00", "INVALID_FORMAT");
    expectCode(",500", "INVALID_FORMAT");
    expectCode("1,,000", "INVALID_FORMAT");
    expectCode("10.", "INVALID_FORMAT");
    expectCode("-5", "INVALID_FORMAT");
    expectCode("abc", "INVALID_FORMAT");
    expectCode("1.12345678", "TOO_MANY_DECIMALS");
    expectCode(".12345678", "TOO_MANY_DECIMALS");
    expectCode("0", "NON_POSITIVE");
    expectCode("0.00", "NON_POSITIVE");
    expectCode("99999999999999999999999999999999999999999", "EXCEEDS_MAX");
  });

  it("keeps parseUnits7ToStroops strict for protocol callers (rejects commas)", () => {
    expect(parseUnits7ToStroops("1000.5")).toBe(10_005_000_000n);
    expect(() => parseUnits7ToStroops("1,000.5")).toThrow(AmountValidationError);
  });
});
