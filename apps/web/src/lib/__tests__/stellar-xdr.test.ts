import { describe, expect, it } from "vitest";
import { Address, hash, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  decodeScValReadable,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionXdr,
} from "@turq/wallet-core";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
} from "@turq/wallet-core";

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

function buildSampleAuthPreimage(params: {
  networkPassphrase?: string;
  networkIdBytes?: Uint8Array;
  nonce?: bigint;
  expirationLedger?: number;
  contractId?: string;
  functionName?: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  withAddress?: string;
}): string {
  const networkId =
    params.networkIdBytes ??
    hash(new TextEncoder().encode(params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE));
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(
          params.contractId ?? NATIVE_XLM_SAC_TESTNET,
        ).toScAddress(),
        functionName: params.functionName ?? "transfer",
        args: params.args ?? [],
      }),
    ),
    subInvocations: params.subInvocations ?? [],
  });

  const preimage = params.withAddress
    ? xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(
        new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
          networkId,
          nonce: params.nonce ?? 99n,
          signatureExpirationLedger: params.expirationLedger ?? 6_500_000,
          address: Address.fromString(params.withAddress).toScAddress(),
          invocation,
        }),
      )
    : xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
          networkId,
          nonce: params.nonce ?? 99n,
          signatureExpirationLedger: params.expirationLedger ?? 6_500_000,
          invocation,
        }),
      );

  return preimage.toXDR("base64");
}

describe("inspectSorobanAuthPreimageXdr", () => {
  it("decodes a valid SorobanAuthorization preimage with args and nested sub-invocations", () => {
    const subInv = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "transfer",
          args: [
            encodeTypedScVal("address", WALLET_C),
            encodeTypedScVal("address", RELAYER_G),
            encodeTypedScVal("i128", "50000000"),
          ],
        }),
      ),
      subInvocations: [],
    });

    const b64 = buildSampleAuthPreimage({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "deposit",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("i128", "10000000"),
      ],
      subInvocations: [subInv],
      nonce: 123456n,
      expirationLedger: 7_123_456,
    });

    const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.preimageType).toBe("envelopeTypeSorobanAuthorization");
    expect(res.data.networkName).toBe("Stellar Testnet");
    expect(res.data.networkMatchesExpected).toBe(true);
    expect(res.data.nonce).toBe("123456");
    expect(res.data.signatureExpirationLedger).toBe(7_123_456);
    expect(res.data.payloadHex).toHaveLength(64);
    expect(res.data.rootInvocation.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(res.data.rootInvocation.functionName).toBe("deposit");
    expect(res.data.rootInvocation.args).toEqual([WALLET_C, "10000000"]);
    expect(res.data.rootInvocation.subInvocations).toHaveLength(1);
    expect(res.data.rootInvocation.subInvocations[0].contractId).toBe(USDC_SAC_TESTNET);
    expect(res.data.rootInvocation.subInvocations[0].functionName).toBe("transfer");
    expect(res.data.risks.isHighRisk).toBe(false);
  });

  it("rejects empty, arbitrary base64 ('AAAA'), malformed base64, and trailing bytes", () => {
    expect(inspectSorobanAuthPreimageXdr("").ok).toBe(false);
    expect(inspectSorobanAuthPreimageXdr("AAAA").ok).toBe(false);
    expect(inspectSorobanAuthPreimageXdr("not!valid!base64").ok).toBe(false);

    const validB64 = buildSampleAuthPreimage({});
    const withTrailing = Buffer.concat([Buffer.from(validB64, "base64"), Buffer.from([1, 2, 3, 4])]);
    expect(inspectSorobanAuthPreimageXdr(withTrailing.toString("base64")).ok).toBe(false);
  });

  it("rejects non-SorobanAuthorization HashIdPreimage variants", () => {
    const contractIdPreimage = xdr.HashIdPreimage.envelopeTypeContractId(
      new xdr.HashIdPreimageContractId({
        networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)),
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(RELAYER_G).toScAddress(),
            salt: new Uint8Array(32),
          }),
        ),
      }),
    );

    const res = inspectSorobanAuthPreimageXdr(contractIdPreimage.toXDR("base64"));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("envelopeTypeContractId");
    }
  });

  it("flags high-risk self-calls targeting walletCAddress and network mismatches", () => {
    for (const fnName of ["rotate_signer", "upgrade", "set_frozen", "set_max_per_tx"] as const) {
      const b64 = buildSampleAuthPreimage({
        contractId: WALLET_C,
        functionName: fnName,
      });
      const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.risks.isHighRisk).toBe(true);
        expect(res.data.risks.hasSelfCallDanger).toBe(true);
      }
    }

    const mainnetB64 = buildSampleAuthPreimage({ networkPassphrase: Networks.PUBLIC });
    const mainnetRes = inspectSorobanAuthPreimageXdr(mainnetB64, { walletCAddress: WALLET_C });
    expect(mainnetRes.ok).toBe(true);
    if (mainnetRes.ok) {
      expect(mainnetRes.data.networkMatchesExpected).toBe(false);
      expect(mainnetRes.data.risks.hasNetworkWarning).toBe(true);
    }

    const unknownNetBytes = new Uint8Array(32).fill(0x5a);
    const unknownRes = inspectSorobanAuthPreimageXdr(
      buildSampleAuthPreimage({ networkIdBytes: unknownNetBytes }),
      { walletCAddress: WALLET_C },
    );
    expect(unknownRes.ok).toBe(true);
    if (unknownRes.ok) {
      expect(unknownRes.data.networkName).toBe("Unknown network");
      expect(unknownRes.data.networkIdHex).toBe(bytesToHex(unknownNetBytes));
      expect(unknownRes.data.risks.warnings.some((w) => w.code === "UNKNOWN_NETWORK")).toBe(true);
    }
  });
});
