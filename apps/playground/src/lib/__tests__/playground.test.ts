import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isValidRecipient,
  parseUnits7ToStroops,
  stellarExpertTxUrl,
  broadcastSignedTx,
} from "../playground-chain";

describe("Turq Playground helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates recipients and parses XLM stroops", () => {
    expect(parseUnits7ToStroops("0.1")).toBe(1_000_000n);
    expect(parseUnits7ToStroops("25")).toBe(250_000_000n);
    expect(() => parseUnits7ToStroops("0")).toThrow();
    expect(isValidRecipient("CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT")).toBe(true);
    expect(isValidRecipient("INVALID")).toBe(false);
  });

  it("posts signed_tx_xdr and returns StellarExpert Testnet URL", async () => {
    const hash = "b".repeat(64);
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ tx_hash: hash, status: "SUCCESS", ledger: 6486000, fee_stroops: 95000 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const out = await broadcastSignedTx("AAAA_XDR");
    const [, init] = spy.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({ signed_tx_xdr: "AAAA_XDR" });
    expect(out.explorerUrl).toBe(stellarExpertTxUrl(hash));
  });
});
