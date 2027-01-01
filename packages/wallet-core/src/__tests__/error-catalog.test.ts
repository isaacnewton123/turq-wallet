import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  formatActionableError,
  formatActionableErrorDetail,
  isUndeployedAccountError,
} from "../api-client";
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
import { simulateRawRpc } from "../stellar-xdr";
import {
  AmountValidationError,
  parseUnits7ToStroops,
  parseUserAmountToStroops,
  type AmountValidationErrorCode,
} from "../stroops-format";
import {
  decodeConnectRequestParam,
  encodeConnectPayload,
  validateCallbackUrl,
} from "../turq-connect";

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
      /hosterror/i,
      /stroop/i,
      /base64url/i,
      /transactionv1envelope/i,
      /sorobancredentials/i,
      /hostfunction::/i,
      /\bxdr\b/i,
      /\brpc\b/i,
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

  it("separates summary from technicalDetail for server ApiError responses and never leaks INTERNAL_ERROR details", () => {
    const simErr = new ApiError(
      422,
      "SIMULATION_FAILED",
      "This transaction could not be simulated.",
      "Soroban Enforcing simulation failed: HostError: Error(Contract, #7)",
    );
    const simDetail = formatActionableErrorDetail(simErr);
    expect(simDetail.summary).not.toMatch(/HostError|Soroban|stroop|XDR/i);
    expect(simDetail.technicalDetail).toBe(
      "Soroban Enforcing simulation failed: HostError: Error(Contract, #7)",
    );
    expect(formatActionableError(simErr)).toBe(simDetail.summary);

    const onchainErr = new ApiError(
      422,
      "TX_FAILED_ONCHAIN",
      "This transaction did not go through on the Stellar network.",
      `transaction ${"a".repeat(64)} failed on-chain (AAAAAAAAAGT/////AAAAAQAAAAAAAAAB////+wAAAAA=)`,
    );
    const onchainDetail = formatActionableErrorDetail(onchainErr);
    expect(onchainDetail.summary).not.toContain("a".repeat(64));
    expect(onchainDetail.summary).not.toContain("AAAAAAAAAGT");
    expect(onchainDetail.technicalDetail).toContain("a".repeat(64));

    const internalErr = new ApiError(
      500,
      "INTERNAL_ERROR",
      "database operation failed: sqlite busy",
      "stack trace secret",
    );
    const internalDetail = formatActionableErrorDetail(internalErr);
    expect(internalDetail.summary).not.toMatch(/database|sqlite|secret/i);
    expect(internalDetail.technicalDetail).toBeUndefined();
  });

  it("maps simulateRawRpc failures through WalletClientError with plain summaries and technicalDetail", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    try {
      fetchMock.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
      let caught: unknown;
      try {
        await simulateRawRpc("https://soroban-testnet.stellar.org", "AAAA", "record");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WalletClientError);
      const httpDetail = formatActionableErrorDetail(caught);
      expect(httpDetail.summary).not.toMatch(/HTTP 503|Soroban|RPC/i);
      expect(httpDetail.technicalDetail).toBe("Soroban RPC simulateTransaction failed (HTTP 503)");

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { latestLedger: 123, error: "HostError: Error(Storage, MissingValue)" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      try {
        await simulateRawRpc("https://soroban-testnet.stellar.org", "AAAA", "enforce");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WalletClientError);
      const simDetail = formatActionableErrorDetail(caught);
      expect(simDetail.summary).not.toMatch(/HostError|MissingValue|Soroban/i);
      expect(simDetail.technicalDetail).toContain("HostError: Error(Storage, MissingValue)");
      expect(isUndeployedAccountError(caught)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("maps Turq Connect validation errors through WalletClientError without exposing developer jargon in summaries", () => {
    let caught: unknown;
    try {
      decodeConnectRequestParam("   ");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletClientError);
    const emptyReq = formatActionableErrorDetail(caught);
    expect(emptyReq.summary).not.toMatch(/base64url/i);
    expect(emptyReq.technicalDetail).toContain("base64url");

    try {
      decodeConnectRequestParam(encodeConnectPayload({ method: "turq:evil_method" }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletClientError);
    const badMethod = formatActionableErrorDetail(caught);
    expect(badMethod.summary).not.toContain("turq:evil_method");
    expect(badMethod.technicalDetail).toContain("turq:evil_method");

    try {
      validateCallbackUrl("http://evil.example/callback");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletClientError);
    const unsafeCallback = formatActionableErrorDetail(caught);
    expect(unsafeCallback.summary).not.toMatch(/localhost|127\.0\.0\.1|https:/i);
    expect(unsafeCallback.technicalDetail).toContain("localhost");
  });

  it("detects undeployed accounts from typed codes and technicalDetail rather than user summary text", () => {
    expect(
      isUndeployedAccountError(new ApiError(400, "ACCOUNT_NOT_DEPLOYED", "Activate your wallet")),
    ).toBe(true);
    expect(
      isUndeployedAccountError(
        new WalletClientError(
          "RPC_SIMULATION_FAILED",
          undefined,
          "Soroban simulation failed: Trying to invoke non-existing contract",
        ),
      ),
    ).toBe(true);
    expect(
      isUndeployedAccountError(
        new WalletClientError(
          "RPC_SIMULATION_FAILED",
          undefined,
          "Soroban simulation failed: HostError: Error(Contract, #99)",
        ),
      ),
    ).toBe(false);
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
