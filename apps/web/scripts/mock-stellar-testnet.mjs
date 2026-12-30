import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

function loadStellarSdk() {
  const localRequire = createRequire(import.meta.url);
  try {
    return localRequire("@stellar/stellar-sdk");
  } catch (primaryErr) {
    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const extPkg = path.resolve(scriptDir, "../../extension/package.json");
    try {
      return createRequire(extPkg)("@stellar/stellar-sdk");
    } catch {
      throw primaryErr;
    }
  }
}

const { Address, Asset, hash, Keypair, nativeToScVal, scValToNative, StrKey, Transaction, xdr } =
  loadStellarSdk();

export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const NATIVE_XLM_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const USDC_SAC_TESTNET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const EXPOSED_CLASSIC_KEYPAIR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x21));
const CORP_ISSUER_KEYPAIR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x37));
export const EXPOSED_CLASSIC_G = EXPOSED_CLASSIC_KEYPAIR.publicKey();
export const CORP_ISSUER_G = CORP_ISSUER_KEYPAIR.publicKey();

function sha256Buf(data) {
  return createHash("sha256").update(data).digest();
}

function bytesToHex(buf) {
  return Buffer.from(buf).toString("hex");
}

function scAddressToStr(val) {
  if (!val) return null;
  if (val.type === "scvAddress") return Address.fromScVal(val).toString();
  return Address.fromScAddress(val).toString();
}

function getAddressCreds(creds) {
  switch (creds.type) {
    case "sorobanCredentialsAddress":
      return creds.address;
    case "sorobanCredentialsAddressV2":
      return creds.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return creds.addressWithDelegates.addressCredentials;
    default:
      return null;
  }
}

function deriveSmartAccountAddress(factoryId, networkPassphrase, pkBytes) {
  const networkId = sha256Buf(Buffer.from(networkPassphrase, "utf8"));
  const salt = sha256Buf(
    Buffer.concat([Buffer.from("turq:account:v1", "utf8"), Buffer.from(pkBytes)]),
  );
  const preimage = Buffer.concat([
    Buffer.from([0, 0, 0, 8]), // ENVELOPE_TYPE_CONTRACT_ID = 8
    networkId,
    Buffer.from([0, 0, 0, 0]), // CONTRACT_ID_PREIMAGE_FROM_ADDRESS = 0
    Buffer.from([0, 0, 0, 1]), // SC_ADDRESS_TYPE_CONTRACT = 1
    Buffer.from(StrKey.decodeContract(factoryId)),
    salt,
  ]);
  return StrKey.encodeContract(sha256Buf(preimage));
}

function computeCreateContractId(networkId, contractIdPreimage) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: Buffer.from(networkId),
      contractIdPreimage,
    }),
  );
  return StrKey.encodeContract(Buffer.from(hash(Buffer.from(preimage.toXDR()))));
}

function makeDefaultTxDataB64() {
  const data = new xdr.SorobanTransactionData({
    ext: xdr.SorobanTransactionDataExt.v0(),
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({
        readOnly: [],
        readWrite: [],
      }),
      instructions: 2_500_000,
      diskReadBytes: 4096,
      writeBytes: 1024,
    }),
    resourceFee: 450000n,
  });
  return data.toXDR("base64");
}

function makeAccountEntryXdrB64(gAddress, balance, seqNum) {
  const acctId = Keypair.fromPublicKey(gAddress).xdrAccountId();
  const entry = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: acctId,
      balance: BigInt(balance),
      seqNum: BigInt(seqNum),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    }),
  );
  return entry.toXDR("base64");
}

function makeContractDataEntryXdrB64(scAddr, ownerPkHex = null) {
  const storage = ownerPkHex
    ? [
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("OwnerPk")]),
          val: xdr.ScVal.scvBytes(Buffer.from(ownerPkHex, "hex")),
        }),
      ]
    : null;
  const entry = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: scAddr,
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 7)),
          storage,
        }),
      ),
    }),
  );
  return entry.toXDR("base64");
}

function optionI128ScVal(val) {
  if (val === null || val === undefined) {
    return xdr.ScVal.scvVoid();
  }
  return nativeToScVal(BigInt(val), { type: "i128" });
}

export async function startMockStellarTestnet(options = {}) {
  const { port = 0, host = "127.0.0.1" } = options;
  const networkId = sha256Buf(Buffer.from(STELLAR_TESTNET_PASSPHRASE, "utf8"));
  const corpSac = new Asset("CORP", CORP_ISSUER_G).contractId(STELLAR_TESTNET_PASSPHRASE);

  const state = {
    ledgerSeq: 50_000,
    nextNonce: 100n,
    simulatedMinResourceFee: "450000",
    classicAccounts: new Map(),
    uploadedWasms: new Set(),
    deployedContracts: new Set([NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET, corpSac]),
    factoryContractId: null,
    pulseContractId: null,
    smartAccounts: new Map(),
    sacBalances: new Map(), // `${sac}:${holder}` => bigint
    sacAdmins: new Map([[corpSac, CORP_ISSUER_G]]),
    pulseBalances: new Map(), // `${user}:${token}` => bigint
    settledTxs: new Map(),
    events: [],
    horizonAccounts: new Map(),
    horizonTxs: new Map(),
  };

  let eventSeq = 0;

  function emitContractEvent(contractId, topics, valueScVal, txHashHex, ledger) {
    eventSeq += 1;
    state.events.push({
      type: "contract",
      ledger,
      ledgerClosedAt: new Date().toISOString(),
      contractId,
      id: `${String(ledger).padStart(10, "0")}-${String(eventSeq).padStart(10, "0")}`,
      txHash: txHashHex,
      inSuccessfulContractCall: true,
      topic: topics.map((t) => t.toXDR("base64")),
      value: valueScVal.toXDR("base64"),
    });
  }

  function matchTopicPattern(pattern, eventTopics) {
    let pIdx = 0;
    let eIdx = 0;
    while (pIdx < pattern.length) {
      const token = pattern[pIdx];
      if (token === "**") return true;
      if (eIdx >= eventTopics.length) return false;
      if (token !== "*" && token !== eventTopics[eIdx]) return false;
      pIdx += 1;
      eIdx += 1;
    }
    return eIdx === eventTopics.length;
  }

  function matchesEventFilter(ev, filter) {
    if (filter.type && filter.type !== ev.type) return false;
    if (Array.isArray(filter.contractIds) && filter.contractIds.length > 0) {
      if (!filter.contractIds.includes(ev.contractId)) return false;
    }
    if (Array.isArray(filter.topics) && filter.topics.length > 0) {
      const topicMatch = filter.topics.some((pattern) => matchTopicPattern(pattern, ev.topic));
      if (!topicMatch) return false;
    }
    return true;
  }

  state.horizonAccounts.set(EXPOSED_CLASSIC_G, {
    id: EXPOSED_CLASSIC_G,
    subentry_count: 1,
    num_sponsoring: 0,
    num_sponsored: 0,
    thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
    flags: {
      auth_required: false,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
    signers: [{ key: EXPOSED_CLASSIC_G, weight: 1, type: "ed25519_public_key" }],
    balances: [
      {
        asset_type: "credit_alphanum4",
        asset_code: "CORP",
        asset_issuer: CORP_ISSUER_G,
        balance: "50.0000000",
        is_authorized: true,
        is_clawback_enabled: true,
      },
      {
        asset_type: "native",
        balance: "250.0000000",
      },
    ],
  });
  state.horizonTxs.set(EXPOSED_CLASSIC_G, [
    { source_account: EXPOSED_CLASSIC_G, successful: true },
    { source_account: EXPOSED_CLASSIC_G, successful: true },
  ]);

  state.horizonAccounts.set(CORP_ISSUER_G, {
    id: CORP_ISSUER_G,
    subentry_count: 0,
    thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
    flags: {
      auth_required: true,
      auth_revocable: true,
      auth_immutable: false,
      auth_clawback_enabled: true,
    },
    signers: [{ key: CORP_ISSUER_G, weight: 1, type: "ed25519_public_key" }],
    balances: [{ asset_type: "native", balance: "100.0000000" }],
  });

  function ensureAuthorizer(
    authorizer,
    sourceG,
    invokeContractArgs,
    authEntries,
    authMode,
    transferAmt,
  ) {
    if (authorizer === sourceG) {
      return [
        new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function:
              xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                invokeContractArgs,
              ),
            subInvocations: [],
          }),
        }),
      ];
    }

    if (authMode === "record" || !authEntries || authEntries.length === 0) {
      state.nextNonce += 1n;
      const entry = new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
          new xdr.SorobanAddressCredentials({
            address: Address.fromString(authorizer).toScAddress(),
            nonce: state.nextNonce,
            signatureExpirationLedger: state.ledgerSeq + 200,
            signature: xdr.ScVal.scvVoid(),
          }),
        ),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function:
            xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
              invokeContractArgs,
            ),
          subInvocations: [],
        }),
      });
      return [entry];
    }

    const matching = authEntries.find((e) => {
      const creds = getAddressCreds(e.credentials);
      return creds && scAddressToStr(creds.address) === authorizer;
    });
    if (!matching) {
      throw new Error(`Missing SorobanAuthorizationEntry for ${authorizer}`);
    }
    const creds = getAddressCreds(matching.credentials);
    if (!creds || creds.signature.type !== "scvBytes") {
      throw new Error("Smart account authorization signature must be Bytes");
    }
    const sigLen = creds.signature.bytes.value.length;
    if (sigLen !== 3309) {
      throw new Error(`Expected 3309-byte ML-DSA-65 signature, got ${sigLen}`);
    }

    const acct = state.smartAccounts.get(authorizer);
    if (acct) {
      const fnName = invokeContractArgs.functionName.toString();
      const targetCid = scAddressToStr(invokeContractArgs.contractAddress);
      if (
        acct.isFrozen &&
        !(targetCid === authorizer && (fnName === "set_frozen" || fnName === "rotate_signer"))
      ) {
        throw new Error("TurqAccount Error(Contract, #1): AccountFrozen");
      }
      if (acct.maxPerTx !== null && transferAmt !== null && transferAmt > acct.maxPerTx) {
        throw new Error("TurqAccount Error(Contract, #3): ExceedsMaxPerTx");
      }
    }

    return authEntries;
  }

  function executeOrSimHostFn(hostFn, authEntries, sourceG, authMode, commit, txMeta = null) {
    switch (hostFn.type) {
      case "hostFunctionTypeUploadContractWasm": {
        const wasmBuf = Buffer.from(hostFn.wasm?.value ?? hostFn.wasm);
        const digest = sha256Buf(wasmBuf);
        if (commit) state.uploadedWasms.add(bytesToHex(digest));
        return { ret: xdr.ScVal.scvBytes(digest), auth: [] };
      }
      case "hostFunctionTypeCreateContract": {
        const cid = computeCreateContractId(networkId, hostFn.createContract.contractIdPreimage);
        if (commit) {
          state.deployedContracts.add(cid);
          if (state.factoryContractId && !state.pulseContractId) {
            state.pulseContractId = cid;
          }
        }
        return { ret: Address.fromString(cid).toScVal(), auth: [] };
      }
      case "hostFunctionTypeCreateContractV2": {
        const cid = computeCreateContractId(networkId, hostFn.createContractV2.contractIdPreimage);
        if (commit) {
          state.deployedContracts.add(cid);
          if (!state.factoryContractId) {
            state.factoryContractId = cid;
          }
        }
        return { ret: Address.fromString(cid).toScVal(), auth: [] };
      }
      case "hostFunctionTypeInvokeContract": {
        const invoke = hostFn.invokeContract;
        const target = scAddressToStr(invoke.contractAddress);
        const method = invoke.functionName.toString();
        const args = invoke.args;

        if (method === "deploy_account") {
          if (
            !state.factoryContractId ||
            target !== state.factoryContractId ||
            !state.deployedContracts.has(target)
          ) {
            throw new Error(
              `HostError: Error(Storage, MissingValue): factory contract ${target} is not deployed`,
            );
          }
          const pkVal = args[0];
          if (!pkVal || pkVal.type !== "scvBytes") {
            throw new Error("deploy_account expects BytesN<1952>");
          }
          const pkBytes = pkVal.bytes.value;
          if (pkBytes.length !== 1952) {
            throw new Error(`Invalid ML-DSA-65 PK length: ${pkBytes.length}`);
          }
          const cAddr = deriveSmartAccountAddress(target, STELLAR_TESTNET_PASSPHRASE, pkBytes);
          if (commit) {
            state.deployedContracts.add(cAddr);
            if (!state.smartAccounts.has(cAddr)) {
              state.smartAccounts.set(cAddr, {
                ownerPkHex: bytesToHex(pkBytes),
                isFrozen: false,
                maxPerTx: null,
              });
              if (txMeta) {
                emitContractEvent(
                  target,
                  [xdr.ScVal.scvSymbol("account_deployed"), Address.fromString(cAddr).toScVal()],
                  nativeToScVal({ public_key_hash: sha256Buf(Buffer.from(pkBytes)) }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
          }
          return { ret: Address.fromString(cAddr).toScVal(), auth: [] };
        }

        if (
          ["is_frozen", "get_max_per_tx", "set_frozen", "set_max_per_tx", "rotate_signer"].includes(
            method,
          )
        ) {
          const acct = state.smartAccounts.get(target);
          if (!acct) {
            throw new Error(
              `HostError: Error(Storage, MissingValue): smart account ${target} is not deployed`,
            );
          }
          if (method === "is_frozen") {
            return { ret: xdr.ScVal.scvBool(acct.isFrozen), auth: [] };
          }
          if (method === "get_max_per_tx") {
            return { ret: optionI128ScVal(acct.maxPerTx), auth: [] };
          }
          if (method === "set_frozen") {
            const frozen = Boolean(scValToNative(args[0]));
            const auth = ensureAuthorizer(target, sourceG, invoke, authEntries, authMode, null);
            if (commit) {
              acct.isFrozen = frozen;
              if (txMeta) {
                emitContractEvent(
                  target,
                  [xdr.ScVal.scvSymbol("freeze_toggled"), Address.fromString(target).toScVal()],
                  nativeToScVal({ frozen }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
            return { ret: xdr.ScVal.scvVoid(), auth };
          }
          if (method === "set_max_per_tx") {
            const nextCap = args[0]?.type === "scvVoid" ? null : BigInt(scValToNative(args[0]));
            const auth = ensureAuthorizer(target, sourceG, invoke, authEntries, authMode, null);
            if (commit) {
              acct.maxPerTx = nextCap;
              if (txMeta) {
                emitContractEvent(
                  target,
                  [xdr.ScVal.scvSymbol("policy_updated"), Address.fromString(target).toScVal()],
                  xdr.ScVal.scvVoid(),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
            return { ret: xdr.ScVal.scvVoid(), auth };
          }
          if (method === "rotate_signer") {
            const auth = ensureAuthorizer(target, sourceG, invoke, authEntries, authMode, null);
            if (commit && args[0]?.type === "scvBytes") {
              acct.ownerPkHex = bytesToHex(args[0].bytes.value);
              if (txMeta) {
                emitContractEvent(
                  target,
                  [xdr.ScVal.scvSymbol("signer_rotated"), Address.fromString(target).toScVal()],
                  xdr.ScVal.scvVoid(),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
            return { ret: xdr.ScVal.scvVoid(), auth };
          }
        }

        if (method === "admin" && state.sacAdmins.has(target)) {
          return { ret: Address.fromString(state.sacAdmins.get(target)).toScVal(), auth: [] };
        }

        if (method === "balance") {
          const holder = scAddressToStr(args[0]);
          const bal = state.sacBalances.get(`${target}:${holder}`) ?? 0n;
          return { ret: nativeToScVal(bal, { type: "i128" }), auth: [] };
        }

        if (method === "transfer") {
          const from = scAddressToStr(args[0]);
          const to = scAddressToStr(args[1]);
          const amount = BigInt(scValToNative(args[2]));
          if (amount <= 0n) throw new Error("transfer amount must be positive");

          const auth = ensureAuthorizer(from, sourceG, invoke, authEntries, authMode, amount);
          const curFrom = state.sacBalances.get(`${target}:${from}`) ?? 0n;
          if (curFrom < amount) {
            throw new Error(`insufficient SAC balance: have ${curFrom}, need ${amount}`);
          }
          if (commit) {
            state.sacBalances.set(`${target}:${from}`, curFrom - amount);
            const curTo = state.sacBalances.get(`${target}:${to}`) ?? 0n;
            state.sacBalances.set(`${target}:${to}`, curTo + amount);
            if (txMeta) {
              emitContractEvent(
                target,
                [
                  xdr.ScVal.scvSymbol("transfer"),
                  Address.fromString(from).toScVal(),
                  Address.fromString(to).toScVal(),
                  xdr.ScVal.scvString(target === NATIVE_XLM_SAC_TESTNET ? "native" : "USDC"),
                ],
                nativeToScVal(amount, { type: "i128" }),
                txMeta.txHashHex,
                txMeta.ledger,
              );
            }
          }
          return { ret: xdr.ScVal.scvVoid(), auth };
        }

        if (state.pulseContractId && target === state.pulseContractId) {
          if (method === "deposit") {
            const user = scAddressToStr(args[0]);
            const token = scAddressToStr(args[1]);
            const amount = BigInt(scValToNative(args[2]));
            if (amount <= 0n) throw new Error("PulseError #1: InvalidAmount");
            const auth = ensureAuthorizer(user, sourceG, invoke, authEntries, authMode, amount);
            const userBal = state.sacBalances.get(`${token}:${user}`) ?? 0n;
            if (userBal < amount) {
              throw new Error(
                `insufficient SAC balance for deposit: have ${userBal}, need ${amount}`,
              );
            }
            const curVault = state.pulseBalances.get(`${user}:${token}`) ?? 0n;
            const nextVault = curVault + amount;
            if (commit) {
              state.sacBalances.set(`${token}:${user}`, userBal - amount);
              const pulseBal = state.sacBalances.get(`${token}:${target}`) ?? 0n;
              state.sacBalances.set(`${token}:${target}`, pulseBal + amount);
              state.pulseBalances.set(`${user}:${token}`, nextVault);
              if (txMeta) {
                emitContractEvent(
                  token,
                  [
                    xdr.ScVal.scvSymbol("transfer"),
                    Address.fromString(user).toScVal(),
                    Address.fromString(target).toScVal(),
                    xdr.ScVal.scvString(token === NATIVE_XLM_SAC_TESTNET ? "native" : "USDC"),
                  ],
                  nativeToScVal(amount, { type: "i128" }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
                emitContractEvent(
                  target,
                  [
                    xdr.ScVal.scvSymbol("deposited"),
                    Address.fromString(user).toScVal(),
                    Address.fromString(token).toScVal(),
                  ],
                  nativeToScVal({ amount, new_balance: nextVault }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
            return { ret: nativeToScVal(nextVault, { type: "i128" }), auth };
          }
          if (method === "withdraw") {
            const user = scAddressToStr(args[0]);
            const token = scAddressToStr(args[1]);
            const amount = BigInt(scValToNative(args[2]));
            if (amount <= 0n) throw new Error("PulseError #1: InvalidAmount");
            const auth = ensureAuthorizer(user, sourceG, invoke, authEntries, authMode, null);
            const curVault = state.pulseBalances.get(`${user}:${token}`) ?? 0n;
            if (curVault < amount) throw new Error("PulseError #2: InsufficientBalance");
            const remaining = curVault - amount;
            if (commit) {
              state.pulseBalances.set(`${user}:${token}`, remaining);
              const pulseBal = state.sacBalances.get(`${token}:${target}`) ?? 0n;
              state.sacBalances.set(`${token}:${target}`, pulseBal - amount);
              const userBal = state.sacBalances.get(`${token}:${user}`) ?? 0n;
              state.sacBalances.set(`${token}:${user}`, userBal + amount);
              if (txMeta) {
                emitContractEvent(
                  token,
                  [
                    xdr.ScVal.scvSymbol("transfer"),
                    Address.fromString(target).toScVal(),
                    Address.fromString(user).toScVal(),
                    xdr.ScVal.scvString(token === NATIVE_XLM_SAC_TESTNET ? "native" : "USDC"),
                  ],
                  nativeToScVal(amount, { type: "i128" }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
                emitContractEvent(
                  target,
                  [
                    xdr.ScVal.scvSymbol("withdrawn"),
                    Address.fromString(user).toScVal(),
                    Address.fromString(token).toScVal(),
                  ],
                  nativeToScVal({ amount, remaining_balance: remaining }),
                  txMeta.txHashHex,
                  txMeta.ledger,
                );
              }
            }
            return { ret: nativeToScVal(remaining, { type: "i128" }), auth };
          }
          if (method === "balance_of") {
            const user = scAddressToStr(args[0]);
            const token = scAddressToStr(args[1]);
            const bal = state.pulseBalances.get(`${user}:${token}`) ?? 0n;
            return { ret: nativeToScVal(bal, { type: "i128" }), auth: [] };
          }
        }

        // Generic fallback simulation for arbitrary contracts
        return { ret: xdr.ScVal.scvVoid(), auth: [] };
      }
      default:
        throw new Error(`Unsupported host function ${hostFn.type}`);
    }
  }

  function handleRpc(reqBody) {
    const { id, method, params = {} } = reqBody;
    try {
      let result;
      switch (method) {
        case "getHealth":
          result = { status: "healthy", latestLedger: state.ledgerSeq, oldestLedger: 1 };
          break;
        case "getLatestLedger":
          result = {
            id: "mock_ledger_hash",
            protocolVersion: 30,
            sequence: state.ledgerSeq,
          };
          break;
        case "getLedgerEntries": {
          const entries = [];
          for (const keyB64 of params.keys ?? []) {
            const key = xdr.LedgerKey.fromXDR(keyB64, "base64");
            if (key.type === "account") {
              const g = StrKey.encodeEd25519PublicKey(
                Buffer.from(key.account.accountId.ed25519.value),
              );
              const acct = state.classicAccounts.get(g);
              if (acct) {
                entries.push({
                  key: keyB64,
                  xdr: makeAccountEntryXdrB64(g, acct.balance, acct.seqNum),
                  lastModifiedLedgerSeq: state.ledgerSeq,
                });
              }
            } else if (key.type === "contractData") {
              const cid = scAddressToStr(key.contractData.contract);
              if (cid && state.deployedContracts.has(cid)) {
                const acct = state.smartAccounts.get(cid);
                entries.push({
                  key: keyB64,
                  xdr: makeContractDataEntryXdrB64(
                    key.contractData.contract,
                    acct?.ownerPkHex ?? null,
                  ),
                  lastModifiedLedgerSeq: state.ledgerSeq,
                });
              }
            }
          }
          result = { entries, latestLedger: state.ledgerSeq };
          break;
        }
        case "simulateTransaction": {
          const env = xdr.TransactionEnvelope.fromXDR(params.transaction, "base64");
          const op = env.v1.tx.operations[0];
          const sourceG = StrKey.encodeEd25519PublicKey(
            Buffer.from(env.v1.tx.sourceAccount.ed25519.value),
          );
          const txData = makeDefaultTxDataB64();
          if (op.body.type === "extendFootprintTtl" || op.body.type === "restoreFootprint") {
            result = {
              latestLedger: state.ledgerSeq,
              minResourceFee: state.simulatedMinResourceFee,
              transactionData: txData,
            };
          } else if (op.body.type === "invokeHostFunction") {
            try {
              const out = executeOrSimHostFn(
                op.body.invokeHostFunctionOp.hostFunction,
                op.body.invokeHostFunctionOp.auth,
                sourceG,
                params.authMode ?? "record",
                false,
              );
              result = {
                latestLedger: state.ledgerSeq,
                minResourceFee: state.simulatedMinResourceFee,
                transactionData: txData,
                results: [
                  {
                    xdr: out.ret.toXDR("base64"),
                    auth: out.auth.map((a) => a.toXDR("base64")),
                  },
                ],
              };
            } catch (simErr) {
              result = {
                latestLedger: state.ledgerSeq,
                error: simErr instanceof Error ? simErr.message : String(simErr),
              };
            }
          } else {
            throw new Error(`Unsupported simulated op ${op.body.type}`);
          }
          break;
        }
        case "sendTransaction": {
          const tx = new Transaction(params.transaction, STELLAR_TESTNET_PASSPHRASE);
          const txHashHex = bytesToHex(tx.hash());
          const acct = state.classicAccounts.get(tx.source);
          if (!acct) {
            result = { status: "ERROR", errorResultXdr: "tx_no_account" };
            break;
          }
          if (BigInt(tx.sequence) !== acct.seqNum + 1n) {
            result = {
              status: "ERROR",
              errorResultXdr: `tx_bad_seq: expected ${acct.seqNum + 1n}, got ${tx.sequence}`,
            };
            break;
          }
          const kp = Keypair.fromPublicKey(tx.source);
          const txHashBuf = tx.hash();
          const sigValid = tx.signatures.some((dec) =>
            kp.verify(txHashBuf, Buffer.from(dec.signature.value)),
          );
          if (!sigValid) {
            result = { status: "ERROR", errorResultXdr: "tx_bad_auth" };
            break;
          }
          const env = xdr.TransactionEnvelope.fromXDR(params.transaction, "base64");
          const op = env.v1.tx.operations[0];
          const nextLedger = state.ledgerSeq + 1;
          const preEventCount = state.events.length;
          if (op.body.type === "invokeHostFunction") {
            const ihf = op.body.invokeHostFunctionOp;
            try {
              executeOrSimHostFn(
                ihf.hostFunction,
                ihf.auth,
                tx.source,
                ihf.auth.length === 0 ? "record" : "enforce",
                true,
                { txHashHex, ledger: nextLedger },
              );
            } catch (execErr) {
              state.events.length = preEventCount;
              result = {
                status: "ERROR",
                errorResultXdr: execErr instanceof Error ? execErr.message : String(execErr),
              };
              break;
            }
          }
          acct.seqNum += 1n;
          state.ledgerSeq = nextLedger;
          state.settledTxs.set(txHashHex, {
            hash: txHashHex,
            ledger: state.ledgerSeq,
          });
          result = {
            status: "PENDING",
            hash: txHashHex,
            latestLedger: state.ledgerSeq,
          };
          break;
        }
        case "getEvents": {
          const startLedger = Number(params.startLedger ?? 1);
          const endLedger =
            params.endLedger != null ? Number(params.endLedger) : Number.MAX_SAFE_INTEGER;
          const filters = Array.isArray(params.filters) ? params.filters : [];
          const limit = Math.min(Number(params.pagination?.limit ?? 100), 200);
          const matched = state.events
            .filter((ev) => ev.ledger >= startLedger && ev.ledger <= endLedger)
            .filter((ev) => filters.length === 0 || filters.some((f) => matchesEventFilter(ev, f)))
            .slice(0, limit);
          result = { events: matched, latestLedger: state.ledgerSeq };
          break;
        }
        case "getTransaction": {
          const settled = state.settledTxs.get(params.hash);
          result = settled
            ? {
                status: "SUCCESS",
                ledger: settled.ledger,
                txHash: settled.hash,
                resultXdr: "",
              }
            : { status: "NOT_FOUND" };
          break;
        }
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unknown method ${method}` },
          };
      }
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "POST" && url.pathname === "/rpc") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        const reply = handleRpc(parsed);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/friendbot") {
      const addr = url.searchParams.get("addr") || "";
      if (!addr) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing addr" }));
        return;
      }
      if (!state.classicAccounts.has(addr)) {
        state.classicAccounts.set(addr, {
          seqNum: 1000n,
          balance: 100_000_000_000n,
        });
      }
      state.sacBalances.set(`${NATIVE_XLM_SAC_TESTNET}:${addr}`, 100_000_000_000n);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ successful: true, account: addr }));
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/accounts/")) {
      const parts = url.pathname.split("/").filter(Boolean);
      const gAddr = parts[1];
      if (parts.length === 2) {
        const acct = state.horizonAccounts.get(gAddr);
        if (!acct) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: 404 }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(acct));
        return;
      }
      if (parts.length === 3 && parts[2] === "transactions") {
        const records = state.horizonTxs.get(gAddr) ?? [];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ _embedded: { records } }));
        return;
      }
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    rpcUrl: `${baseUrl}/rpc`,
    friendbotUrl: `${baseUrl}/friendbot`,
    exposedClassicG: EXPOSED_CLASSIC_G,
    corpIssuerG: CORP_ISSUER_G,
    resetLedgerForTesting: () => {
      state.classicAccounts.clear();
      state.uploadedWasms.clear();
      state.deployedContracts = new Set([NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET, corpSac]);
      state.factoryContractId = null;
      state.pulseContractId = null;
      state.smartAccounts.clear();
      state.sacBalances.clear();
      state.pulseBalances.clear();
      state.settledTxs.clear();
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
