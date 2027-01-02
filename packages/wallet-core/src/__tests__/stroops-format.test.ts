import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FACTORY_CONTRACT_ID,
  DEFAULT_PULSE_APP_URL,
  DEFAULT_PULSE_CONTRACT_ID,
  formatFriendlyAmount,
  formatStroopsToUnits7,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  isSep41ValueMovingMethod,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  NATIVE_XLM_SAC_TESTNET,
  parseUnits7ToStroops,
  sep41AmountArgIndex,
  sep41RecipientArgIndex,
  SEP41_VALUE_MOVING_METHODS,
  STELLAR_TESTNET_CAIP2,
  truncateStrKey,
  TURQ_DOCS_URL,
  TURQ_EXTENSION_DOWNLOAD_URL,
  TURQ_LANDING_URL,
  TURQ_SUPPORT_EMAIL,
  USDC_ISSUER_TESTNET,
  USDC_SAC_TESTNET,
} from "../stroops-format";

describe("integer stroop math and StrKey helpers", () => {
  it("parses exact 7-decimal units to integer BigInt stroops without float drift", () => {
    expect(parseUnits7ToStroops("1")).toBe(10_000_000n);
    expect(parseUnits7ToStroops("0.0000001")).toBe(1n);
    expect(parseUnits7ToStroops("12.3456789")).toBe(123_456_789n);
    expect(parseUnits7ToStroops("100.5")).toBe(1_005_000_000n);
    expect(parseUnits7ToStroops("  25.2500000 ")).toBe(252_500_000n);
  });

  it("rejects zero, negative, malformed, or over-precision inputs", () => {
    for (const bad of ["", "0", "0.0000000", "-5", "1e7", "1.12345678", "abc", "1..2"]) {
      expect(() => parseUnits7ToStroops(bad)).toThrow();
    }
  });

  it("formats integer stroops symmetrically to 7 decimals", () => {
    expect(formatStroopsToUnits7(0n)).toBe("0.0000000");
    expect(formatStroopsToUnits7("1")).toBe("0.0000001");
    expect(formatStroopsToUnits7("1000000000")).toBe("100.0000000");
    expect(formatStroopsToUnits7(123_456_789n)).toBe("12.3456789");
  });

  it("validates C... and G... StrKeys and truncates 6...6", () => {
    expect(isValidCAddress(NATIVE_XLM_SAC_TESTNET)).toBe(true);
    expect(isValidCAddress(USDC_ISSUER_TESTNET)).toBe(false);
    expect(isValidGAddress(USDC_ISSUER_TESTNET)).toBe(true);
    expect(isValidGAddress(NATIVE_XLM_SAC_TESTNET)).toBe(false);
    expect(isValidRecipientAddress(NATIVE_XLM_SAC_TESTNET)).toBe(true);
    expect(isValidRecipientAddress(USDC_ISSUER_TESTNET)).toBe(true);
    expect(isValidRecipientAddress("bad-address")).toBe(false);
    expect(truncateStrKey(NATIVE_XLM_SAC_TESTNET)).toBe("CDLZFC…HGCYSC");
  });

  it("formats consumer-friendly amounts with commas and clean trailing zeroes", () => {
    expect(formatFriendlyAmount(0n)).toBe("0.00");
    expect(formatFriendlyAmount("1000000000")).toBe("100.00");
    expect(formatFriendlyAmount("875000000")).toBe("87.50");
    expect(formatFriendlyAmount("123456789000")).toBe("12,345.6789");
    expect(formatFriendlyAmount("4500")).toBe("0.00045");
    expect(formatFriendlyAmount("1")).toBe("0.0000001");
  });

  it("maps asset addresses, statuses, and risk flags to friendly consumer copy", () => {
    expect(friendlyAssetMeta(NATIVE_XLM_SAC_TESTNET, "XLM (Native SAC)")).toEqual({
      symbol: "XLM",
      name: "Stellar Lumens",
    });
    expect(friendlyAssetMeta(USDC_SAC_TESTNET, "USDC (Testnet SAC)")).toEqual({
      symbol: "USDC",
      name: "USD Coin",
    });
    expect(
      friendlyAssetMeta("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM", "AQUA (SAC)"),
    ).toEqual({
      symbol: "AQUA",
      name: "AQUA",
    });

    expect(friendlyApprovalStatus("APPROVED_SETTLED")).toBe("Completed");
    expect(friendlyApprovalStatus("PENDING_APPROVAL")).toBe("Waiting for approval");
    expect(friendlyApprovalStatus("SUBMITTING")).toBe("Submitting");
    expect(friendlyApprovalStatus("REJECTED")).toBe("Declined");
    expect(friendlyApprovalStatus("CANCELLED_BY_FREEZE")).toBe("Cancelled (Wallet paused)");
    expect(friendlyApprovalStatus("FAILED_ONCHAIN")).toBe("Failed");
    expect(friendlyApprovalStatus("EXPIRED")).toBe("Expired");

    expect(friendlyRiskMeta("NEW_RECIPIENT").title).toContain("First-time");
    expect(friendlyRiskMeta("UNVERIFIED_CONTRACT").title).toContain("Unverified");
    expect(friendlyRiskMeta("LARGE_AMOUNT").title).toContain("Large");
    expect(friendlyRiskMeta("HIGH_DAILY_UTILIZATION").title).toContain("daily");
    expect(friendlyRiskMeta("REGULATED_ASSET_FLAG").title).toContain("compliance");
    expect(friendlyRiskMeta("SIGNER_ROTATION").title).toContain("Signing key rotation");
    expect(friendlyRiskMeta("SIGNER_ROTATION").description).toContain(
      "permanently replaces the signing key",
    );
    expect(friendlyRiskMeta("SIGNER_ROTATION").description).not.toContain("ML-DSA-65");
  });

  it("exports canonical product URLs, CAIP-2 ID, and default Testnet contract IDs", () => {
    expect(STELLAR_TESTNET_CAIP2).toBe("stellar:testnet");
    expect(isValidCAddress(DEFAULT_FACTORY_CONTRACT_ID)).toBe(true);
    expect(isValidCAddress(DEFAULT_PULSE_CONTRACT_ID)).toBe(true);
    expect(DEFAULT_PULSE_APP_URL).toBe("https://pulse.turqwallet.xyz");
    expect(TURQ_LANDING_URL).toBe("https://turqwallet.xyz");
    expect(TURQ_EXTENSION_DOWNLOAD_URL).toBe("https://turqwallet.xyz/#extension");
    expect(TURQ_DOCS_URL).toBe("https://docs.turqwallet.xyz");
    expect(TURQ_SUPPORT_EMAIL).toBe("support@turqwallet.xyz");
  });

  it("matches canonical SEP-41 classification and arg indices in crates/turq-types/src/sep41.rs", () => {
    for (const method of SEP41_VALUE_MOVING_METHODS) {
      expect(isSep41ValueMovingMethod(method)).toBe(true);
    }
    expect(isSep41ValueMovingMethod("deposit")).toBe(false);
    expect(isSep41ValueMovingMethod("balance")).toBe(false);

    expect(sep41AmountArgIndex("transfer")).toBe(2);
    expect(sep41AmountArgIndex("transfer_muxed")).toBe(2);
    expect(sep41AmountArgIndex("approve")).toBe(2);
    expect(sep41AmountArgIndex("deposit")).toBe(2);
    expect(sep41AmountArgIndex("burn_from")).toBe(2);
    expect(sep41AmountArgIndex("transfer_from")).toBe(3);
    expect(sep41AmountArgIndex("burn")).toBe(1);
    expect(sep41AmountArgIndex("balance")).toBeNull();

    expect(sep41RecipientArgIndex("transfer")).toBe(1);
    expect(sep41RecipientArgIndex("transfer_muxed")).toBe(1);
    expect(sep41RecipientArgIndex("approve")).toBe(1);
    expect(sep41RecipientArgIndex("transfer_from")).toBe(2);
    expect(sep41RecipientArgIndex("burn")).toBeNull();
    expect(sep41RecipientArgIndex("deposit")).toBeNull();

    // Cross-check Rust source in crates/turq-types/src/sep41.rs
    const sep41RsPath = path.resolve(
      import.meta.dirname,
      "../../../../crates/turq-types/src/sep41.rs",
    );
    const sep41Rs = readFileSync(sep41RsPath, "utf8");
    const parseRustMatch = (fnName: string): Map<string, number> => {
      const fnMatch = sep41Rs.match(
        new RegExp(`fn\\s+${fnName}\\b[\\s\\S]*?\\{([\\s\\S]*?)\\n\\}`),
      );
      const blockMatch = fnMatch?.[1]?.match(/match\s+method\s*\{([\s\S]*?)\}/);
      const map = new Map<string, number>();
      if (!blockMatch?.[1]) return map;
      for (const arm of blockMatch[1].matchAll(/([\s\S]*?)=>\s*Some\((\d+)\),?/g)) {
        const idx = Number.parseInt(arm[2] ?? "", 10);
        for (const lit of (arm[1] ?? "").matchAll(/"([a-z0-9_]+)"/g)) {
          if (lit[1]) map.set(lit[1], idx);
        }
      }
      return map;
    };

    const rustAmount = parseRustMatch("sep41_amount_arg_index");
    expect(rustAmount.size).toBeGreaterThan(0);
    for (const [method, idx] of rustAmount) {
      expect(sep41AmountArgIndex(method)).toBe(idx);
    }

    const rustRecipient = parseRustMatch("sep41_recipient_arg_index");
    expect(rustRecipient.size).toBeGreaterThan(0);
    for (const [method, idx] of rustRecipient) {
      expect(sep41RecipientArgIndex(method)).toBe(idx);
    }
  });
});
