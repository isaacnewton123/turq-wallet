import { describe, expect, it } from "vitest";
import { xdr } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  hexToBytes,
  inspectSorobanTransactionXdr,
} from "@/lib/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  isValidCAddress,
} from "@/lib/stroops";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

describe("pure-Uint8Array stellar-xdr helpers", () => {
  it("converts hex and bytes without Node Buffer", () => {
    const sample = new Uint8Array([0, 15, 16, 255]);
    expect(bytesToHex(sample)).toBe("000f10ff");
    expect(hexToBytes("0x000f10ff")).toEqual(sample);
    expect(() => hexToBytes("abc")).toThrow();
  });

  it("derives deterministic bootstrap factory C... contract ID", () => {
    const id1 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    const id2 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    expect(isValidCAddress(id1)).toBe(true);
    expect(id1).toBe(id2);
  });

  it("encodes typed ScVal arguments cleanly", () => {
    expect(encodeTypedScVal("address", RELAYER_G).type).toBe("scvAddress");
    expect(encodeTypedScVal("i128", "10000000").type).toBe("scvI128");
    expect(encodeTypedScVal("bool", "true").type).toBe("scvBool");
    expect(encodeTypedScVal("bytesN32", "aa".repeat(32)).type).toBe("scvBytes");
    expect(encodeTypedScVal("option_i128", "none").type).toBe("scvVoid");
    expect(() => encodeTypedScVal("bytesN32", "aa".repeat(16))).toThrow();
  });

  it("builds unsigned InvokeContract XDR envelope cleanly", () => {
    const walletC = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    const baseXdr = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", walletC),
        encodeTypedScVal("address", RELAYER_G),
        encodeTypedScVal("i128", "10000000"),
      ],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });

    const env = xdr.TransactionEnvelope.fromXDR(baseXdr, "base64");
    expect(env.type).toBe("envelopeTypeTx");
    if (env.type !== "envelopeTypeTx") return;
    expect(env.v1.tx.operations).toHaveLength(1);

    const inspected = inspectSorobanTransactionXdr(baseXdr);
    expect(inspected.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(inspected.method).toBe("transfer");
    expect(inspected.argCount).toBe(3);
    expect(inspected.operationType).toBe("invokeHostFunction");
  });

  it("builds unsigned classic migration XDR and CLI command", () => {
    const walletC = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    const plan = buildClassicMigrationXdrAndCli({
      fromGAddress: RELAYER_G,
      toCAddress: walletC,
      sacAddress: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 25_000_000n,
    });
    expect(plan.unsignedXdrB64.length).toBeGreaterThan(20);
    expect(plan.cliCommand).toContain("stellar contract invoke");
    expect(plan.cliCommand).toContain("--amount 25000000");
  });
});
