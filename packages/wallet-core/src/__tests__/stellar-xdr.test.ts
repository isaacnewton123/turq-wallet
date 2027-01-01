import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Account,
  Address,
  Asset,
  hash,
  nativeToScVal,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { FetchTimeoutError, isAbortError, isTimeoutError } from "../fetch-with-timeout";
import {
  buildClassicMigrationXdrAndCli,
  buildUnsignedInvokeXdr,
  bytesToHex,
  decodeScValReadable,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  evaluateSorobanAuthRisks,
  hexToBytes,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
  inspectSorobanTransactionEnvelopeXdr,
  resolveExpirationLedger,
  signAndEnforceEnvelope,
  simulateContractRead,
  simulateRawRpc,
} from "../stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  friendlyKnownContractLabel,
  friendlyRiskMeta,
  isValidCAddress,
} from "../stroops-format";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("Soroban Protocol 30 XDR builders & pure-Uint8Array helpers", () => {
  it("converts hex and bytes without Node Buffer", () => {
    const sample = new Uint8Array([0, 15, 16, 255]);
    expect(bytesToHex(sample)).toBe("000f10ff");
    expect(hexToBytes("0x000f10ff")).toEqual(sample);
    expect(() => hexToBytes("abc")).toThrow();
  });

  it("derives bootstrap factory contract ID deterministically", () => {
    const id1 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    const id2 = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);
    expect(isValidCAddress(id1)).toBe(true);
    expect(id1).toBe(id2);
    expect(id1.startsWith("C")).toBe(true);
    expect(id1).toHaveLength(56);
  });

  it("encodes typed ScVal arguments and decodes readable values", () => {
    const addr = encodeTypedScVal("address", WALLET_C);
    const amt = encodeTypedScVal("i128", "25000000");
    const flag = encodeTypedScVal("bool", "true");
    const digest = encodeTypedScVal("bytesN32", "0x" + "ab".repeat(32));
    const note = encodeTypedScVal("string", "Turq attestation");
    const optNone = encodeTypedScVal("option_i128", "");
    const optNoneWord = encodeTypedScVal("option_i128", "none");
    const optSome = encodeTypedScVal("option_i128", "50000000");

    expect(addr.type).toBe("scvAddress");
    expect(amt.type).toBe("scvI128");
    expect(flag.type).toBe("scvBool");
    expect(digest.type).toBe("scvBytes");
    expect(optNoneWord.type).toBe("scvVoid");
    expect(() => encodeTypedScVal("bytesN32", "aa".repeat(16))).toThrow();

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

    const env = xdr.TransactionEnvelope.fromXDR(baseB64, "base64");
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
    expect(plan.cliCommand).toContain("--amount 100000000");

    const env = xdr.TransactionEnvelope.fromXDR(plan.unsignedXdrB64, "base64");
    expect(env.type).toBe("envelopeTypeTx");
    if (env.type !== "envelopeTypeTx") return;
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
    const withTrailing = Buffer.concat([
      Buffer.from(validB64, "base64"),
      Buffer.from([1, 2, 3, 4]),
    ]);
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
      const dangerWarning = res.data.risks.warnings.find((w) => w.severity === "danger");
      expect(dangerWarning).toBeDefined();
      expect(dangerWarning?.title).not.toContain(fnName);
      expect(dangerWarning?.description).not.toContain(fnName);
      expect(dangerWarning?.description).not.toContain("ML-DSA-65");
      expect(dangerWarning?.technicalDetails?.contractMethod).toBe(fnName);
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
    const mainnetB64 = buildSampleAuthPreimage({ networkPassphrase: Networks.PUBLIC });
    const mainnetRes = inspectSorobanAuthPreimageXdr(mainnetB64, { walletCAddress: WALLET_C });
    expect(mainnetRes.ok).toBe(true);
    if (mainnetRes.ok) {
      expect(mainnetRes.data.networkMatchesExpected).toBe(false);
      expect(mainnetRes.data.networkName).toBe("Stellar Mainnet (Public)");
      expect(mainnetRes.data.risks.hasNetworkWarning).toBe(true);
      expect(mainnetRes.data.risks.warnings.some((w) => w.code === "NETWORK_MISMATCH")).toBe(true);
    }

    const unknownNetBytes = new Uint8Array(32).fill(0x5a);
    const unknownRes = inspectSorobanAuthPreimageXdr(
      buildSampleAuthPreimage({ networkIdBytes: unknownNetBytes }),
      { walletCAddress: WALLET_C },
    );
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
    const b64 = buildSampleAuthPreimage({ args: [deep] });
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

function buildInvokeTxWithAuthEntries(params: {
  contractId: string;
  functionName: string;
  args?: xdr.ScVal[];
  authEntries: xdr.SorobanAuthorizationEntry[];
}): string {
  const baseB64 = buildUnsignedInvokeXdr({
    sourceGAddress: RELAYER_G,
    contractId: params.contractId,
    method: params.functionName,
    args: params.args ?? [],
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  });
  const env = xdr.TransactionEnvelope.fromXDR(baseB64, "base64");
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
        auth: params.authEntries,
      }),
    ),
  });
  env.v1.tx.operations.splice(0, 1, updatedOp);
  return env.toXDR("base64");
}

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

describe("inspectSorobanTransactionAuthXdr", () => {
  it("decodes a single leaf SAC transfer transaction cleanly with zero warnings", () => {
    const args = [
      encodeTypedScVal("address", WALLET_C),
      encodeTypedScVal("address", RELAYER_G),
      encodeTypedScVal("i128", "25000000"),
    ];
    const txXdr = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      args,
      authEntries: [
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "transfer",
          args,
        }),
      ],
    });

    const res = inspectSorobanTransactionAuthXdr(txXdr, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(res.data.method).toBe("transfer");
    expect(res.data.entries).toHaveLength(1);
    expect(res.data.walletAuthCount).toBe(1);
    expect(res.data.hasNestedSubInvocations).toBe(false);
    expect(res.data.entries[0]?.matchesWallet).toBe(true);
    expect(res.data.entries[0]?.rootInvocation.functionName).toBe("transfer");
    expect(res.data.risks.isHighRisk).toBe(false);
    expect(res.data.risks.warnings).toHaveLength(0);
  });

  it("flags nested sub-invocations, self-call danger, and multiple wallet auth entries", () => {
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
    const nestedFreeze = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "set_frozen",
          args: [encodeTypedScVal("bool", "true")],
        }),
      ),
      subInvocations: [],
    });

    const txXdr = buildInvokeTxWithAuthEntries({
      contractId: USDC_SAC_TESTNET,
      functionName: "transfer",
      authEntries: [
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: USDC_SAC_TESTNET,
          functionName: "transfer",
          subInvocations: [nestedRotate, nestedFreeze],
          nonce: 1n,
        }),
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "transfer",
          nonce: 2n,
        }),
      ],
    });

    const res = inspectSorobanTransactionAuthXdr(txXdr, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.hasNestedSubInvocations).toBe(true);
    expect(res.data.walletAuthCount).toBe(2);
    expect(res.data.risks.isHighRisk).toBe(true);
    expect(res.data.risks.hasSelfCallDanger).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "NESTED_SUB_INVOCATIONS")).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "MULTIPLE_WALLET_AUTHS")).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "SELF_CALL_ROTATE_SIGNER")).toBe(true);
    expect(res.data.risks.warnings.some((w) => w.code === "SELF_CALL_SET_FROZEN")).toBe(true);
  });

  it("rejects empty, malformed, and trailing-byte transaction XDR", () => {
    expect(inspectSorobanTransactionAuthXdr("").ok).toBe(false);
    expect(inspectSorobanTransactionAuthXdr("AAAA").ok).toBe(false);
    expect(inspectSorobanTransactionAuthXdr("not!valid!base64").ok).toBe(false);

    const validTx = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      authEntries: [],
    });
    const withTrailing = Buffer.concat([Buffer.from(validTx, "base64"), Buffer.from([1, 2, 3])]);
    expect(inspectSorobanTransactionAuthXdr(withTrailing.toString("base64")).ok).toBe(false);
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

    const paddedSubTx = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      authEntries: [
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "transfer",
          subInvocations: [...Array.from({ length: 255 }, () => makeBenignSub()), hiddenRotate],
        }),
      ],
    });
    expect(inspectSorobanTransactionAuthXdr(paddedSubTx, { walletCAddress: WALLET_C }).ok).toBe(
      false,
    );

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
    const multiEntryTx = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      authEntries: multiAuthEntries,
    });
    expect(inspectSorobanTransactionAuthXdr(multiEntryTx, { walletCAddress: WALLET_C }).ok).toBe(
      false,
    );
  });
});

describe("inspectSorobanTransactionEnvelopeXdr", () => {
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
    const withTrailing = Buffer.concat([Buffer.from(validTx, "base64"), Buffer.from([1, 2, 3, 4])]);
    expect(inspectSorobanTransactionEnvelopeXdr(withTrailing.toString("base64")).ok).toBe(false);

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

  it("decodes createContractV2 outer host functions with constructor args", () => {
    const wasmHash = new Uint8Array(32).fill(0xab);
    const createV2 = xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new xdr.CreateContractArgsV2({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(WALLET_C).toScAddress(),
            salt: new Uint8Array(32),
          }),
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
        constructorArgs: [encodeTypedScVal("string", "init")],
      }),
    );

    const txXdr = buildSampleSorobanTxXdr({ hostFunction: createV2 });
    const res = inspectSorobanTransactionEnvelopeXdr(txXdr, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.outerInvocation.kind).toBe("create_contract_v2");
    expect(res.data.outerInvocation.functionName).toBe("create_contract_v2");
    expect(res.data.outerInvocation.args).toEqual(['"init"']);
    expect(res.data.outerInvocation.createContractDetails?.deployerAddress).toBe(WALLET_C);
    expect(res.data.outerInvocation.createContractDetails?.wasmHashHex).toBe("ab".repeat(32));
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

    expect(
      inspectSorobanTransactionEnvelopeXdr(paddedSubTx, {
        walletCAddress: WALLET_C,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }).ok,
    ).toBe(false);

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

    expect(
      inspectSorobanTransactionEnvelopeXdr(multiEntryTx, {
        walletCAddress: WALLET_C,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }).ok,
    ).toBe(false);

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

describe("simulateRawRpc timeout guard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("attaches a bounded AbortSignal to Soroban RPC simulateTransaction requests", async () => {
    let seenSignal: AbortSignal | null | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_input, init) => {
      seenSignal = init?.signal;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            latestLedger: 12345,
            minResourceFee: "1000",
            results: [{ auth: [] }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const result = await simulateRawRpc("https://soroban-testnet.stellar.org", "AAAA", "record");
    expect(result.latestLedger).toBe(12345);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(seenSignal?.aborted).toBe(false);
  });
});

describe("Plain-language warning copy and technicalDetails separation", () => {
  const FORBIDDEN_PRIMARY_TERMS = [
    "preimage",
    "SourceAccount",
    "Smart Account",
    "delegated authorization credentials",
    "Nested sub-invocations",
    "ML-DSA-65",
  ];

  const assertPlainPrimaryText = (title: string, description: string) => {
    const combined = `${title} ${description}`;
    for (const term of FORBIDDEN_PRIMARY_TERMS) {
      expect(combined).not.toContain(term);
    }
  };

  it("returns plain primary copy and structured technicalDetails for AUTHORIZING_ADDRESS_MISMATCH", () => {
    const assessment = evaluateSorobanAuthRisks({
      networkIdHex: bytesToHex(hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE))),
      networkName: "Stellar Testnet",
      expectedNetworkName: "Stellar Testnet",
      networkMatchesExpected: true,
      authorizingAddress: NATIVE_XLM_SAC_TESTNET,
      calls: [],
      walletCAddress: WALLET_C,
    });

    const warning = assessment.warnings.find((w) => w.code === "AUTHORIZING_ADDRESS_MISMATCH");
    expect(warning).toBeDefined();
    expect(warning?.severity).toBe("warning");
    assertPlainPrimaryText(warning!.title, warning!.description);
    expect(warning!.description).not.toContain(NATIVE_XLM_SAC_TESTNET);
    expect(warning?.technicalDetails?.authorizingAddress).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(warning?.technicalDetails?.technicalDetail).toContain("preimage");
    expect(warning?.technicalDetails?.technicalDetail).toContain(NATIVE_XLM_SAC_TESTNET);
  });

  it("returns plain primary copy and technicalDetails for SOURCE_ACCOUNT_AUTH, DELEGATED_CREDENTIALS, NESTED_SUB_INVOCATIONS, MULTIPLE_WALLET_AUTHS, and NO_WALLET_AUTH", () => {
    const nestedSub = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "transfer",
          args: [],
        }),
      ),
      subInvocations: [],
    });

    const sourceAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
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

    const delegatedEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: new xdr.SorobanAddressCredentials({
            address: Address.fromString(WALLET_C).toScAddress(),
            nonce: 10n,
            signatureExpirationLedger: 7_000_000,
            signature: xdr.ScVal.scvVoid(),
          }),
          delegates: [],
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
        subInvocations: [nestedSub],
      }),
    });

    const txWithMultipleRisks = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      authEntries: [
        sourceAccountEntry,
        delegatedEntry,
        makeAddressAuthEntry({
          signerAddress: WALLET_C,
          contractId: USDC_SAC_TESTNET,
          functionName: "transfer",
          nonce: 11n,
        }),
      ],
    });

    const res = inspectSorobanTransactionAuthXdr(txWithMultipleRisks, { walletCAddress: WALLET_C });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const byCode = new Map(res.data.risks.warnings.map((w) => [w.code, w]));
    for (const code of [
      "SOURCE_ACCOUNT_AUTH",
      "DELEGATED_CREDENTIALS",
      "NESTED_SUB_INVOCATIONS",
      "MULTIPLE_WALLET_AUTHS",
    ] as const) {
      const warning = byCode.get(code);
      expect(warning).toBeDefined();
      assertPlainPrimaryText(warning!.title, warning!.description);
      expect(warning?.technicalDetails?.technicalDetail).toBeTruthy();
    }

    expect(byCode.get("SOURCE_ACCOUNT_AUTH")?.severity).toBe("danger");
    expect(byCode.get("SOURCE_ACCOUNT_AUTH")?.technicalDetails?.credentialType).toBe(
      "sorobanCredentialsSourceAccount",
    );
    expect(byCode.get("SOURCE_ACCOUNT_AUTH")?.technicalDetails?.technicalDetail).toContain(
      "SourceAccount",
    );
    expect(byCode.get("DELEGATED_CREDENTIALS")?.technicalDetails?.credentialType).toBe(
      "sorobanCredentialsAddressWithDelegates",
    );
    expect(byCode.get("DELEGATED_CREDENTIALS")?.technicalDetails?.technicalDetail).toContain(
      "delegated authorization credentials",
    );
    expect(byCode.get("NESTED_SUB_INVOCATIONS")?.technicalDetails?.isNested).toBe(true);
    expect(byCode.get("MULTIPLE_WALLET_AUTHS")?.technicalDetails?.walletAuthCount).toBe(2);

    const noWalletAuthTx = buildInvokeTxWithAuthEntries({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      authEntries: [],
    });
    const noWalletRes = inspectSorobanTransactionAuthXdr(noWalletAuthTx, {
      walletCAddress: WALLET_C,
    });
    expect(noWalletRes.ok).toBe(true);
    if (!noWalletRes.ok) return;

    const noWalletWarning = noWalletRes.data.risks.warnings.find(
      (w) => w.code === "NO_WALLET_AUTH",
    );
    expect(noWalletWarning).toBeDefined();
    expect(noWalletWarning?.severity).toBe("warning");
    assertPlainPrimaryText(noWalletWarning!.title, noWalletWarning!.description);
    expect(noWalletWarning?.technicalDetails?.technicalDetail).toContain("Smart Account");
  });

  it("omits ML-DSA-65 from friendlyRiskMeta(SIGNER_ROTATION) and labels known contracts via friendlyKnownContractLabel", () => {
    const signerRisk = friendlyRiskMeta("SIGNER_ROTATION");
    expect(signerRisk.title).toContain("Signing key rotation");
    expect(signerRisk.description).not.toContain("ML-DSA-65");
    expect(signerRisk.description).toContain("previous signing key will immediately stop working");

    expect(friendlyKnownContractLabel(NATIVE_XLM_SAC_TESTNET)).toBe("Stellar Lumens (XLM)");
    expect(friendlyKnownContractLabel(USDC_SAC_TESTNET)).toBe("USD Coin (USDC)");
    expect(friendlyKnownContractLabel(WALLET_C)).toBeNull();
    expect(friendlyKnownContractLabel(RELAYER_G)).toBeNull();
  });
});

describe("simulateContractRead", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("builds an unsigned contract call, forwards timeout/signal, and decodes ScVal return values", async () => {
    const retvalXdr = nativeToScVal(42_500_000n, { type: "i128" }).toXDR("base64");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            latestLedger: 12345,
            results: [{ xdr: retvalXdr, auth: [] }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const controller = new AbortController();
    const value = await simulateContractRead({
      rpcUrl: "https://soroban-testnet.stellar.org",
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "balance",
      args: [Address.fromString(WALLET_C).toScVal()],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      signal: controller.signal,
    });

    expect(value).toBe(42_500_000n);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    const reqBody = JSON.parse(String(init?.body)) as {
      method: string;
      params: { transaction: string; authMode?: string };
    };
    expect(reqBody.method).toBe("simulateTransaction");
    expect(reqBody.params.authMode).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });

  it("returns null for scvVoid or missing simulation results", async () => {
    const voidXdr = xdr.ScVal.scvVoid().toXDR("base64");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { latestLedger: 12345, results: [{ xdr: voidXdr }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { latestLedger: 12345, results: [] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const baseParams = {
      rpcUrl: "https://soroban-testnet.stellar.org",
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "balance",
      args: [Address.fromString(WALLET_C).toScVal()],
    };

    expect(await simulateContractRead(baseParams)).toBeNull();
    expect(await simulateContractRead(baseParams)).toBeNull();
  });

  it("throws AbortError when cancelled by caller signal and FetchTimeoutError on timeout", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          reject(init?.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (init?.signal?.aborted) {
          onAbort();
          return;
        }
        init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    });

    const controller = new AbortController();
    const abortedPromise = simulateContractRead({
      rpcUrl: "https://soroban-testnet.stellar.org",
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "balance",
      args: [Address.fromString(WALLET_C).toScVal()],
      signal: controller.signal,
    });
    controller.abort();

    let abortErr: unknown;
    try {
      await abortedPromise;
    } catch (err) {
      abortErr = err;
    }
    expect(isAbortError(abortErr)).toBe(true);
    expect(isTimeoutError(abortErr)).toBe(false);

    let timeoutErr: unknown;
    try {
      await simulateContractRead({
        rpcUrl: "https://soroban-testnet.stellar.org",
        sourceGAddress: RELAYER_G,
        contractId: NATIVE_XLM_SAC_TESTNET,
        method: "balance",
        args: [Address.fromString(WALLET_C).toScVal()],
        timeoutMs: 15,
      });
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(FetchTimeoutError);
    expect(isTimeoutError(timeoutErr)).toBe(true);
    expect(isAbortError(timeoutErr)).toBe(false);
  });
});

describe("Soroban transaction inspector shared envelope validation and network resolution parity", () => {
  it("rejects empty, malformed base64, trailing bytes, non-V1 envelopes, multi-op, and non-invokeHostFunction XDR across both inspectors with caller-specific messages", () => {
    const validTx = buildSampleSorobanTxXdr({});
    const withTrailing = Buffer.concat([
      Buffer.from(validTx, "base64"),
      Buffer.from([1, 2, 3, 4]),
    ]).toString("base64");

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
      .build();
    const nonSorobanTxXdr = nonSorobanTx.toXDR();

    const feeBumpXdr = TransactionBuilder.buildFeeBumpTransaction(
      RELAYER_G,
      "200",
      nonSorobanTx,
      STELLAR_TESTNET_PASSPHRASE,
    ).toXDR();

    const multiOpTxXdr = new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })
      .addOperation(paymentOp)
      .addOperation(paymentOp)
      .setTimeout(0)
      .build()
      .toXDR();

    const cases: Array<{
      label: string;
      input: string;
      expectedAuthError: string;
      expectedEnvelopeError: string;
    }> = [
      {
        label: "empty input",
        input: "",
        expectedAuthError: "Invalid Soroban transaction XDR: Missing preimageXdr in request.",
        expectedEnvelopeError: "Invalid Soroban transaction XDR: Missing unsignedXdr in request.",
      },
      {
        label: "malformed base64",
        input: "not!valid!base64",
        expectedAuthError:
          "Invalid Soroban transaction XDR: Malformed base64 encoding in preimageXdr.",
        expectedEnvelopeError:
          "Invalid Soroban transaction XDR: Malformed base64 encoding in unsignedXdr.",
      },
      {
        label: "trailing bytes",
        input: withTrailing,
        expectedAuthError:
          "Invalid Soroban transaction XDR: TransactionEnvelope: trailing 4 byte(s) after XDR value",
        expectedEnvelopeError:
          "Invalid Soroban transaction XDR: TransactionEnvelope: trailing 4 byte(s) after XDR value",
      },
      {
        label: "non-V1 envelope",
        input: feeBumpXdr,
        expectedAuthError:
          'Unsupported transaction envelope type "envelopeTypeTxFeeBump". Expected TransactionV1Envelope.',
        expectedEnvelopeError:
          'Unsupported TransactionEnvelope type "envelopeTypeTxFeeBump". Only TransactionV1Envelope is supported.',
      },
      {
        label: "multi-operation transaction",
        input: multiOpTxXdr,
        expectedAuthError: "Expected a single-operation transaction, found 2 operations.",
        expectedEnvelopeError:
          "Unsupported transaction operation count (2). Expected exactly 1 invokeHostFunction operation.",
      },
      {
        label: "non-invokeHostFunction operation",
        input: nonSorobanTxXdr,
        expectedAuthError: 'Unsupported operation type "payment". Expected InvokeHostFunction.',
        expectedEnvelopeError:
          'Unsupported operation type "payment". Only invokeHostFunction operations are supported.',
      },
    ];

    for (const c of cases) {
      const authRes = inspectSorobanTransactionAuthXdr(c.input);
      const envRes = inspectSorobanTransactionEnvelopeXdr(c.input);
      expect(authRes.ok, `auth inspector should reject ${c.label}`).toBe(false);
      expect(envRes.ok, `envelope inspector should reject ${c.label}`).toBe(false);
      if (!authRes.ok) {
        expect(authRes.error).toBe(c.expectedAuthError);
      }
      if (!envRes.ok) {
        expect(envRes.error).toBe(c.expectedEnvelopeError);
      }
    }
  });

  it("handles omitted, undefined, null, matching, and mismatched networkPassphrase identically across both inspectors", () => {
    const txXdr = buildSampleSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "transfer",
      outerArgs: [encodeTypedScVal("i128", "10000000")],
    });

    const defaultOptionVariants: Array<{
      label: string;
      authOptions?: {
        walletCAddress?: string | null;
        networkPassphrase?: string;
        expectedNetworkPassphrase?: string;
      };
      envOptions?: {
        walletCAddress?: string | null;
        networkPassphrase?: string | null;
        expectedNetworkPassphrase?: string;
      };
    }> = [
      { label: "omitted options" },
      {
        label: "undefined networkPassphrase",
        authOptions: { networkPassphrase: undefined },
        envOptions: { networkPassphrase: undefined },
      },
      {
        label: "null networkPassphrase",
        authOptions: { networkPassphrase: null as unknown as string },
        envOptions: { networkPassphrase: null },
      },
    ];

    for (const variant of defaultOptionVariants) {
      const authRes = inspectSorobanTransactionAuthXdr(txXdr, variant.authOptions);
      const envRes = inspectSorobanTransactionEnvelopeXdr(txXdr, variant.envOptions);
      expect(authRes.ok, `auth inspector (${variant.label})`).toBe(true);
      expect(envRes.ok, `envelope inspector (${variant.label})`).toBe(true);
      if (!authRes.ok || !envRes.ok) continue;

      expect(authRes.data.networkIdHex).toBe(envRes.data.networkIdHex);
      expect(authRes.data.networkName).toBe("Stellar Testnet");
      expect(envRes.data.networkName).toBe("Stellar Testnet");
      expect(authRes.data.expectedNetworkName).toBe("Stellar Testnet");
      expect(envRes.data.expectedNetworkName).toBe("Stellar Testnet");
      expect(authRes.data.networkMatchesExpected).toBe(true);
      expect(envRes.data.networkMatchesExpected).toBe(true);
      expect(envRes.data.networkPassphrase).toBe(STELLAR_TESTNET_PASSPHRASE);
      expect(authRes.data.risks.hasNetworkWarning).toBe(false);
      expect(envRes.data.risks.hasNetworkWarning).toBe(false);
    }

    for (const passphrase of [Networks.PUBLIC, "Custom Unrecognized Network ; 2026"]) {
      const authRes = inspectSorobanTransactionAuthXdr(txXdr, {
        walletCAddress: WALLET_C,
        networkPassphrase: passphrase,
      });
      const envRes = inspectSorobanTransactionEnvelopeXdr(txXdr, {
        walletCAddress: WALLET_C,
        networkPassphrase: passphrase,
      });
      expect(authRes.ok).toBe(true);
      expect(envRes.ok).toBe(true);
      if (!authRes.ok || !envRes.ok) continue;

      expect(authRes.data.networkIdHex).toBe(envRes.data.networkIdHex);
      expect(authRes.data.networkName).toBe(envRes.data.networkName);
      expect(authRes.data.expectedNetworkName).toBe(envRes.data.expectedNetworkName);
      expect(authRes.data.networkMatchesExpected).toBe(false);
      expect(envRes.data.networkMatchesExpected).toBe(false);
      expect(authRes.data.risks.hasNetworkWarning).toBe(true);
      expect(envRes.data.risks.hasNetworkWarning).toBe(true);
    }
  });
});

describe("resolveExpirationLedger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts JSON-RPC getLatestLedger with an AbortSignal and returns sequence + 60", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            id: "ledger_hash",
            protocolVersion: 30,
            sequence: 123_456,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const controller = new AbortController();
    const expiration = await resolveExpirationLedger("https://soroban-testnet.stellar.org", {
      signal: controller.signal,
    });

    expect(expiration).toBe(123_516);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://soroban-testnet.stellar.org");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "getLatestLedger",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });

  it("falls back to 60_000 on timeout or RPC error responses", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementationOnce((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          reject(init?.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        };
        if (init?.signal?.aborted) {
          onAbort();
          return;
        }
        init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    });

    const timedOut = await resolveExpirationLedger("https://soroban-testnet.stellar.org", {
      timeoutMs: 15,
    });
    expect(timedOut).toBe(60_000);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const rpcErrFallback = await resolveExpirationLedger("https://soroban-testnet.stellar.org");
    expect(rpcErrFallback).toBe(60_000);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Service Unavailable", { status: 503 }),
    );
    const httpErrFallback = await resolveExpirationLedger("https://soroban-testnet.stellar.org");
    expect(httpErrFallback).toBe(60_000);
  });

  it("re-throws AbortError when cancelled by caller signal", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementationOnce((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          reject(init?.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (init?.signal?.aborted) {
          onAbort();
          return;
        }
        init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    });

    const controller = new AbortController();
    const pending = resolveExpirationLedger("https://soroban-testnet.stellar.org", {
      signal: controller.signal,
    });
    controller.abort();

    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    expect(isAbortError(caught)).toBe(true);
    expect(isTimeoutError(caught)).toBe(false);
  });
});
