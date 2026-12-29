import { describe, expect, it } from "vitest";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  decodeScValReadable,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  inspectSorobanTransactionXdr,
} from "@/lib/stellar-xdr";
import { NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("Soroban Protocol 30 XDR builders & Two-Pass Auth injection", () => {
  it("derives bootstrap factory contract ID deterministically", () => {
    const id1 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    const id2 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    expect(id1).toBe(id2);
    expect(id1.startsWith("C")).toBe(true);
    expect(id1).toHaveLength(56);
  });

  it("encodes typed ScVal arguments and decodes readable values", () => {
    const addr = encodeTypedScVal("address", WALLET_C);
    const amt = encodeTypedScVal("i128", "25000000");
    const digest = encodeTypedScVal("bytesN32", "0x" + "ab".repeat(32));
    const note = encodeTypedScVal("string", "Turq attestation");
    const optNone = encodeTypedScVal("option_i128", "");
    const optSome = encodeTypedScVal("option_i128", "50000000");

    expect(decodeScValReadable(amt)).toBe("25000000");
    expect(decodeScValReadable(addr)).toBe(WALLET_C);
    expect(decodeScValReadable(note)).toBe("Turq attestation");
    expect(String(decodeScValReadable(digest))).toHaveLength(64);
    expect(decodeScValReadable(optNone)).toBeNull();
    expect(decodeScValReadable(optSome)).toBe("50000000");
  });

  it("builds unsigned InvokeContract XDR with target contract, method, and arguments", () => {
    const args = [
      encodeTypedScVal("address", WALLET_C),
      encodeTypedScVal("address", RELAYER_G),
      encodeTypedScVal("i128", "10000000"),
    ];
    const baseB64 = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      args,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });

    const parsed = TransactionBuilder.fromXDR(baseB64, STELLAR_TESTNET_PASSPHRASE);
    expect(parsed.operations).toHaveLength(1);

    const inspected = inspectSorobanTransactionXdr(baseB64);
    expect(inspected.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(inspected.method).toBe("transfer");
    expect(inspected.argCount).toBe(3);
    expect(inspected.operationType).toBe("invokeHostFunction");
  });

  it("builds classic G... -> C... SAC migration XDR and stellar CLI command", () => {
    const plan = buildClassicMigrationXdrAndCli({
      fromGAddress: RELAYER_G,
      toCAddress: WALLET_C,
      sacAddress: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 100_000_000n,
      sequence: "123",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    expect(plan.unsignedXdrB64.length).toBeGreaterThan(20);
    expect(plan.cliCommand).toContain("stellar contract invoke");
    expect(plan.cliCommand).toContain(NATIVE_XLM_SAC_TESTNET);
    expect(plan.cliCommand).toContain(WALLET_C);

    const inspected = inspectSorobanTransactionXdr(plan.unsignedXdrB64);
    expect(inspected.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(inspected.method).toBe("transfer");
    expect(inspected.argCount).toBe(3);
    expect(inspected.operationType).toBe("invokeHostFunction");
  });
});
