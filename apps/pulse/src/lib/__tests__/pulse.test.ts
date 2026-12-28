import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatBalanceDisplay,
  formatStroopsExact,
  isValidContractAddress,
  parseUnits7ToStroops,
} from "../format";
import { buildVaultArgs, submitSponsoredTx } from "../pulse-chain";
import { DEFAULT_PULSE_CONTRACT_ID, NATIVE_XLM_SAC_TESTNET, stellarExpertTxUrl } from "../constants";

describe("TurqPulse savings helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("encodes valid Soroban vault ScVal arguments", () => {
    expect(isValidContractAddress(DEFAULT_PULSE_CONTRACT_ID)).toBe(true);
    expect(isValidContractAddress("GINVALID")).toBe(false);

    const vaultArgs = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 25_000_000n,
    });
    expect(vaultArgs).toHaveLength(3);
  });

  it("posts signed_tx_xdr and returns a StellarExpert Testnet URL", async () => {
    const hash = "a".repeat(64);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tx_hash: hash,
          status: "SUCCESS",
          ledger: 6486000,
          fee_stroops: 120000,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const result = await submitSponsoredTx("AAAA_TEST_XDR");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({ signed_tx_xdr: "AAAA_TEST_XDR" });
    expect(result.explorerUrl).toBe(stellarExpertTxUrl(hash));
  });
});
