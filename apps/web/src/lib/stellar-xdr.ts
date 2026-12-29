import {
  Account,
  Address,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  Contract,
  hash,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_TESTNET_RPC_URL,
  STELLAR_TESTNET_PASSPHRASE,
  isValidRecipientAddress,
} from "@/lib/stroops";

export interface PayloadToSign {
  index: number;
  payloadHex: string;
}

export interface SignedAuthPayload {
  index: number;
  signatureHex: string;
}

export interface TwoPassPreviewResult {
  recordingTxXdr: string;
  enforcingTxXdr: string;
  minResourceFeeStroops: string;
  latestLedger: number;
  expirationLedger: number;
  returnValue: unknown;
}

export interface ContractSpecFunction {
  name: string;
  doc: string;
  inputs: Array<{ name: string; type: string }>;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hexStr: string): Uint8Array {
  const clean = hexStr.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Expected even-length hexadecimal bytes");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function isRpcAllowHttp(rpcUrl: string): boolean {
  try {
    return new URL(rpcUrl).protocol === "http:";
  } catch {
    return false;
  }
}

export function createRpcServer(rpcUrl = DEFAULT_TESTNET_RPC_URL): rpc.Server {
  return new rpc.Server(rpcUrl, { allowHttp: isRpcAllowHttp(rpcUrl) });
}

export function getAddressCreds(
  credentials: xdr.SorobanCredentials,
): xdr.SorobanAddressCredentials | null {
  switch (credentials.type) {
    case "sorobanCredentialsAddress":
      return credentials.address;
    case "sorobanCredentialsAddressV2":
      return credentials.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return credentials.addressWithDelegates.addressCredentials;
    default:
      return null;
  }
}

export function deriveBootstrapFactoryId(
  relayerGAddress: string,
  networkPassphrase = STELLAR_TESTNET_PASSPHRASE,
): string {
  const networkId = Buffer.from(hash(Buffer.from(networkPassphrase, "utf8")));
  const salt = Buffer.from(hash(Buffer.from("turq:bootstrap:factory:v1", "utf8")));
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId,
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(relayerGAddress).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  const contractIdBytes = hash(Buffer.from(preimage.toXDR()));
  return StrKey.encodeContract(Buffer.from(contractIdBytes));
}

export function encodeTypedScVal(argType: string, rawValue: unknown): xdr.ScVal {
  const normalized = argType.trim();
  switch (normalized) {
    case "address": {
      const str = String(rawValue ?? "").trim();
      if (!isValidRecipientAddress(str)) {
        throw new Error(`Invalid Stellar G... or C... address: ${str || "(empty)"}`);
      }
      return Address.fromString(str).toScVal();
    }
    case "i128":
      return nativeToScVal(BigInt(String(rawValue ?? "0").trim()), { type: "i128" });
    case "u128":
      return nativeToScVal(BigInt(String(rawValue ?? "0").trim()), { type: "u128" });
    case "i64":
      return nativeToScVal(BigInt(String(rawValue ?? "0").trim()), { type: "i64" });
    case "u64":
      return nativeToScVal(BigInt(String(rawValue ?? "0").trim()), { type: "u64" });
    case "i32":
      return xdr.ScVal.scvI32(Number.parseInt(String(rawValue ?? "0").trim(), 10));
    case "u32":
      return xdr.ScVal.scvU32(Number.parseInt(String(rawValue ?? "0").trim(), 10));
    case "bool": {
      if (typeof rawValue === "boolean") {
        return xdr.ScVal.scvBool(rawValue);
      }
      const s = String(rawValue ?? "").trim().toLowerCase();
      if (s === "true" || s === "1") return xdr.ScVal.scvBool(true);
      if (s === "false" || s === "0") return xdr.ScVal.scvBool(false);
      throw new Error(`Invalid bool value: ${s}`);
    }
    case "symbol":
      return xdr.ScVal.scvSymbol(String(rawValue ?? "").trim());
    case "string":
      return xdr.ScVal.scvString(String(rawValue ?? ""));
    case "bytesN32":
    case "bytes_n_32": {
      const bytes = hexToBytes(String(rawValue ?? ""));
      if (bytes.length !== 32) {
        throw new Error(`bytesN32 requires 32 bytes (64 hex chars), got ${bytes.length}`);
      }
      return xdr.ScVal.scvBytes(Buffer.from(bytes));
    }
    case "bytes":
      return xdr.ScVal.scvBytes(Buffer.from(hexToBytes(String(rawValue ?? ""))));
    case "void":
      return xdr.ScVal.scvVoid();
    case "option_i128": {
      const str = String(rawValue ?? "").trim();
      if (!str || str.toLowerCase() === "none") {
        return xdr.ScVal.scvVoid();
      }
      return nativeToScVal(BigInt(str), { type: "i128" });
    }
    case "vec": {
      const parsed =
        typeof rawValue === "string"
          ? (JSON.parse(rawValue) as Array<{ type: string; value: unknown }>)
          : (rawValue as Array<{ type: string; value: unknown }>);
      if (!Array.isArray(parsed)) {
        throw new Error("vec argument requires a JSON array of { type, value } objects");
      }
      return xdr.ScVal.scvVec(parsed.map((item) => encodeTypedScVal(item.type, item.value)));
    }
    default:
      throw new Error(`Unsupported Soroban argument type "${normalized}"`);
  }
}

export function decodeScValReadable(input: xdr.ScVal | string | undefined | null): unknown {
  if (!input) return null;
  const val = typeof input === "string" ? xdr.ScVal.fromXDR(input, "base64") : input;
  if (val.type === "scvVoid") {
    return null;
  }
  const native = scValToNative(val);
  return normalizeReadableValue(native);
}

function normalizeReadableValue(val: unknown): unknown {
  if (typeof val === "bigint") {
    return val.toString();
  }
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return bytesToHex(val);
  }
  if (Array.isArray(val)) {
    return val.map(normalizeReadableValue);
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = normalizeReadableValue(v);
    }
    return out;
  }
  return val;
}

export function buildUnsignedInvokeXdr(params: {
  sourceGAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  networkPassphrase?: string;
}): string {
  const account = new Account(params.sourceGAddress, "0");
  const contract = new Contract(params.contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(0)
    .build();
  return tx.toXDR();
}

export function getCredentialAddressStr(entry: xdr.SorobanAuthorizationEntry): string | null {
  const creds = getAddressCreds(entry.credentials);
  if (!creds) return null;
  return Address.fromScAddress(creds.address).toString();
}

function getInvokeOp(env: xdr.TransactionEnvelope): xdr.InvokeHostFunctionOp {
  if (env.type !== "envelopeTypeTx") {
    throw new Error("Expected TransactionV1Envelope");
  }
  const ops = env.v1.tx.operations;
  if (ops.length !== 1 || ops[0].body.type !== "invokeHostFunction") {
    throw new Error("Expected single-operation InvokeHostFunction transaction");
  }
  return ops[0].body.invokeHostFunctionOp;
}

function withUpdatedAuths(
  env: xdr.TransactionEnvelope,
  auth: xdr.SorobanAuthorizationEntry[],
  options?: { ext?: xdr.TransactionExt; fee?: number },
): xdr.TransactionEnvelope {
  if (env.type !== "envelopeTypeTx") {
    throw new Error("Expected TransactionV1Envelope");
  }
  const v1 = env.v1;
  const invokeOp = getInvokeOp(env);
  const firstOp = v1.tx.operations[0];
  const newOp = new xdr.Operation({
    sourceAccount: firstOp.sourceAccount,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: invokeOp.hostFunction,
        auth,
      }),
    ),
  });
  const newTx = new xdr.Transaction({
    sourceAccount: v1.tx.sourceAccount,
    fee: options?.fee ?? v1.tx.fee,
    seqNum: v1.tx.seqNum,
    cond: v1.tx.cond,
    memo: v1.tx.memo,
    operations: [newOp],
    ext: options?.ext ?? v1.tx.ext,
  });
  return xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({
      tx: newTx,
      signatures: v1.signatures,
    }),
  );
}

function replaceCredentialsExpiry(
  creds: xdr.SorobanCredentials,
  expirationLedger: number,
  signature?: xdr.ScVal,
): xdr.SorobanCredentials {
  switch (creds.type) {
    case "sorobanCredentialsAddress":
      return xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: creds.address.address,
          nonce: creds.address.nonce,
          signatureExpirationLedger: expirationLedger,
          signature: signature ?? creds.address.signature,
        }),
      );
    case "sorobanCredentialsAddressV2":
      return xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: creds.addressV2.address,
          nonce: creds.addressV2.nonce,
          signatureExpirationLedger: expirationLedger,
          signature: signature ?? creds.addressV2.signature,
        }),
      );
    case "sorobanCredentialsAddressWithDelegates": {
      const inner = creds.addressWithDelegates.addressCredentials;
      return xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: new xdr.SorobanAddressCredentials({
            address: inner.address,
            nonce: inner.nonce,
            signatureExpirationLedger: expirationLedger,
            signature: signature ?? inner.signature,
          }),
          delegates: creds.addressWithDelegates.delegates,
        }),
      );
    }
    default:
      return creds;
  }
}

export function extractWalletAuthPayloads(
  txXdrB64: string,
  walletCAddress: string,
  networkPassphrase: string,
  expirationLedger: number,
): { updatedTxXdrB64: string; payloadsToSign: PayloadToSign[] } {
  const env = xdr.TransactionEnvelope.fromXDR(txXdrB64, "base64");
  const invokeOp = getInvokeOp(env);
  const payloadsToSign: PayloadToSign[] = [];
  const nextAuths: xdr.SorobanAuthorizationEntry[] = [];

  for (let i = 0; i < invokeOp.auth.length; i++) {
    const entry = invokeOp.auth[i];
    const addr = getCredentialAddressStr(entry);
    if (addr !== walletCAddress) {
      nextAuths.push(entry);
      continue;
    }
    const preimage = buildAuthorizationEntryPreimage(
      entry,
      expirationLedger,
      networkPassphrase,
    );
    const payload32 = hash(Buffer.from(preimage.toXDR()));
    nextAuths.push(
      new xdr.SorobanAuthorizationEntry({
        credentials: replaceCredentialsExpiry(entry.credentials, expirationLedger),
        rootInvocation: entry.rootInvocation,
      }),
    );
    payloadsToSign.push({
      index: i,
      payloadHex: bytesToHex(payload32),
    });
  }

  return {
    updatedTxXdrB64: withUpdatedAuths(env, nextAuths).toXDR("base64"),
    payloadsToSign,
  };
}

export function injectWalletAuthSignatures(
  txXdrB64: string,
  signedPayloads: SignedAuthPayload[],
): string {
  const env = xdr.TransactionEnvelope.fromXDR(txXdrB64, "base64");
  const invokeOp = getInvokeOp(env);
  const byIndex = new Map<number, SignedAuthPayload>(signedPayloads.map((p) => [p.index, p]));

  const nextAuths = invokeOp.auth.map((entry, idx) => {
    const item = byIndex.get(idx);
    if (!item) return entry;
    const sigBytes = Buffer.from(hexToBytes(item.signatureHex));
    if (sigBytes.length !== 3309) {
      throw new Error(`Expected 3,309-byte ML-DSA-65 signature, got ${sigBytes.length}`);
    }
    const creds = getAddressCreds(entry.credentials);
    if (!creds) {
      throw new Error(`Authorization entry at index ${idx} is not an address credential`);
    }
    return new xdr.SorobanAuthorizationEntry({
      credentials: replaceCredentialsExpiry(
        entry.credentials,
        creds.signatureExpirationLedger,
        xdr.ScVal.scvBytes(sigBytes),
      ),
      rootInvocation: entry.rootInvocation,
    });
  });

  for (const idx of byIndex.keys()) {
    if (idx < 0 || idx >= invokeOp.auth.length) {
      throw new Error(`Missing SorobanAuthorizationEntry at index ${idx}`);
    }
  }

  return withUpdatedAuths(env, nextAuths).toXDR("base64");
}

interface RawJsonRpcSimResponse {
  result?: {
    latestLedger: number;
    minResourceFee?: string;
    transactionData?: string;
    error?: string;
    results?: Array<{ xdr?: string; auth?: string[] }>;
  };
  error?: { code: number; message: string };
}

export async function simulateRawRpc(
  rpcUrl: string,
  txXdrB64: string,
  authMode?: "record" | "enforce",
): Promise<NonNullable<RawJsonRpcSimResponse["result"]>> {
  const params: Record<string, unknown> = { transaction: txXdrB64 };
  if (authMode) {
    params.authMode = authMode;
  }
  const resp = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params,
    }),
  });
  if (!resp.ok) {
    throw new Error(`Soroban RPC simulateTransaction failed (HTTP ${resp.status})`);
  }
  const decoded = (await resp.json()) as RawJsonRpcSimResponse;
  if (decoded.error) {
    throw new Error(`Soroban RPC error (${decoded.error.code}): ${decoded.error.message}`);
  }
  if (!decoded.result) {
    throw new Error("Soroban RPC simulateTransaction returned an empty result");
  }
  if (decoded.result.error) {
    throw new Error(`Soroban simulation failed: ${decoded.result.error}`);
  }
  return decoded.result;
}

export function applySimulationToEnvelope(
  txXdrB64: string,
  sim: NonNullable<RawJsonRpcSimResponse["result"]>,
  overwriteAuthEntries: boolean,
): string {
  const env = xdr.TransactionEnvelope.fromXDR(txXdrB64, "base64");
  if (env.type !== "envelopeTypeTx") {
    throw new Error("Expected TransactionV1Envelope");
  }
  const invokeOp = getInvokeOp(env);
  const nextAuths =
    overwriteAuthEntries && sim.results?.[0]?.auth
      ? sim.results[0].auth.map((b64) => xdr.SorobanAuthorizationEntry.fromXDR(b64, "base64"))
      : invokeOp.auth;

  const nextExt = sim.transactionData
    ? xdr.TransactionExt.sorobanData(xdr.SorobanTransactionData.fromXDR(sim.transactionData, "base64"))
    : env.v1.tx.ext;

  let nextFee = env.v1.tx.fee;
  if (sim.minResourceFee) {
    const feeTotal = BigInt(sim.minResourceFee) + 100n;
    nextFee = feeTotal > 0xffffffffn ? 0xffffffff : Number(feeTotal);
  }

  return withUpdatedAuths(env, nextAuths, { ext: nextExt, fee: nextFee }).toXDR("base64");
}

export async function runRecordingSimulation(params: {
  rpcUrl: string;
  sourceGAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  networkPassphrase: string;
}): Promise<{
  assembledXdrB64: string;
  latestLedger: number;
  expirationLedger: number;
  minResourceFeeStroops: string;
  returnValue: unknown;
}> {
  const baseXdr = buildUnsignedInvokeXdr({
    sourceGAddress: params.sourceGAddress,
    contractId: params.contractId,
    method: params.method,
    args: params.args,
    networkPassphrase: params.networkPassphrase,
  });
  const sim = await simulateRawRpc(params.rpcUrl, baseXdr, "record");
  const assembledXdrB64 = applySimulationToEnvelope(baseXdr, sim, true);
  return {
    assembledXdrB64,
    latestLedger: sim.latestLedger,
    expirationLedger: sim.latestLedger + 60,
    minResourceFeeStroops: sim.minResourceFee ?? "0",
    returnValue: decodeScValReadable(sim.results?.[0]?.xdr),
  };
}

export async function signAndEnforceEnvelope(params: {
  rpcUrl: string;
  assembledXdrB64: string;
  walletCAddress: string;
  networkPassphrase: string;
  expirationLedger: number;
  signPayloadHex: (payloadHex: string) => Promise<string>;
}): Promise<TwoPassPreviewResult> {
  const preEnv = xdr.TransactionEnvelope.fromXDR(params.assembledXdrB64, "base64");
  const invokeOp = getInvokeOp(preEnv);

  const signedAuths: xdr.SorobanAuthorizationEntry[] = [];
  for (const entry of invokeOp.auth) {
    const addr = getCredentialAddressStr(entry);
    if (addr !== params.walletCAddress) {
      signedAuths.push(entry);
      continue;
    }
    const authorized = await authorizeEntry(
      entry,
      async (_preimage, payload) => {
        const sigHex = await params.signPayloadHex(bytesToHex(payload));
        const sigBytes = Buffer.from(hexToBytes(sigHex));
        return { signatureScVal: xdr.ScVal.scvBytes(sigBytes) };
      },
      params.expirationLedger,
      params.networkPassphrase,
    );
    signedAuths.push(authorized);
  }
  const clientSignedXdr = withUpdatedAuths(preEnv, signedAuths).toXDR("base64");

  const simEnforce = await simulateRawRpc(params.rpcUrl, clientSignedXdr, "enforce");
  const enforcingTxXdr = applySimulationToEnvelope(clientSignedXdr, simEnforce, false);

  return {
    recordingTxXdr: params.assembledXdrB64,
    enforcingTxXdr,
    minResourceFeeStroops: simEnforce.minResourceFee ?? "0",
    latestLedger: simEnforce.latestLedger,
    expirationLedger: params.expirationLedger,
    returnValue: decodeScValReadable(simEnforce.results?.[0]?.xdr),
  };
}

export async function readSorobanView(params: {
  rpcUrl: string;
  sourceGAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  networkPassphrase: string;
}): Promise<unknown> {
  const baseXdr = buildUnsignedInvokeXdr({
    sourceGAddress: params.sourceGAddress,
    contractId: params.contractId,
    method: params.method,
    args: params.args,
    networkPassphrase: params.networkPassphrase,
  });
  const sim = await simulateRawRpc(params.rpcUrl, baseXdr, "record");
  return decodeScValReadable(sim.results?.[0]?.xdr);
}

export async function inspectContractFunctions(
  rpcUrl: string,
  contractId: string,
): Promise<ContractSpecFunction[]> {
  try {
    const server = createRpcServer(rpcUrl);
    const contract = new Contract(contractId);
    const res = await server.getLedgerEntries(contract.getFootprint());
    const instanceEntry = res.entries?.[0]?.val;
    if (!instanceEntry || instanceEntry.type !== "contractData") {
      return [];
    }
    const cdVal = instanceEntry.contractData.val;
    if (cdVal.type !== "scvContractInstance") {
      return [];
    }
    const exec = cdVal.instance.executable;
    if (exec.type !== "contractExecutableWasm") {
      return [];
    }
    const codeKey = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: exec.wasmHash }),
    );
    const codeRes = await server.getLedgerEntries(codeKey);
    const codeEntry = codeRes.entries?.[0]?.val;
    if (!codeEntry || codeEntry.type !== "contractCode") {
      return [];
    }
    const wasmBytes = codeEntry.contractCode.code;
    const mod = await WebAssembly.compile(new Uint8Array(wasmBytes));
    const sections = WebAssembly.Module.customSections(mod, "contractspecv0");
    const out: ContractSpecFunction[] = [];
    for (const sec of sections) {
      let offset = 0;
      const buf = Buffer.from(sec);
      while (offset < buf.length) {
        try {
          const slice = buf.subarray(offset);
          const spec = xdr.ScSpecEntry.fromXDR(slice);
          const byteLen = spec.toXDR().length;
          offset += byteLen;
          if (spec.type === "scSpecEntryFunctionV0") {
            const fn = spec.functionV0;
            const fnName = fn.name.toString();
            if (fnName.startsWith("__")) continue;
            const inputs = fn.inputs.map((inp) => ({
              name: inp.name.toString(),
              type: specTypeToSimpleName(inp.type),
            }));
            out.push({
              name: fnName,
              doc: fn.doc.toString(),
              inputs,
            });
          }
        } catch {
          break;
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

function specTypeToSimpleName(t: xdr.ScSpecTypeDef): string {
  switch (t.type) {
    case "scSpecTypeAddress":
      return "address";
    case "scSpecTypeI128":
      return "i128";
    case "scSpecTypeU128":
      return "u128";
    case "scSpecTypeI64":
      return "i64";
    case "scSpecTypeU64":
      return "u64";
    case "scSpecTypeI32":
      return "i32";
    case "scSpecTypeU32":
      return "u32";
    case "scSpecTypeBool":
      return "bool";
    case "scSpecTypeSymbol":
      return "symbol";
    case "scSpecTypeString":
      return "string";
    case "scSpecTypeBytesN":
      return t.bytesN.n === 32 ? "bytesN32" : "bytes";
    case "scSpecTypeBytes":
      return "bytes";
    case "scSpecTypeVoid":
      return "void";
    case "scSpecTypeOption":
      return `option_${specTypeToSimpleName(t.option.valueType)}`;
    default:
      return "string";
  }
}

export function buildClassicMigrationXdrAndCli(params: {
  fromGAddress: string;
  toCAddress: string;
  sacAddress: string;
  amountStroops: bigint;
  sequence?: string;
  networkPassphrase?: string;
}): { unsignedXdrB64: string; cliCommand: string } {
  const passphrase = params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE;
  const acct = new Account(params.fromGAddress, params.sequence ?? "0");
  const contract = new Contract(params.sacAddress);
  const tx = new TransactionBuilder(acct, {
    fee: "100",
    networkPassphrase: passphrase,
  })
    .addOperation(
      contract.call(
        "transfer",
        encodeTypedScVal("address", params.fromGAddress),
        encodeTypedScVal("address", params.toCAddress),
        encodeTypedScVal("i128", params.amountStroops.toString()),
      ),
    )
    .setTimeout(180)
    .build();

  const cliCommand = [
    "stellar contract invoke",
    `--id ${params.sacAddress}`,
    "--network testnet",
    "--",
    "transfer",
    `--from ${params.fromGAddress}`,
    `--to ${params.toCAddress}`,
    `--amount ${params.amountStroops.toString()}`,
  ].join(" ");

  return {
    unsignedXdrB64: tx.toXDR(),
    cliCommand,
  };
}

/** Returns latest ledger + 60 as the auth signature expiration, falling back to 60,000 if RPC lookup fails. */
export async function resolveExpirationLedger(rpcUrl: string): Promise<number> {
  try {
    const latest = await createRpcServer(rpcUrl).getLatestLedger();
    return latest.sequence + 60;
  } catch {
    return 60_000;
  }
}

export interface InspectedSorobanTx {
  contractId: string | null;
  method: string | null;
  argCount: number;
  operationType: string | null;
}

/** Extracts target contract ID, method name, and argument count from a base64 Soroban TransactionEnvelope. */
export function inspectSorobanTransactionXdr(
  unsignedXdrB64: string,
): InspectedSorobanTx {
  try {
    const env = xdr.TransactionEnvelope.fromXDR(unsignedXdrB64, "base64");
    if (env.type !== "envelopeTypeTx") {
      return { contractId: null, method: null, argCount: 0, operationType: env.type };
    }
    const op = env.v1.tx.operations[0];
    if (!op) {
      return { contractId: null, method: null, argCount: 0, operationType: null };
    }
    if (op.body.type !== "invokeHostFunction") {
      return { contractId: null, method: null, argCount: 0, operationType: op.body.type };
    }
    const hostFn = op.body.invokeHostFunctionOp.hostFunction;
    if (hostFn.type !== "hostFunctionTypeInvokeContract") {
      return {
        contractId: null,
        method: hostFn.type,
        argCount: 0,
        operationType: op.body.type,
      };
    }
    const invoke = hostFn.invokeContract;
    const contractId = Address.fromScAddress(invoke.contractAddress).toString();
    const method = invoke.functionName.toString();
    const argCount = invoke.args.length;
    return { contractId, method, argCount, operationType: op.body.type };
  } catch {
    return { contractId: null, method: null, argCount: 0, operationType: null };
  }
}

export const HIGH_RISK_SELF_CALL_METHODS = [
  "rotate_signer",
  "upgrade",
  "set_frozen",
  "set_max_per_tx",
] as const;

export type HighRiskSelfCallMethod = (typeof HIGH_RISK_SELF_CALL_METHODS)[number];

export interface DecodedCreateContractDetails {
  executableType: string;
  wasmHashHex?: string;
  preimageType: string;
  deployerAddress?: string;
}

export interface DecodedSorobanInvocation {
  kind: "contract_fn" | "create_contract" | "create_contract_v2";
  contractId: string | null;
  functionName: string;
  args: string[];
  argsTruncated: boolean;
  createContractDetails?: DecodedCreateContractDetails;
  subInvocations: DecodedSorobanInvocation[];
  subInvocationsTruncated: boolean;
}

export interface SorobanAuthRiskWarning {
  code:
    | "SELF_CALL_ROTATE_SIGNER"
    | "SELF_CALL_UPGRADE"
    | "SELF_CALL_SET_FROZEN"
    | "SELF_CALL_SET_MAX_PER_TX"
    | "SELF_CALL_OTHER"
    | "NETWORK_MISMATCH"
    | "UNKNOWN_NETWORK"
    | "AUTHORIZING_ADDRESS_MISMATCH";
  severity: "danger" | "warning";
  title: string;
  description: string;
}

export interface SorobanAuthRiskAssessment {
  isHighRisk: boolean;
  hasSelfCallDanger: boolean;
  hasNetworkWarning: boolean;
  warnings: SorobanAuthRiskWarning[];
}

export interface InspectedSorobanAuthPreimage {
  preimageType:
    | "envelopeTypeSorobanAuthorization"
    | "envelopeTypeSorobanAuthorizationWithAddress";
  payloadHex: string;
  networkIdHex: string;
  networkName: string;
  expectedNetworkName: string;
  networkMatchesExpected: boolean;
  nonce: string;
  signatureExpirationLedger: number;
  authorizingAddress: string | null;
  rootInvocation: DecodedSorobanInvocation;
  totalInvocationCount: number;
  hasTruncatedValues: boolean;
  risks: SorobanAuthRiskAssessment;
}

export type InspectSorobanAuthPreimageResult =
  | { ok: true; data: InspectedSorobanAuthPreimage }
  | { ok: false; error: string };

const preimageTextEncoder = new TextEncoder();
const MAX_SCVAL_DEPTH = 6;
const MAX_COLLECTION_ITEMS = 32;
const MAX_INVOCATION_DEPTH = 8;
const MAX_DISPLAY_LENGTH = 160;
const MAX_BYTES_PREVIEW = 64;
const MAX_RISK_SCAN_NODES = 256;

const KNOWN_NETWORKS: ReadonlyArray<{ passphrase: string; name: string }> = [
  { passphrase: STELLAR_TESTNET_PASSPHRASE, name: "Stellar Testnet" },
  { passphrase: Networks.PUBLIC, name: "Stellar Mainnet (Public)" },
  { passphrase: Networks.FUTURENET, name: "Stellar Futurenet" },
  { passphrase: Networks.STANDALONE, name: "Stellar Standalone" },
  { passphrase: Networks.SANDBOX, name: "Stellar Sandbox" },
];

function computeNetworkIdHex(passphrase: string): string {
  return bytesToHex(hash(preimageTextEncoder.encode(passphrase)));
}

function resolveNetworkName(networkIdHex: string): string {
  const lower = networkIdHex.toLowerCase();
  for (const net of KNOWN_NETWORKS) {
    if (computeNetworkIdHex(net.passphrase) === lower) {
      return net.name;
    }
  }
  return "Unknown network";
}

function decodeStrictBase64(input: string): Uint8Array {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Missing preimageXdr in authorization request.");
  }
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new Error("Malformed base64 encoding in preimageXdr.");
  }
  let binary: string;
  try {
    binary = atob(trimmed);
  } catch {
    throw new Error("Malformed base64 encoding in preimageXdr.");
  }
  if (binary.length === 0) {
    throw new Error("Empty preimageXdr payload.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function truncateText(text: string, state: { truncated: boolean }): string {
  if (text.length <= MAX_DISPLAY_LENGTH) {
    return text;
  }
  state.truncated = true;
  return `${text.slice(0, MAX_DISPLAY_LENGTH)}… (${text.length} chars)`;
}

function formatScValBounded(
  val: xdr.ScVal,
  depth: number,
  state: { truncated: boolean },
): string {
  if (depth > MAX_SCVAL_DEPTH) {
    state.truncated = true;
    return `<${val.type}: max depth reached>`;
  }

  switch (val.type) {
    case "scvVoid":
      return "void";
    case "scvBool":
      return val.b ? "true" : "false";
    case "scvU32":
      return String(val.u32);
    case "scvI32":
      return String(val.i32);
    case "scvU64":
    case "scvI64":
    case "scvTimepoint":
    case "scvDuration":
    case "scvU128":
    case "scvI128":
    case "scvU256":
    case "scvI256":
      try {
        return String(scValToNative(val));
      } catch {
        return `<${val.type}>`;
      }
    case "scvString":
      return JSON.stringify(truncateText(val.str.toString(), state));
    case "scvSymbol":
      return truncateText(val.sym.toString(), state);
    case "scvBytes": {
      const raw = new Uint8Array(val.bytes.value);
      if (raw.length > MAX_BYTES_PREVIEW) {
        state.truncated = true;
        return `0x${bytesToHex(raw.subarray(0, MAX_BYTES_PREVIEW))}… (${raw.length} bytes)`;
      }
      return `0x${bytesToHex(raw)}`;
    }
    case "scvAddress":
      try {
        return Address.fromScAddress(val.address).toString();
      } catch {
        return "<invalid address>";
      }
    case "scvVec": {
      const items = val.vec ?? [];
      if (items.length === 0) return "[]";
      const slice = items.slice(0, MAX_COLLECTION_ITEMS);
      const rendered = slice.map((item) => formatScValBounded(item, depth + 1, state));
      if (items.length > MAX_COLLECTION_ITEMS) {
        state.truncated = true;
        rendered.push(`… (+${items.length - MAX_COLLECTION_ITEMS} more)`);
      }
      return `[${rendered.join(", ")}]`;
    }
    case "scvMap": {
      const entries = val.map ?? [];
      if (entries.length === 0) return "{}";
      const slice = entries.slice(0, MAX_COLLECTION_ITEMS);
      const rendered = slice.map(
        (entry) =>
          `${formatScValBounded(entry.key, depth + 1, state)}: ${formatScValBounded(entry.val, depth + 1, state)}`,
      );
      if (entries.length > MAX_COLLECTION_ITEMS) {
        state.truncated = true;
        rendered.push(`… (+${entries.length - MAX_COLLECTION_ITEMS} more)`);
      }
      return `{${rendered.join(", ")}}`;
    }
    default:
      state.truncated = true;
      return `<${val.type}>`;
  }
}

function decodeCreateContractDetails(
  contractIdPreimage: xdr.ContractIdPreimage,
  executable: xdr.ContractExecutable,
): DecodedCreateContractDetails {
  let deployerAddress: string | undefined;
  if (contractIdPreimage.type === "contractIdPreimageFromAddress") {
    try {
      deployerAddress = Address.fromScAddress(
        contractIdPreimage.fromAddress.address,
      ).toString();
    } catch {
      deployerAddress = undefined;
    }
  }
  let wasmHashHex: string | undefined;
  if (executable.type === "contractExecutableWasm") {
    wasmHashHex = bytesToHex(new Uint8Array(executable.wasmHash.value));
  }
  return {
    executableType: executable.type,
    wasmHashHex,
    preimageType: contractIdPreimage.type,
    deployerAddress,
  };
}

function decodeInvocationTree(
  inv: xdr.SorobanAuthorizedInvocation,
  depth: number,
  state: { truncated: boolean; count: number },
): DecodedSorobanInvocation {
  state.count += 1;
  const fn = inv.function;
  let kind: DecodedSorobanInvocation["kind"] = "contract_fn";
  let contractId: string | null = null;
  let functionName = "";
  let rawArgs: xdr.ScVal[] = [];
  let createContractDetails: DecodedCreateContractDetails | undefined;

  switch (fn.type) {
    case "sorobanAuthorizedFunctionTypeContractFn": {
      kind = "contract_fn";
      contractId = Address.fromScAddress(fn.contractFn.contractAddress).toString();
      functionName = fn.contractFn.functionName.toString();
      rawArgs = fn.contractFn.args;
      break;
    }
    case "sorobanAuthorizedFunctionTypeCreateContractHostFn": {
      kind = "create_contract";
      functionName = "create_contract";
      createContractDetails = decodeCreateContractDetails(
        fn.createContractHostFn.contractIdPreimage,
        fn.createContractHostFn.executable,
      );
      break;
    }
    case "sorobanAuthorizedFunctionTypeCreateContractV2HostFn": {
      kind = "create_contract_v2";
      functionName = "create_contract_v2";
      createContractDetails = decodeCreateContractDetails(
        fn.createContractV2HostFn.contractIdPreimage,
        fn.createContractV2HostFn.executable,
      );
      rawArgs = fn.createContractV2HostFn.constructorArgs;
      break;
    }
  }

  let argsTruncated = false;
  const argSlice = rawArgs.slice(0, MAX_COLLECTION_ITEMS);
  if (rawArgs.length > MAX_COLLECTION_ITEMS) {
    argsTruncated = true;
    state.truncated = true;
  }
  const argState = { truncated: false };
  const args = argSlice.map((a) => formatScValBounded(a, 0, argState));
  if (argState.truncated) {
    argsTruncated = true;
    state.truncated = true;
  }

  let subInvocations: DecodedSorobanInvocation[] = [];
  let subInvocationsTruncated = false;
  if (inv.subInvocations.length > 0) {
    if (depth >= MAX_INVOCATION_DEPTH) {
      subInvocationsTruncated = true;
      state.truncated = true;
    } else {
      const subSlice = inv.subInvocations.slice(0, MAX_COLLECTION_ITEMS);
      if (inv.subInvocations.length > MAX_COLLECTION_ITEMS) {
        subInvocationsTruncated = true;
        state.truncated = true;
      }
      subInvocations = subSlice.map((sub) => decodeInvocationTree(sub, depth + 1, state));
    }
  }

  return {
    kind,
    contractId,
    functionName,
    args,
    argsTruncated,
    createContractDetails,
    subInvocations,
    subInvocationsTruncated,
  };
}

function collectRawContractCalls(
  root: xdr.SorobanAuthorizedInvocation,
): Array<{ contractId: string; functionName: string; isNested: boolean }> {
  const out: Array<{ contractId: string; functionName: string; isNested: boolean }> = [];
  const queue: Array<{ inv: xdr.SorobanAuthorizedInvocation; isNested: boolean }> = [
    { inv: root, isNested: false },
  ];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_RISK_SCAN_NODES) {
    const next = queue.shift()!;
    visited += 1;
    if (next.inv.function.type === "sorobanAuthorizedFunctionTypeContractFn") {
      try {
        const contractId = Address.fromScAddress(
          next.inv.function.contractFn.contractAddress,
        ).toString();
        const functionName = next.inv.function.contractFn.functionName.toString();
        out.push({ contractId, functionName, isNested: next.isNested });
      } catch {
        // Ignore unparseable address during risk scan
      }
    }
    for (const sub of next.inv.subInvocations) {
      queue.push({ inv: sub, isNested: true });
    }
  }
  return out;
}

export function evaluateSorobanAuthRisks(params: {
  networkIdHex: string;
  networkName: string;
  expectedNetworkName: string;
  networkMatchesExpected: boolean;
  authorizingAddress: string | null;
  calls: Array<{ contractId: string; functionName: string; isNested: boolean }>;
  walletCAddress?: string | null;
}): SorobanAuthRiskAssessment {
  const warnings: SorobanAuthRiskWarning[] = [];
  const seenCodes = new Set<string>();
  let hasSelfCallDanger = false;
  let hasNetworkWarning = false;

  const pushWarning = (w: SorobanAuthRiskWarning) => {
    const key = `${w.code}:${w.title}`;
    if (seenCodes.has(key)) return;
    seenCodes.add(key);
    warnings.push(w);
  };

  if (!params.networkMatchesExpected) {
    hasNetworkWarning = true;
    if (params.networkName === "Unknown network") {
      pushWarning({
        code: "UNKNOWN_NETWORK",
        severity: "danger",
        title: "Unknown Stellar network ID",
        description: `This authorization targets an unrecognized network (${params.networkIdHex.slice(0, 12)}…) instead of ${params.expectedNetworkName}. Do not sign unless you explicitly trust this network.`,
      });
    } else {
      pushWarning({
        code: "NETWORK_MISMATCH",
        severity: "danger",
        title: `Network mismatch: ${params.networkName}`,
        description: `Your wallet is set to ${params.expectedNetworkName}, but this authorization is bound to ${params.networkName}.`,
      });
    }
  }

  const normalizedWallet = params.walletCAddress?.trim() || null;
  if (normalizedWallet && params.authorizingAddress && params.authorizingAddress !== normalizedWallet) {
    pushWarning({
      code: "AUTHORIZING_ADDRESS_MISMATCH",
      severity: "warning",
      title: "Authorizing address differs from your wallet",
      description: `This preimage specifies ${params.authorizingAddress}, which does not match your active Smart Account.`,
    });
  }

  if (normalizedWallet) {
    for (const call of params.calls) {
      if (call.contractId !== normalizedWallet) continue;
      const scopeNote = call.isNested ? " (in a nested sub-invocation)" : "";
      switch (call.functionName) {
        case "rotate_signer":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_ROTATE_SIGNER",
            severity: "danger",
            title: "Critical risk: Account signer rotation (rotate_signer)",
            description: `This request invokes rotate_signer on your own Smart Account${scopeNote}. Approving it replaces your ML-DSA-65 owner key and can permanently hand over control of your wallet.`,
          });
          break;
        case "upgrade":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_UPGRADE",
            severity: "danger",
            title: "Critical risk: Smart Account contract upgrade (upgrade)",
            description: `This request invokes upgrade on your own Smart Account${scopeNote}. Approving it replaces your wallet contract code and can result in full account takeover.`,
          });
          break;
        case "set_frozen":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_SET_FROZEN",
            severity: "danger",
            title: "High risk: Smart Account freeze change (set_frozen)",
            description: `This request invokes set_frozen on your own Smart Account${scopeNote}, which changes your wallet's emergency pause state.`,
          });
          break;
        case "set_max_per_tx":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_SET_MAX_PER_TX",
            severity: "danger",
            title: "High risk: Spending limit change (set_max_per_tx)",
            description: `This request invokes set_max_per_tx on your own Smart Account${scopeNote}, which alters or removes your on-chain per-transaction spending cap.`,
          });
          break;
        default:
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_OTHER",
            severity: "danger",
            title: `High risk: Direct call to your Smart Account (${call.functionName})`,
            description: `This request invokes ${call.functionName} directly on your own Smart Account${scopeNote}. Verify this action carefully before signing.`,
          });
          break;
      }
    }
  }

  return {
    isHighRisk: hasSelfCallDanger || hasNetworkWarning || warnings.some((w) => w.severity === "danger"),
    hasSelfCallDanger,
    hasNetworkWarning,
    warnings,
  };
}

/**
 * Strictly decodes and validates a base64-encoded HashIdPreimage::SorobanAuthorization
 * (or CAP-71 HashIdPreimage::SorobanAuthorizationWithAddress) XDR payload.
 * Rejects malformed base64, trailing bytes, and non-SorobanAuthorization preimage variants.
 */
export function inspectSorobanAuthPreimageXdr(
  preimageB64: string,
  options?: {
    walletCAddress?: string | null;
    expectedNetworkPassphrase?: string;
  },
): InspectSorobanAuthPreimageResult {
  try {
    const rawBytes = decodeStrictBase64(preimageB64);
    const trimmed = preimageB64.trim();
    const preimage = xdr.HashIdPreimage.fromXDR(trimmed, "base64");

    // Belt-and-suspenders check against trailing bytes beyond the decoded XDR structure.
    const reencoded = preimage.toXDR();
    if (reencoded.length !== rawBytes.length) {
      return {
        ok: false,
        error: "Invalid preimageXdr: unexpected trailing bytes after XDR payload.",
      };
    }

    let networkIdBytes: Uint8Array;
    let nonce: bigint | number | string;
    let signatureExpirationLedger: number;
    let invocation: xdr.SorobanAuthorizedInvocation;
    let authorizingAddress: string | null = null;
    let preimageType: InspectedSorobanAuthPreimage["preimageType"];

    if (preimage.type === "envelopeTypeSorobanAuthorization") {
      preimageType = "envelopeTypeSorobanAuthorization";
      const auth = preimage.sorobanAuthorization;
      networkIdBytes = new Uint8Array(auth.networkId.value);
      nonce = auth.nonce;
      signatureExpirationLedger = auth.signatureExpirationLedger;
      invocation = auth.invocation;
    } else if (preimage.type === "envelopeTypeSorobanAuthorizationWithAddress") {
      preimageType = "envelopeTypeSorobanAuthorizationWithAddress";
      const auth = preimage.sorobanAuthorizationWithAddress;
      networkIdBytes = new Uint8Array(auth.networkId.value);
      nonce = auth.nonce;
      signatureExpirationLedger = auth.signatureExpirationLedger;
      authorizingAddress = Address.fromScAddress(auth.address).toString();
      invocation = auth.invocation;
    } else {
      return {
        ok: false,
        error: `Unsupported HashIdPreimage variant "${preimage.type}". Only SorobanAuthorization preimages can be signed.`,
      };
    }

    const expectedPassphrase =
      options?.expectedNetworkPassphrase ?? STELLAR_TESTNET_PASSPHRASE;
    const expectedNetworkIdHex = computeNetworkIdHex(expectedPassphrase);
    const expectedNetworkName = resolveNetworkName(expectedNetworkIdHex);
    const networkIdHex = bytesToHex(networkIdBytes);
    const networkName = resolveNetworkName(networkIdHex);
    const networkMatchesExpected = networkIdHex.toLowerCase() === expectedNetworkIdHex.toLowerCase();

    const treeState = { truncated: false, count: 0 };
    const rootInvocation = decodeInvocationTree(invocation, 0, treeState);
    const rawCalls = collectRawContractCalls(invocation);
    const risks = evaluateSorobanAuthRisks({
      networkIdHex,
      networkName,
      expectedNetworkName,
      networkMatchesExpected,
      authorizingAddress,
      calls: rawCalls,
      walletCAddress: options?.walletCAddress,
    });

    const payloadHex = bytesToHex(hash(rawBytes));

    return {
      ok: true,
      data: {
        preimageType,
        payloadHex,
        networkIdHex,
        networkName,
        expectedNetworkName,
        networkMatchesExpected,
        nonce: nonce.toString(),
        signatureExpirationLedger,
        authorizingAddress,
        rootInvocation,
        totalInvocationCount: treeState.count,
        hasTruncatedValues: treeState.truncated,
        risks,
      },
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Invalid Soroban authorization preimage XDR: ${detail}`,
    };
  }
}
