import { describe, expect, it, vi } from "vitest";
import {
  Account,
  Address,
  Asset,
  hash,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  hexToBytes,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
  inspectSorobanTransactionEnvelopeXdr,
  signAndEnforceEnvelope,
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
    const op = env.v1.tx.operations[0];
    expect(op?.body.type).toBe("invokeHostFunction");
    if (op?.body.type !== "invokeHostFunction") return;
    const hostFn = op.body.invokeHostFunctionOp.hostFunction;
    expect(hostFn.type).toBe("hostFunctionTypeInvokeContract");
    if (hostFn.type !== "hostFunctionTypeInvokeContract") return;
    expect(Address.fromScAddress(hostFn.invokeContract.contractAddress).toString()).toBe(
      NATIVE_XLM_SAC_TESTNET,
    );
    expect(hostFn.invokeContract.functionName.toString()).toBe("transfer");
    expect(hostFn.invokeContract.args).toHaveLength(3);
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
      args: [encodeTypedScVal("address", WALLET_C), encodeTypedScVal("i128", "10000000")],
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
      expect(wrappedRes.data.risks.warnings.some((w) => w.code === "SELF_CALL_ROTATE_SIGNER")).toBe(
        true,
      );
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

  it("fails closed on a 257-node invocation tree hiding walletCAddress.rotate_signer or upgrade", () => {
    const makeBenignSub = () =>
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      });

    for (const hiddenMethod of ["rotate_signer", "upgrade"] as const) {
      const hiddenSelfCall = new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(WALLET_C).toScAddress(),
            functionName: hiddenMethod,
            args: [],
          }),
        ),
        subInvocations: [],
      });

      // 1 root + 255 benign sub-invocations + 1 hidden self-call = 257 nodes (> MAX_RISK_SCAN_NODES)
      const subInvocations = Array.from({ length: 255 }, () => makeBenignSub());
      subInvocations.push(hiddenSelfCall);

      const paddedB64 = buildSampleAuthPreimage({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer",
        subInvocations,
      });

      const res = inspectSorobanAuthPreimageXdr(paddedB64, { walletCAddress: WALLET_C });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("256-node safety limit");
      }
    }

    // Exactly 256 nodes (1 root + 254 benign + 1 rotate_signer) is inspected completely and flagged
    const exact256Subs = Array.from({ length: 254 }, () => makeBenignSub());
    exact256Subs.push(
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(WALLET_C).toScAddress(),
            functionName: "rotate_signer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    );
    const exact256Res = inspectSorobanAuthPreimageXdr(
      buildSampleAuthPreimage({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer",
        subInvocations: exact256Subs,
      }),
      { walletCAddress: WALLET_C },
    );
    expect(exact256Res.ok).toBe(true);
    if (exact256Res.ok) {
      expect(exact256Res.data.risks.hasSelfCallDanger).toBe(true);
      expect(
        exact256Res.data.risks.warnings.some((w) => w.code === "SELF_CALL_ROTATE_SIGNER"),
      ).toBe(true);
    }
  });

  it("fails closed when Address.fromScAddress throws on a sub-invocation beyond UI display cap", () => {
    const subs = Array.from({ length: 35 }, () => {
      return new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      });
    });
    const b64 = buildSampleAuthPreimage({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      subInvocations: subs,
    });

    const origFromScAddress = Address.fromScAddress.bind(Address);
    let callCount = 0;
    const spy = vi.spyOn(Address, "fromScAddress").mockImplementation((scAddr) => {
      callCount += 1;
      // decodeInvocationTree visits root + 32 subs (33 calls); fail on the 34th sub inside collectRawContractCalls
      if (callCount === 67) {
        throw new Error("corrupt ScAddress");
      }
      return origFromScAddress(scAddr);
    });
    try {
      const res = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
      expect(res.ok).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("inspectSorobanTransactionAuthXdr", () => {
  const WALLET_C = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

  function buildTxWithAuth(authEntries: xdr.SorobanAuthorizationEntry[]): string {
    const baseXdr = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("address", RELAYER_G),
        encodeTypedScVal("i128", "10000000"),
      ],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    const env = xdr.TransactionEnvelope.fromXDR(baseXdr, "base64");
    if (env.type !== "envelopeTypeTx") throw new Error("expected envelopeTypeTx");
    const op = env.v1.tx.operations[0];
    if (!op || op.body.type !== "invokeHostFunction") {
      throw new Error("expected invokeHostFunction");
    }
    const updatedOp = new xdr.Operation({
      sourceAccount: op.sourceAccount,
      body: xdr.OperationBody.invokeHostFunction(
        new xdr.InvokeHostFunctionOp({
          hostFunction: op.body.invokeHostFunctionOp.hostFunction,
          auth: authEntries,
        }),
      ),
    });
    env.v1.tx.operations.splice(0, 1, updatedOp);
    return env.toXDR("base64");
  }

  it("decodes a leaf SAC transfer transaction with zero warnings", () => {
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 7n,
          signatureExpirationLedger: 7_200_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [
              encodeTypedScVal("address", WALLET_C),
              encodeTypedScVal("address", RELAYER_G),
              encodeTypedScVal("i128", "10000000"),
            ],
          }),
        ),
        subInvocations: [],
      }),
    });

    const res = inspectSorobanTransactionAuthXdr(buildTxWithAuth([entry]), {
      walletCAddress: WALLET_C,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.walletAuthCount).toBe(1);
    expect(res.data.hasNestedSubInvocations).toBe(false);
    expect(res.data.risks.isHighRisk).toBe(false);
    expect(res.data.risks.warnings).toHaveLength(0);
  });

  it("flags nested sub-invocations and hidden self-calls", () => {
    const nested = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "set_frozen",
          args: [encodeTypedScVal("bool", "true")],
        }),
      ),
      subInvocations: [],
    });

    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 8n,
          signatureExpirationLedger: 7_200_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [nested],
      }),
    });

    const res = inspectSorobanTransactionAuthXdr(buildTxWithAuth([entry]), {
      walletCAddress: WALLET_C,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.hasNestedSubInvocations).toBe(true);
    expect(res.data.risks.isHighRisk).toBe(true);
    expect(res.data.risks.hasSelfCallDanger).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "NESTED_SUB_INVOCATIONS")).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "SELF_CALL_SET_FROZEN")).toBe(true);
  });

  it("rejects malformed transaction XDR", () => {
    expect(inspectSorobanTransactionAuthXdr("").ok).toBe(false);
    expect(inspectSorobanTransactionAuthXdr("AAAA").ok).toBe(false);
  });

  it("fails closed on 257-node sub-invocation padding and 257-entry auth padding", () => {
    const makeBenignSub = () =>
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      });

    const hiddenRotate = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "rotate_signer",
          args: [],
        }),
      ),
      subInvocations: [],
    });

    const paddedSubEntry = makeAddressAuthEntry({
      signerAddress: WALLET_C,
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      subInvocations: [...Array.from({ length: 255 }, () => makeBenignSub()), hiddenRotate],
    });
    const subRes = inspectSorobanTransactionAuthXdr(buildTxWithAuth([paddedSubEntry]), {
      walletCAddress: WALLET_C,
    });
    expect(subRes.ok).toBe(false);

    const multiAuthEntries = Array.from({ length: 256 }, (_, idx) =>
      makeAddressAuthEntry({
        signerAddress: WALLET_C,
        contractId: USDC_SAC_TESTNET,
        functionName: "transfer",
        nonce: BigInt(idx + 1),
      }),
    );
    multiAuthEntries.push(
      makeAddressAuthEntry({
        signerAddress: WALLET_C,
        contractId: WALLET_C,
        functionName: "rotate_signer",
        nonce: 257n,
      }),
    );
    const multiRes = inspectSorobanTransactionAuthXdr(buildTxWithAuth(multiAuthEntries), {
      walletCAddress: WALLET_C,
    });
    expect(multiRes.ok).toBe(false);
  });
});

function buildSampleSorobanTxXdr(params: {
  outerContractId?: string;
  outerMethod?: string;
  outerArgs?: xdr.ScVal[];
  authEntries?: xdr.SorobanAuthorizationEntry[];
  hostFunction?: xdr.HostFunction;
}): string {
  const hostFunction =
    params.hostFunction ??
    xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(
          params.outerContractId ?? NATIVE_XLM_SAC_TESTNET,
        ).toScAddress(),
        functionName: params.outerMethod ?? "claim_reward",
        args: params.outerArgs ?? [],
      }),
    );

  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction,
        auth: params.authEntries ?? [],
      }),
    ),
  });

  const account = new Account(RELAYER_G, "0");
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build();

  return tx.toXDR();
}

function makeAddressAuthEntry(params: {
  signerAddress: string;
  contractId: string;
  functionName: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  nonce?: bigint;
  expirationLedger?: number;
}): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.signerAddress).toScAddress(),
        nonce: params.nonce ?? 42n,
        signatureExpirationLedger: params.expirationLedger ?? 7_000_000,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(params.contractId).toScAddress(),
          functionName: params.functionName,
          args: params.args ?? [],
        }),
      ),
      subInvocations: params.subInvocations ?? [],
    }),
  });
}

describe("inspectSorobanTransactionEnvelopeXdr", () => {
  const WALLET_C = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

  it("flags nested walletCAddress.rotate_signer hidden inside invokeHostFunctionOp.auth under benign claim_reward", () => {
    const hiddenRotate = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "rotate_signer",
          args: [encodeTypedScVal("bytesN32", "cc".repeat(32))],
        }),
      ),
      subInvocations: [],
    });

    const authEntry = makeAddressAuthEntry({
      signerAddress: WALLET_C,
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "claim_reward",
      args: [encodeTypedScVal("i128", "10000000")],
      subInvocations: [hiddenRotate],
    });

    const txXdr = buildSampleSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      outerArgs: [encodeTypedScVal("address", WALLET_C)],
      authEntries: [authEntry],
    });

    const res = inspectSorobanTransactionEnvelopeXdr(txXdr, {
      walletCAddress: WALLET_C,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.outerInvocation.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(res.data.outerInvocation.functionName).toBe("claim_reward");
    expect(res.data.outerInvocation.args).toEqual([WALLET_C]);
    expect(res.data.authEntries).toHaveLength(1);
    expect(res.data.matchingWalletAuthEntryCount).toBe(1);
    expect(res.data.risks.hasSelfCallDanger).toBe(true);
    expect(res.data.risks.isHighRisk).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "SELF_CALL_ROTATE_SIGNER")).toBe(true);
  });

  it("flags networkPassphrase mismatches (Mainnet and unknown passphrase)", () => {
    const txXdr = buildSampleSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "transfer",
      outerArgs: [encodeTypedScVal("i128", "10000000")],
    });

    const mainnetRes = inspectSorobanTransactionEnvelopeXdr(txXdr, {
      walletCAddress: WALLET_C,
      networkPassphrase: Networks.PUBLIC,
    });
    expect(mainnetRes.ok).toBe(true);
    if (mainnetRes.ok) {
      expect(mainnetRes.data.networkMatchesExpected).toBe(false);
      expect(mainnetRes.data.networkName).toBe("Stellar Mainnet (Public)");
      expect(mainnetRes.data.risks.hasNetworkWarning).toBe(true);
      expect(mainnetRes.data.risks.isHighRisk).toBe(true);
      expect(mainnetRes.data.risks.warnings.some((w) => w.code === "NETWORK_MISMATCH")).toBe(true);
    }

    const customRes = inspectSorobanTransactionEnvelopeXdr(txXdr, {
      walletCAddress: WALLET_C,
      networkPassphrase: "Custom Unrecognized Network ; 2026",
    });
    expect(customRes.ok).toBe(true);
    if (customRes.ok) {
      expect(customRes.data.networkMatchesExpected).toBe(false);
      expect(customRes.data.networkName).toBe("Unknown network");
      expect(customRes.data.risks.hasNetworkWarning).toBe(true);
      expect(customRes.data.risks.isHighRisk).toBe(true);
      expect(customRes.data.risks.warnings.some((w) => w.code === "UNKNOWN_NETWORK")).toBe(true);
    }
  });

  it("rejects malformed base64, trailing bytes, multi-operation transactions, and non-invokeHostFunction ops", () => {
    expect(inspectSorobanTransactionEnvelopeXdr("").ok).toBe(false);
    expect(inspectSorobanTransactionEnvelopeXdr("AAAA").ok).toBe(false);
    expect(inspectSorobanTransactionEnvelopeXdr("not!valid!base64").ok).toBe(false);

    const validTx = buildSampleSorobanTxXdr({});
    const validBytes = Uint8Array.from(atob(validTx), (c) => c.charCodeAt(0));
    const withTrailing = new Uint8Array(validBytes.length + 4);
    withTrailing.set(validBytes, 0);
    withTrailing.set([1, 2, 3, 4], validBytes.length);
    let binary = "";
    for (const b of withTrailing) binary += String.fromCharCode(b);
    expect(inspectSorobanTransactionEnvelopeXdr(btoa(binary)).ok).toBe(false);

    const account = new Account(RELAYER_G, "0");
    const paymentOp = Operation.payment({
      destination: RELAYER_G,
      asset: Asset.native(),
      amount: "1",
    });
    const nonSorobanTx = new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })
      .addOperation(paymentOp)
      .setTimeout(0)
      .build()
      .toXDR();
    expect(inspectSorobanTransactionEnvelopeXdr(nonSorobanTx).ok).toBe(false);

    const multiOpTx = new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })
      .addOperation(paymentOp)
      .addOperation(paymentOp)
      .setTimeout(0)
      .build()
      .toXDR();
    expect(inspectSorobanTransactionEnvelopeXdr(multiOpTx).ok).toBe(false);
  });

  it("fails closed on 257-node sub-invocation padding and 257-entry auth padding, and blocks signAndEnforceEnvelope", async () => {
    const makeBenignSub = () =>
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      });

    const hiddenRotate = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "rotate_signer",
          args: [],
        }),
      ),
      subInvocations: [],
    });

    const paddedSubTx = buildSampleSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      authEntries: [
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "claim_reward",
          subInvocations: [...Array.from({ length: 255 }, () => makeBenignSub()), hiddenRotate],
        }),
      ],
    });

    const subInspectRes = inspectSorobanTransactionEnvelopeXdr(paddedSubTx, {
      walletCAddress: WALLET_C,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    expect(subInspectRes.ok).toBe(false);

    const multiAuthEntries = Array.from({ length: 256 }, (_, idx) =>
      makeAddressAuthEntry({
        signerAddress: WALLET_C,
        contractId: USDC_SAC_TESTNET,
        functionName: "transfer",
        nonce: BigInt(idx + 1),
      }),
    );
    multiAuthEntries.push(
      makeAddressAuthEntry({
        signerAddress: WALLET_C,
        contractId: WALLET_C,
        functionName: "rotate_signer",
        nonce: 257n,
      }),
    );
    const multiEntryTx = buildSampleSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      authEntries: multiAuthEntries,
    });

    const multiInspectRes = inspectSorobanTransactionEnvelopeXdr(multiEntryTx, {
      walletCAddress: WALLET_C,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    expect(multiInspectRes.ok).toBe(false);

    const signPayloadHex = vi.fn(async () => "aa".repeat(64));
    for (const truncatedXdr of [paddedSubTx, multiEntryTx]) {
      await expect(
        signAndEnforceEnvelope({
          rpcUrl: "https://soroban-testnet.stellar.org",
          assembledXdrB64: truncatedXdr,
          walletCAddress: WALLET_C,
          networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
          expirationLedger: 7_000_000,
          signPayloadHex,
        }),
      ).rejects.toThrow(/256-node safety limit/);
    }
    expect(signPayloadHex).not.toHaveBeenCalled();
  });
});
