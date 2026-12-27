import { describe, expect, it } from "vitest";
import {
  formatBalanceDisplay,
  formatStroopsExact,
  isValidContractAddress,
  normalizeDigestHex,
  parseUnits7ToStroops,
  sha256HexUtf8,
  utf8ByteLength,
} from "../format";
import { buildAttestArgs, buildVaultArgs } from "../pulse-chain";
import { DEFAULT_PULSE_CONTRACT_ID, NATIVE_XLM_SAC_TESTNET } from "../constants";

describe("TurqPulse formatting and encoding helpers", () => {
  it("parses and formats 7-decimal stroop amounts precisely", () => {
    expect(parseUnits7ToStroops("10")).toBe(100_000_000n);
    expect(parseUnits7ToStroops("12.3456789")).toBe(123_456_789n);
    expect(formatStroopsExact(123_456_789n)).toBe("12.3456789");
    expect(formatBalanceDisplay(100_000_000n)).toBe("10.00");
    expect(formatBalanceDisplay(1_234_500_000n)).toBe("123.45");
    expect(() => parseUnits7ToStroops("0")).toThrow();
    expect(() => parseUnits7ToStroops("-5")).toThrow();
    expect(() => parseUnits7ToStroops("1.12345678")).toThrow();
  });

  it("normalizes and computes SHA-256 digests", async () => {
    const hash = await sha256HexUtf8("TurqPulse");
    expect(hash).toHaveLength(64);
    expect(normalizeDigestHex(`0x${hash.toUpperCase()}`)).toBe(hash);
    expect(normalizeDigestHex("not-a-hash")).toBeNull();
    expect(utf8ByteLength("héllo")).toBe(6);
  });

  it("encodes valid Soroban vault and attestation ScVal arguments", () => {
    expect(isValidContractAddress(DEFAULT_PULSE_CONTRACT_ID)).toBe(true);
    expect(isValidContractAddress("GINVALID")).toBe(false);

    const vaultArgs = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 25_000_000n,
    });
    expect(vaultArgs).toHaveLength(3);

    const attestArgs = buildAttestArgs({
      authorCAddress: DEFAULT_PULSE_CONTRACT_ID,
      digestHex: "a".repeat(64),
      note: "Contract check",
    });
    expect(attestArgs).toHaveLength(3);
  });
});
