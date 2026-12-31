import { describe, expect, it } from "vitest";
import {
  formatFriendlyAmount,
  formatStroopsToUnits7,
  friendlyApprovalStatus,
  friendlyAssetMeta,
  friendlyRiskMeta,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  NATIVE_XLM_SAC_TESTNET,
  parseUnits7ToStroops,
  truncateStrKey,
  USDC_ISSUER_TESTNET,
  USDC_SAC_TESTNET,
} from "@turq/wallet-core";

describe("integer stroop math and StrKey helpers", () => {
  it("parses exact 7-decimal units including commas and leading decimals without float drift", () => {
    expect(parseUnits7ToStroops("1")).toBe(10_000_000n);
    expect(parseUnits7ToStroops("0.0000001")).toBe(1n);
    expect(parseUnits7ToStroops(".5")).toBe(5_000_000n);
    expect(parseUnits7ToStroops(" .0000001 ")).toBe(1n);
    expect(parseUnits7ToStroops("12.3456789")).toBe(123_456_789n);
    expect(parseUnits7ToStroops("100.5")).toBe(1_005_000_000n);
    expect(parseUnits7ToStroops("  25.2500000 ")).toBe(252_500_000n);
    expect(parseUnits7ToStroops("1,000")).toBe(10_000_000_000n);
    expect(parseUnits7ToStroops("1,000.50")).toBe(10_005_000_000n);
    expect(parseUnits7ToStroops("1,234.5678901")).toBe(12_345_678_901n);
    expect(parseUnits7ToStroops("1,234,567.89")).toBe(12_345_678_900_000n);
    expect(parseUnits7ToStroops(".0", true)).toBe(0n);
  });

  it("rejects zero, negative, malformed, or over-precision inputs with plain consumer messages", () => {
    const invalidInputs = [
      "",
      "   ",
      "0",
      "0.0000000",
      ".0",
      "-5",
      "+5",
      "1e7",
      "1.12345678",
      ".12345678",
      "abc",
      "1..2",
      "1.",
      ".",
      "1,23",
      ",500",
      "0,000",
      "1,000,00",
      "1,,000",
      "17014118346046923173168730371589",
    ];
    for (const bad of invalidInputs) {
      let thrownMessage = "";
      try {
        parseUnits7ToStroops(bad);
      } catch (err) {
        thrownMessage = err instanceof Error ? err.message : String(err);
      }
      expect(thrownMessage, `Expected "${bad}" to throw`).not.toBe("");
      expect(thrownMessage).not.toMatch(/base-10|stroop|i128/i);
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
  });
});
