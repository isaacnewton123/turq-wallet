import { describe, expect, it } from "vitest";
import { Address, hash, Networks, xdr } from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  extractWalletAuthPayloads,
  hexToBytes,
  injectWalletAuthSignatures,
  inspectSorobanAuthPreimageXdr,
} from "@turq/wallet-core";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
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
  const WALLET_C = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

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
    expect(res.data.rootInvocation.subInvocations[0]?.contractId).toBe(USDC_SAC_TESTNET);
    expect(res.data.rootInvocation.subInvocations[0]?.functionName).toBe("transfer");
    expect(res.data.rootInvocation.subInvocations[0]?.args).toEqual([
      WALLET_C,
      RELAYER_G,
      "50000000",
    ]);
    expect(res.data.risks.isHighRisk).toBe(false);
    expect(res.data.risks.warnings).toHaveLength(0);
  });

  it("supports CAP-71 SorobanAuthorizationWithAddress preimages", () => {
    const b64 = buildSampleAuthPreimage({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      withAddress: WALLET_C,
    });
    const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.preimageType).toBe("envelopeTypeSorobanAuthorizationWithAddress");
    expect(res.data.authorizingAddress).toBe(WALLET_C);
  });

  it("rejects empty, arbitrary base64 ('AAAA'), malformed base64, and trailing bytes", () => {
    expect(inspectSorobanAuthPreimageXdr("").ok).toBe(false);
    expect(inspectSorobanAuthPreimageXdr("   ").ok).toBe(false);
    expect(inspectSorobanAuthPreimageXdr("AAAA").ok).toBe(false);
    expect(inspectSorobanAuthPreimageXdr("not!valid!base64").ok).toBe(false);

    const validB64 = buildSampleAuthPreimage({});
    const validBytes = Uint8Array.from(atob(validB64), (c) => c.charCodeAt(0));
    const withTrailing = new Uint8Array(validBytes.length + 4);
    withTrailing.set(validBytes, 0);
    withTrailing.set([1, 2, 3, 4], validBytes.length);
    let binary = "";
    for (const b of withTrailing) binary += String.fromCharCode(b);
    const trailingB64 = btoa(binary);

    const trailingRes = inspectSorobanAuthPreimageXdr(trailingB64);
    expect(trailingRes.ok).toBe(false);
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

  it("flags high-risk self-calls (rotate_signer, upgrade, set_frozen, set_max_per_tx) at root and nested", () => {
    for (const fnName of ["rotate_signer", "upgrade", "set_frozen", "set_max_per_tx"] as const) {
      const b64 = buildSampleAuthPreimage({
        contractId: WALLET_C,
        functionName: fnName,
      });
      const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.data.risks.isHighRisk).toBe(true);
      expect(res.data.risks.hasSelfCallDanger).toBe(true);
      expect(res.data.risks.warnings.some((w) => w.severity === "danger")).toBe(true);
    }

    // Also detect rotate_signer hidden inside a nested sub-invocation
    const nestedRotate = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "rotate_signer",
          args: [],
        }),
      ),
      subInvocations: [],
    });
    const wrappedB64 = buildSampleAuthPreimage({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      subInvocations: [nestedRotate],
    });
    const wrappedRes = inspectSorobanAuthPreimageXdr(wrappedB64, { walletCAddress: WALLET_C });
    expect(wrappedRes.ok).toBe(true);
    if (wrappedRes.ok) {
      expect(wrappedRes.data.risks.hasSelfCallDanger).toBe(true);
      expect(
        wrappedRes.data.risks.warnings.some((w) => w.code === "SELF_CALL_ROTATE_SIGNER"),
      ).toBe(true);
    }
  });

  it("flags network mismatch (Mainnet) and unknown network IDs", () => {
    const mainnetB64 = buildSampleAuthPreimage({
      networkPassphrase: Networks.PUBLIC,
    });
    const mainnetRes = inspectSorobanAuthPreimageXdr(mainnetB64, { walletCAddress: WALLET_C });
    expect(mainnetRes.ok).toBe(true);
    if (mainnetRes.ok) {
      expect(mainnetRes.data.networkMatchesExpected).toBe(false);
      expect(mainnetRes.data.networkName).toBe("Stellar Mainnet (Public)");
      expect(mainnetRes.data.risks.hasNetworkWarning).toBe(true);
      expect(mainnetRes.data.risks.warnings.some((w) => w.code === "NETWORK_MISMATCH")).toBe(true);
    }

    const unknownNetBytes = new Uint8Array(32).fill(0x5a);
    const unknownB64 = buildSampleAuthPreimage({
      networkIdBytes: unknownNetBytes,
    });
    const unknownRes = inspectSorobanAuthPreimageXdr(unknownB64, { walletCAddress: WALLET_C });
    expect(unknownRes.ok).toBe(true);
    if (unknownRes.ok) {
      expect(unknownRes.data.networkMatchesExpected).toBe(false);
      expect(unknownRes.data.networkName).toBe("Unknown network");
      expect(unknownRes.data.networkIdHex).toBe(bytesToHex(unknownNetBytes));
      expect(unknownRes.data.risks.warnings.some((w) => w.code === "UNKNOWN_NETWORK")).toBe(true);
    }
  });

  it("caps deeply nested ScVal structures safely without crashing", () => {
    let deep: xdr.ScVal = xdr.ScVal.scvU32(1);
    for (let i = 0; i < 12; i++) {
      deep = xdr.ScVal.scvVec([deep]);
    }
    const b64 = buildSampleAuthPreimage({
      args: [deep],
    });
    const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.hasTruncatedValues).toBe(true);
      expect(res.data.rootInvocation.args[0]).toContain("max depth reached");
    }
  });
});
