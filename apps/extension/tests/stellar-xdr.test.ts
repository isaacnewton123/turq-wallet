import { describe, expect, it } from "vitest";
import { Address, xdr } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  extractWalletAuthPayloads,
  hexToBytes,
  injectWalletAuthSignatures,
} from "@turq/wallet-core";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  isValidCAddress,
} from "@turq/wallet-core";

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

  it("extracts wallet auth payloads and injects 3,309-byte ML-DSA-65 signatures", () => {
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

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(walletC).toScAddress(),
          nonce: xdr.Int64.fromString("42"),
          signatureExpirationLedger: 100,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    });

    const firstOp = env.v1.tx.operations[0]!;
    if (firstOp.body.type !== "invokeHostFunction") {
      throw new Error("Expected invokeHostFunction op");
    }
    const op = new xdr.Operation({
      sourceAccount: firstOp.sourceAccount,
      body: xdr.OperationBody.invokeHostFunction(
        new xdr.InvokeHostFunctionOp({
          hostFunction: firstOp.body.invokeHostFunctionOp.hostFunction,
          auth: [authEntry],
        }),
      ),
    });
    const withAuthEnv = xdr.TransactionEnvelope.envelopeTypeTx(
      new xdr.TransactionV1Envelope({
        tx: new xdr.Transaction({
          sourceAccount: env.v1.tx.sourceAccount,
          fee: env.v1.tx.fee,
          seqNum: env.v1.tx.seqNum,
          cond: env.v1.tx.cond,
          memo: env.v1.tx.memo,
          operations: [op],
          ext: env.v1.tx.ext,
        }),
        signatures: env.v1.signatures,
      }),
    );
    const withAuthXdr = withAuthEnv.toXDR("base64");

    const extracted = extractWalletAuthPayloads(
      withAuthXdr,
      walletC,
      STELLAR_TESTNET_PASSPHRASE,
      5000,
    );
    expect(extracted.payloadsToSign).toHaveLength(1);
    expect(extracted.payloadsToSign[0]?.payloadHex).toHaveLength(64);

    const fakeSig = "11".repeat(3309);
    const signedXdr = injectWalletAuthSignatures(extracted.updatedTxXdrB64, [
      { index: 0, signatureHex: fakeSig },
    ]);
    const signedEnv = xdr.TransactionEnvelope.fromXDR(signedXdr, "base64");
    expect(signedEnv.type).toBe("envelopeTypeTx");
    if (signedEnv.type === "envelopeTypeTx") {
      const signedOp = signedEnv.v1.tx.operations[0]!;
      expect(signedOp.body.type).toBe("invokeHostFunction");
      if (signedOp.body.type === "invokeHostFunction") {
        const creds = signedOp.body.invokeHostFunctionOp.auth[0]!.credentials;
        expect(creds.type).toBe("sorobanCredentialsAddress");
        if (creds.type === "sorobanCredentialsAddress") {
          expect(creds.address.signatureExpirationLedger).toBe(5000);
          expect(creds.address.signature.type).toBe("scvBytes");
          if (creds.address.signature.type === "scvBytes") {
            expect(creds.address.signature.bytes.value).toHaveLength(3309);
          }
        }
      }
    }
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
