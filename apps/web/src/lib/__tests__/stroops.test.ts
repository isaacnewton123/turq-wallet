import { describe, expect, it } from "vitest";
import {
  formatStroopsToUnits7,
  isValidCAddress,
  isValidGAddress,
  isValidRecipientAddress,
  NATIVE_XLM_SAC_TESTNET,
  parseUnits7ToStroops,
  truncateStrKey,
  USDC_ISSUER_TESTNET,
} from "@/lib/stroops";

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
});
