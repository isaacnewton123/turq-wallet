import { describe, expect, it } from "vitest";
import { Address, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  decodeScValReadable,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  extractWalletAuthPayloads,
  getAddressCreds,
  injectWalletAuthSignatures,
  inspectSorobanTransactionXdr,
} from "@turq/wallet-core";
import { NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core";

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

  it("builds unsigned InvokeContract XDR, extracts V2 preimages, and injects 3309B ML-DSA sig", () => {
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

    // Attach a simulation AddressV2 SorobanAuthorizationEntry to test payload extraction & injection.
    const txEnv = xdr.TransactionEnvelope.fromXDR(baseB64, "base64");
    if (txEnv.type !== "envelopeTypeTx") throw new Error("expected v1");
    const op = txEnv.v1.tx.operations[0];
    if (op.body.type !== "invokeHostFunction") throw new Error("expected invokeHostFunction");
    const invokeOp = op.body.invokeHostFunctionOp;
    if (invokeOp.hostFunction.type !== "hostFunctionTypeInvokeContract") {
      throw new Error("expected invokeContract");
    }

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 42n,
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          invokeOp.hostFunction.invokeContract,
        ),
        subInvocations: [],
      }),
    });
    const withAuthEnv = xdr.TransactionEnvelope.envelopeTypeTx(
      new xdr.TransactionV1Envelope({
        tx: new xdr.Transaction({
          sourceAccount: txEnv.v1.tx.sourceAccount,
          fee: txEnv.v1.tx.fee,
          seqNum: txEnv.v1.tx.seqNum,
          cond: txEnv.v1.tx.cond,
          memo: txEnv.v1.tx.memo,
          operations: [
            new xdr.Operation({
              sourceAccount: op.sourceAccount,
              body: xdr.OperationBody.invokeHostFunction(
                new xdr.InvokeHostFunctionOp({
                  hostFunction: invokeOp.hostFunction,
                  auth: [authEntry],
                }),
              ),
            }),
          ],
          ext: txEnv.v1.tx.ext,
        }),
        signatures: txEnv.v1.signatures,
      }),
    );

    const recordedB64 = withAuthEnv.toXDR("base64");
    const extracted = extractWalletAuthPayloads(
      recordedB64,
      WALLET_C,
      STELLAR_TESTNET_PASSPHRASE,
      50_060,
    );
    expect(extracted.payloadsToSign).toHaveLength(1);
    expect(extracted.payloadsToSign[0].payloadHex).toHaveLength(64);

    const fakeSigHex = "cd".repeat(3309);
    const signedB64 = injectWalletAuthSignatures(extracted.updatedTxXdrB64, [
      { index: 0, signatureHex: fakeSigHex },
    ]);

    const signedEnv = xdr.TransactionEnvelope.fromXDR(signedB64, "base64");
    if (signedEnv.type !== "envelopeTypeTx") throw new Error("expected v1");
    const signedBody = signedEnv.v1.tx.operations[0].body;
    if (signedBody.type !== "invokeHostFunction") throw new Error("expected invoke");
    const signedCreds = getAddressCreds(signedBody.invokeHostFunctionOp.auth[0].credentials);
    expect(signedCreds?.signatureExpirationLedger).toBe(50_060);
    expect(signedCreds?.signature.type).toBe("scvBytes");
    if (signedCreds?.signature.type === "scvBytes") {
      expect(signedCreds.signature.bytes.value.length).toBe(3309);
    }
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
