import {
  Account,
  Address,
  authorizeEntry,
  Contract,
  hash,
  nativeToScVal,
  Networks,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { WalletClientError } from "./error-catalog";
import { RPC_SIMULATION_TIMEOUT_MS, fetchWithTimeout } from "./fetch-with-timeout";
import { STELLAR_TESTNET_PASSPHRASE, isValidRecipientAddress } from "./stroops-format";

export interface TwoPassPreviewResult {
  recordingTxXdr: string;
  enforcingTxXdr: string;
  minResourceFeeStroops: string;
  latestLedger: number;
  expirationLedger: number;
  returnValue: unknown;
}

const textEncoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hexStr: string): Uint8Array {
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
  const networkId = hash(textEncoder.encode(networkPassphrase));
  const salt = hash(textEncoder.encode("turq:bootstrap:factory:v1"));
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
  const contractIdBytes = hash(preimage.toXDR());
  return StrKey.encodeContract(contractIdBytes);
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
      const s = String(rawValue ?? "")
        .trim()
        .toLowerCase();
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
      return xdr.ScVal.scvBytes(bytes);
    }
    case "bytes":
      return xdr.ScVal.scvBytes(hexToBytes(String(rawValue ?? "")));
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
  if (val instanceof Uint8Array) {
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
  timeoutSeconds?: number;
}): string {
  const account = new Account(params.sourceGAddress, "0");
  const contract = new Contract(params.contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(params.timeoutSeconds ?? 0)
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
  const firstOp = ops[0];
  if (ops.length !== 1 || !firstOp || firstOp.body.type !== "invokeHostFunction") {
    throw new Error("Expected single-operation InvokeHostFunction transaction");
  }
  return firstOp.body.invokeHostFunctionOp;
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
  if (!firstOp) {
    throw new Error("Expected single-operation InvokeHostFunction transaction");
  }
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
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<NonNullable<RawJsonRpcSimResponse["result"]>> {
  const params: Record<string, unknown> = { transaction: txXdrB64 };
  if (authMode) {
    params.authMode = authMode;
  }
  const resp = await fetchWithTimeout(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params,
    }),
    timeoutMs: options?.timeoutMs ?? RPC_SIMULATION_TIMEOUT_MS,
    signal: options?.signal,
  });
  if (!resp.ok) {
    throw new WalletClientError(
      "RPC_UNAVAILABLE",
      undefined,
      `Soroban RPC simulateTransaction failed (HTTP ${resp.status})`,
    );
  }
  const decoded = (await resp.json()) as RawJsonRpcSimResponse;
  if (decoded.error) {
    throw new WalletClientError(
      "RPC_UNAVAILABLE",
      undefined,
      `Soroban RPC error (${decoded.error.code}): ${decoded.error.message}`,
    );
  }
  if (!decoded.result) {
    throw new WalletClientError(
      "RPC_UNAVAILABLE",
      undefined,
      "Soroban RPC simulateTransaction returned an empty result",
    );
  }
  if (decoded.result.error) {
    throw new WalletClientError(
      "RPC_SIMULATION_FAILED",
      undefined,
      `Soroban simulation failed: ${decoded.result.error}`,
    );
  }
  return decoded.result;
}

export async function simulateContractRead(params: {
  rpcUrl: string;
  sourceGAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  networkPassphrase?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<unknown> {
  const txXdr = buildUnsignedInvokeXdr({
    sourceGAddress: params.sourceGAddress,
    contractId: params.contractId,
    method: params.method,
    args: params.args,
    networkPassphrase: params.networkPassphrase,
  });
  const sim = await simulateRawRpc(params.rpcUrl, txXdr, undefined, {
    timeoutMs: params.timeoutMs,
    signal: params.signal,
  });
  const retvalXdr = sim.results?.[0]?.xdr;
  if (!retvalXdr) {
    return null;
  }
  const val = xdr.ScVal.fromXDR(retvalXdr, "base64");
  if (val.type === "scvVoid") {
    return null;
  }
  return scValToNative(val);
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
    ? xdr.TransactionExt.sorobanData(
        xdr.SorobanTransactionData.fromXDR(sim.transactionData, "base64"),
      )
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
  timeoutSeconds?: number;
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
    timeoutSeconds: params.timeoutSeconds,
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

  const riskScanState = { visited: 0 };
  for (const entry of invokeOp.auth) {
    const addr = getCredentialAddressStr(entry);
    if (addr !== params.walletCAddress) {
      continue;
    }
    const { truncated } = collectRawContractCalls(entry.rootInvocation, {
      scanState: riskScanState,
      treatRootAsNested: true,
    });
    if (truncated) {
      throw new Error(
        `Refusing to sign transaction: authorization risk scan exceeded the ${MAX_RISK_SCAN_NODES}-node safety limit or encountered an unparseable contract address.`,
      );
    }
  }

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
        const sigBytes = hexToBytes(sigHex);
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

interface RawJsonRpcLatestLedgerResponse {
  result?: {
    sequence?: number;
  };
  error?: { code: number; message: string };
}

export async function resolveExpirationLedger(
  rpcUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<number> {
  try {
    const resp = await fetchWithTimeout(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestLedger",
      }),
      timeoutMs: options?.timeoutMs ?? RPC_SIMULATION_TIMEOUT_MS,
      signal: options?.signal,
    });
    if (!resp.ok) {
      throw new Error(`Soroban RPC getLatestLedger failed (HTTP ${resp.status})`);
    }
    const decoded = (await resp.json()) as RawJsonRpcLatestLedgerResponse;
    if (decoded.error) {
      throw new Error(`Soroban RPC error (${decoded.error.code}): ${decoded.error.message}`);
    }
    const sequence = decoded.result?.sequence;
    if (typeof sequence !== "number" || !Number.isFinite(sequence)) {
      throw new Error("Soroban RPC getLatestLedger returned an invalid sequence");
    }
    return sequence + 60;
  } catch (err) {
    if (options?.signal?.aborted) {
      throw err;
    }
    return 60_000;
  }
}

export interface DecodedCreateContractDetails {
  executableType: string;
  wasmHashHex?: string;
  preimageType: string;
  deployerAddress?: string;
}

export interface DecodedSorobanInvocation {
  kind: "contract_fn" | "create_contract" | "create_contract_v2" | "upload_contract_wasm";
  contractId: string | null;
  functionName: string;
  args: string[];
  argsTruncated: boolean;
  createContractDetails?: DecodedCreateContractDetails;
  subInvocations: DecodedSorobanInvocation[];
  subInvocationsTruncated: boolean;
}

export interface SorobanRiskWarningTechnicalDetails {
  contractMethod?: string;
  contractId?: string;
  isNested?: boolean;
  technicalDetail?: string;
  credentialType?: string;
  authorizingAddress?: string;
  walletAuthCount?: number;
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
    | "AUTHORIZING_ADDRESS_MISMATCH"
    | "NESTED_SUB_INVOCATIONS"
    | "MULTIPLE_WALLET_AUTHS"
    | "DELEGATED_CREDENTIALS"
    | "SOURCE_ACCOUNT_AUTH"
    | "NO_WALLET_AUTH";
  severity: "danger" | "warning";
  title: string;
  description: string;
  technicalDetails?: SorobanRiskWarningTechnicalDetails;
}

export interface SorobanAuthRiskAssessment {
  isHighRisk: boolean;
  hasSelfCallDanger: boolean;
  hasNetworkWarning: boolean;
  warnings: SorobanAuthRiskWarning[];
}

export interface DecodedSorobanAuthReviewEntry {
  index: number;
  credentialType:
    | "sorobanCredentialsSourceAccount"
    | "sorobanCredentialsAddress"
    | "sorobanCredentialsAddressV2"
    | "sorobanCredentialsAddressWithDelegates";
  authorizingAddress: string | null;
  matchesWallet: boolean;
  usesDelegates: boolean;
  nonce: string | null;
  signatureExpirationLedger: number | null;
  rootInvocation: DecodedSorobanInvocation;
  totalInvocationCount: number;
  hasSubInvocations: boolean;
  hasTruncatedValues: boolean;
  risks: SorobanAuthRiskAssessment;
}

export interface InspectedSorobanTxAuth {
  operationType: string;
  contractId: string | null;
  method: string | null;
  argCount: number;
  networkIdHex: string;
  networkName: string;
  expectedNetworkName: string;
  networkMatchesExpected: boolean;
  entries: DecodedSorobanAuthReviewEntry[];
  walletAuthCount: number;
  hasNestedSubInvocations: boolean;
  hasTruncatedValues: boolean;
  risks: SorobanAuthRiskAssessment;
}

export type InspectSorobanTxAuthResult =
  { ok: true; data: InspectedSorobanTxAuth } | { ok: false; error: string };

export interface InspectedSorobanAuthPreimage {
  preimageType: "envelopeTypeSorobanAuthorization" | "envelopeTypeSorobanAuthorizationWithAddress";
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
  { ok: true; data: InspectedSorobanAuthPreimage } | { ok: false; error: string };

export interface DecodedSorobanTxAuthEntry {
  credentialsType: string;
  credentialAddress: string | null;
  matchesWallet: boolean;
  nonce: string | null;
  signatureExpirationLedger: number | null;
  rootInvocation: DecodedSorobanInvocation;
}

export interface InspectedSorobanTransaction {
  networkPassphrase: string;
  networkIdHex: string;
  networkName: string;
  expectedNetworkName: string;
  networkMatchesExpected: boolean;
  outerInvocation: DecodedSorobanInvocation;
  authEntries: DecodedSorobanTxAuthEntry[];
  totalAuthEntryCount: number;
  matchingWalletAuthEntryCount: number;
  authEntriesTruncated: boolean;
  totalInvocationCount: number;
  hasTruncatedValues: boolean;
  risks: SorobanAuthRiskAssessment;
}

export type InspectSorobanTransactionResult =
  { ok: true; data: InspectedSorobanTransaction } | { ok: false; error: string };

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
  return bytesToHex(hash(textEncoder.encode(passphrase)));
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

function decodeStrictBase64(input: string, fieldName = "preimageXdr"): Uint8Array {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error(`Missing ${fieldName} in request.`);
  }
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new Error(`Malformed base64 encoding in ${fieldName}.`);
  }
  let binary: string;
  try {
    binary = atob(trimmed);
  } catch {
    throw new Error(`Malformed base64 encoding in ${fieldName}.`);
  }
  if (binary.length === 0) {
    throw new Error(`Empty ${fieldName} payload.`);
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

function formatScValBounded(val: xdr.ScVal, depth: number, state: { truncated: boolean }): string {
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
      deployerAddress = Address.fromScAddress(contractIdPreimage.fromAddress.address).toString();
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
  options?: {
    scanState?: { visited: number };
    treatRootAsNested?: boolean;
  },
): {
  calls: Array<{ contractId: string; functionName: string; isNested: boolean }>;
  truncated: boolean;
} {
  const calls: Array<{ contractId: string; functionName: string; isNested: boolean }> = [];
  const queue: Array<{ inv: xdr.SorobanAuthorizedInvocation; isNested: boolean }> = [
    { inv: root, isNested: Boolean(options?.treatRootAsNested) },
  ];
  const scanState = options?.scanState ?? { visited: 0 };
  let truncated = false;
  while (queue.length > 0 && scanState.visited < MAX_RISK_SCAN_NODES) {
    const next = queue.shift()!;
    scanState.visited += 1;
    if (next.inv.function.type === "sorobanAuthorizedFunctionTypeContractFn") {
      try {
        const contractId = Address.fromScAddress(
          next.inv.function.contractFn.contractAddress,
        ).toString();
        const functionName = next.inv.function.contractFn.functionName.toString();
        calls.push({ contractId, functionName, isNested: next.isNested });
      } catch {
        // Fail closed when any contract address cannot be parsed during risk scanning.
        truncated = true;
      }
    }
    for (const sub of next.inv.subInvocations) {
      queue.push({ inv: sub, isNested: true });
    }
  }
  if (queue.length > 0) {
    truncated = true;
  }
  return { calls, truncated };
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
  if (
    normalizedWallet &&
    params.authorizingAddress &&
    params.authorizingAddress !== normalizedWallet
  ) {
    pushWarning({
      code: "AUTHORIZING_ADDRESS_MISMATCH",
      severity: "warning",
      title: "Request targets a different wallet",
      description:
        "This approval request is addressed to a different wallet than the one you currently have unlocked.",
      technicalDetails: {
        authorizingAddress: params.authorizingAddress,
        technicalDetail: `This preimage specifies ${params.authorizingAddress}, which does not match your active Smart Account.`,
      },
    });
  }

  if (normalizedWallet) {
    for (const call of params.calls) {
      if (call.contractId !== normalizedWallet) continue;
      const scopeNote = call.isNested ? " through a nested action" : "";
      const technicalDetails: SorobanRiskWarningTechnicalDetails = {
        contractMethod: call.functionName,
        contractId: call.contractId,
        isNested: call.isNested,
      };
      switch (call.functionName) {
        case "rotate_signer":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_ROTATE_SIGNER",
            severity: "danger",
            title: "Critical risk: Replace wallet signing key",
            description: `This request changes the owner key on your wallet${scopeNote}. Approving it can permanently hand over control of your wallet.`,
            technicalDetails,
          });
          break;
        case "upgrade":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_UPGRADE",
            severity: "danger",
            title: "Critical risk: Replace wallet code",
            description: `This request replaces your wallet's on-chain code${scopeNote}. Approving it can result in full account takeover.`,
            technicalDetails,
          });
          break;
        case "set_frozen":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_SET_FROZEN",
            severity: "danger",
            title: "High risk: Change wallet pause status",
            description: `This request changes your wallet's emergency pause state${scopeNote}.`,
            technicalDetails,
          });
          break;
        case "set_max_per_tx":
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_SET_MAX_PER_TX",
            severity: "danger",
            title: "High risk: Change wallet spending limit",
            description: `This request changes or removes your per-transaction spending limit${scopeNote}.`,
            technicalDetails,
          });
          break;
        default:
          hasSelfCallDanger = true;
          pushWarning({
            code: "SELF_CALL_OTHER",
            severity: "danger",
            title: "High risk: Direct wallet settings change",
            description: `This request runs a direct action on your wallet${scopeNote}. Verify this action carefully before signing.`,
            technicalDetails,
          });
          break;
      }
    }
  }

  return {
    isHighRisk:
      hasSelfCallDanger || hasNetworkWarning || warnings.some((w) => w.severity === "danger"),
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

    const expectedPassphrase = options?.expectedNetworkPassphrase ?? STELLAR_TESTNET_PASSPHRASE;
    const expectedNetworkIdHex = computeNetworkIdHex(expectedPassphrase);
    const expectedNetworkName = resolveNetworkName(expectedNetworkIdHex);
    const networkIdHex = bytesToHex(networkIdBytes);
    const networkName = resolveNetworkName(networkIdHex);
    const networkMatchesExpected =
      networkIdHex.toLowerCase() === expectedNetworkIdHex.toLowerCase();

    const treeState = { truncated: false, count: 0 };
    const rootInvocation = decodeInvocationTree(invocation, 0, treeState);
    const { calls: rawCalls, truncated: riskScanTruncated } = collectRawContractCalls(invocation);
    if (riskScanTruncated) {
      return {
        ok: false,
        error: `Authorization risk scan could not inspect every invocation node (exceeded ${MAX_RISK_SCAN_NODES}-node safety limit or encountered an unparseable contract address). Signing is disabled.`,
      };
    }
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

function delegateReferencesWallet(
  delegate: xdr.SorobanDelegateSignature,
  walletCAddress: string,
  depth: number,
): boolean {
  if (depth >= MAX_INVOCATION_DEPTH) {
    return false;
  }
  try {
    if (Address.fromScAddress(delegate.address).toString() === walletCAddress) {
      return true;
    }
  } catch {
    // Ignore malformed delegate address
  }
  return delegate.nestedDelegates.some((nested) =>
    delegateReferencesWallet(nested, walletCAddress, depth + 1),
  );
}

interface SorobanEnvelopeParseErrorMessages {
  base64FieldName?: string;
  trailingBytes: string;
  unsupportedEnvelopeType: (envelopeType: string) => string;
  invalidOperationCount: (operationCount: number) => string;
  unsupportedOperationType: (operationType: string) => string;
}

type ParsedSorobanInvokeEnvelope =
  | {
      ok: true;
      operationType: "invokeHostFunction";
      invokeHostFunctionOp: xdr.InvokeHostFunctionOp;
    }
  | { ok: false; error: string };

function parseSorobanInvokeEnvelope(
  unsignedXdrB64: string,
  messages: SorobanEnvelopeParseErrorMessages,
): ParsedSorobanInvokeEnvelope {
  const rawBytes = decodeStrictBase64(unsignedXdrB64, messages.base64FieldName);
  const trimmed = unsignedXdrB64.trim();
  const env = xdr.TransactionEnvelope.fromXDR(trimmed, "base64");

  // Belt-and-suspenders check against trailing bytes beyond the decoded XDR structure.
  const reencoded = env.toXDR();
  if (reencoded.length !== rawBytes.length) {
    return {
      ok: false,
      error: messages.trailingBytes,
    };
  }

  if (env.type !== "envelopeTypeTx") {
    return {
      ok: false,
      error: messages.unsupportedEnvelopeType(env.type),
    };
  }

  const ops = env.v1.tx.operations;
  const firstOp = ops[0];
  if (ops.length !== 1 || !firstOp) {
    return {
      ok: false,
      error: messages.invalidOperationCount(ops.length),
    };
  }

  if (firstOp.body.type !== "invokeHostFunction") {
    return {
      ok: false,
      error: messages.unsupportedOperationType(firstOp.body.type),
    };
  }

  return {
    ok: true,
    operationType: firstOp.body.type,
    invokeHostFunctionOp: firstOp.body.invokeHostFunctionOp,
  };
}

interface ResolvedSorobanNetwork {
  expectedPassphrase: string;
  effectivePassphrase: string;
  expectedNetworkIdHex: string;
  expectedNetworkName: string;
  networkIdHex: string;
  networkName: string;
  networkMatchesExpected: boolean;
}

function resolveSorobanNetwork(options?: {
  networkPassphrase?: string | null;
  expectedNetworkPassphrase?: string;
}): ResolvedSorobanNetwork {
  const expectedPassphrase = options?.expectedNetworkPassphrase ?? STELLAR_TESTNET_PASSPHRASE;
  const effectivePassphrase = options?.networkPassphrase ?? expectedPassphrase;
  const expectedNetworkIdHex = computeNetworkIdHex(expectedPassphrase);
  const expectedNetworkName = resolveNetworkName(expectedNetworkIdHex);
  const networkIdHex = computeNetworkIdHex(effectivePassphrase);
  const networkName = resolveNetworkName(networkIdHex);
  const networkMatchesExpected = networkIdHex.toLowerCase() === expectedNetworkIdHex.toLowerCase();

  return {
    expectedPassphrase,
    effectivePassphrase,
    expectedNetworkIdHex,
    expectedNetworkName,
    networkIdHex,
    networkName,
    networkMatchesExpected,
  };
}

/**
 * Decodes a base64 Soroban TransactionV1Envelope client-side and inspects every
 * recorded SorobanAuthorizationEntry, including nested sub-invocations and risk banners.
 */
export function inspectSorobanTransactionAuthXdr(
  unsignedXdrB64: string,
  options?: {
    walletCAddress?: string | null;
    networkPassphrase?: string;
    expectedNetworkPassphrase?: string;
  },
): InspectSorobanTxAuthResult {
  try {
    const parsedEnvelope = parseSorobanInvokeEnvelope(unsignedXdrB64, {
      trailingBytes: "Invalid transaction XDR: unexpected trailing bytes after XDR payload.",
      unsupportedEnvelopeType: (envelopeType) =>
        `Unsupported transaction envelope type "${envelopeType}". Expected TransactionV1Envelope.`,
      invalidOperationCount: (operationCount) =>
        `Expected a single-operation transaction, found ${operationCount} operations.`,
      unsupportedOperationType: (operationType) =>
        `Unsupported operation type "${operationType}". Expected InvokeHostFunction.`,
    });
    if (!parsedEnvelope.ok) {
      return parsedEnvelope;
    }

    const { operationType, invokeHostFunctionOp: ihf } = parsedEnvelope;
    let contractId: string | null = null;
    let method: string | null = null;
    let argCount = 0;
    if (ihf.hostFunction.type === "hostFunctionTypeInvokeContract") {
      const invoke = ihf.hostFunction.invokeContract;
      contractId = Address.fromScAddress(invoke.contractAddress).toString();
      method = invoke.functionName.toString();
      argCount = invoke.args.length;
    }

    const { networkIdHex, networkName, expectedNetworkName, networkMatchesExpected } =
      resolveSorobanNetwork(options);

    const normalizedWallet = options?.walletCAddress?.trim() || null;
    const aggregateWarnings: SorobanAuthRiskWarning[] = [];
    const seenWarnings = new Set<string>();
    const pushAggregateWarning = (w: SorobanAuthRiskWarning) => {
      const key = `${w.code}:${w.title}`;
      if (seenWarnings.has(key)) return;
      seenWarnings.add(key);
      aggregateWarnings.push(w);
    };

    let hasSelfCallDanger = false;
    let hasNetworkWarning = !networkMatchesExpected;
    let walletAuthCount = 0;
    let hasNestedSubInvocations = false;
    let hasTruncatedValues = false;

    const riskScanState = { visited: 0 };
    const entries: DecodedSorobanAuthReviewEntry[] = [];
    for (let index = 0; index < ihf.auth.length; index++) {
      const entry = ihf.auth[index];
      if (!entry) continue;
      const creds = getAddressCreds(entry.credentials);
      const authorizingAddress = creds ? Address.fromScAddress(creds.address).toString() : null;
      const usesDelegates = entry.credentials.type === "sorobanCredentialsAddressWithDelegates";
      const matchesPrimary = Boolean(normalizedWallet && authorizingAddress === normalizedWallet);
      const matchesDelegate = Boolean(
        normalizedWallet &&
        entry.credentials.type === "sorobanCredentialsAddressWithDelegates" &&
        entry.credentials.addressWithDelegates.delegates.some((d) =>
          delegateReferencesWallet(d, normalizedWallet, 0),
        ),
      );
      const matchesWallet = matchesPrimary || matchesDelegate;
      if (matchesWallet) {
        walletAuthCount += 1;
      }

      const { calls: rawCalls, truncated: riskScanTruncated } = collectRawContractCalls(
        entry.rootInvocation,
        { scanState: riskScanState },
      );
      if (riskScanTruncated) {
        return {
          ok: false,
          error: `Transaction authorization risk scan could not inspect every invocation node (exceeded ${MAX_RISK_SCAN_NODES}-node safety limit or encountered an unparseable contract address). Signing is disabled.`,
        };
      }

      const treeState = { truncated: false, count: 0 };
      const rootInvocation = decodeInvocationTree(entry.rootInvocation, 0, treeState);
      const hasSubInvocations = rootInvocation.subInvocations.length > 0;
      if (hasSubInvocations) {
        hasNestedSubInvocations = true;
      }
      if (treeState.truncated) {
        hasTruncatedValues = true;
      }

      const entryRisks = evaluateSorobanAuthRisks({
        networkIdHex,
        networkName,
        expectedNetworkName,
        networkMatchesExpected,
        authorizingAddress: matchesWallet ? normalizedWallet : authorizingAddress,
        calls: rawCalls,
        walletCAddress: normalizedWallet,
      });

      if (entryRisks.hasSelfCallDanger) hasSelfCallDanger = true;
      if (entryRisks.hasNetworkWarning) hasNetworkWarning = true;
      for (const w of entryRisks.warnings) {
        pushAggregateWarning(w);
      }

      if (entry.credentials.type === "sorobanCredentialsSourceAccount") {
        pushAggregateWarning({
          code: "SOURCE_ACCOUNT_AUTH",
          severity: "danger",
          title: "Unusual signing method detected",
          description:
            "This transaction uses a non-standard signing method instead of your normal wallet approval. Only continue if you trust the app.",
          technicalDetails: {
            credentialType: entry.credentials.type,
            technicalDetail:
              "This transaction contains a SourceAccount authorization entry instead of a Smart Account credential.",
          },
        });
      }

      if (usesDelegates && matchesWallet) {
        pushAggregateWarning({
          code: "DELEGATED_CREDENTIALS",
          severity: "warning",
          title: "Shared approval across accounts",
          description:
            "This request shares approval rights with another account alongside your wallet. Review every action carefully before signing.",
          technicalDetails: {
            credentialType: entry.credentials.type,
            technicalDetail:
              "This entry uses delegated authorization credentials referencing your Smart Account.",
          },
        });
      }

      entries.push({
        index,
        credentialType: entry.credentials.type,
        authorizingAddress,
        matchesWallet,
        usesDelegates,
        nonce: creds ? creds.nonce.toString() : null,
        signatureExpirationLedger: creds ? creds.signatureExpirationLedger : null,
        rootInvocation,
        totalInvocationCount: treeState.count,
        hasSubInvocations,
        hasTruncatedValues: treeState.truncated,
        risks: entryRisks,
      });
    }

    if (hasNestedSubInvocations) {
      pushAggregateWarning({
        code: "NESTED_SUB_INVOCATIONS",
        severity: "warning",
        title: "Additional follow-up actions included",
        description:
          "This request triggers extra follow-up actions in addition to the main action. Review every step in the Bundled actions breakdown below before signing.",
        technicalDetails: {
          isNested: true,
          technicalDetail:
            "Nested sub-invocations detected: this request authorizes nested contract calls in addition to the top-level action.",
        },
      });
    }

    if (walletAuthCount > 1) {
      pushAggregateWarning({
        code: "MULTIPLE_WALLET_AUTHS",
        severity: "warning",
        title: `Multiple wallet approvals (${walletAuthCount})`,
        description: `Approving signs ${walletAuthCount} separate actions with your wallet. Review every step in the Bundled actions breakdown below before signing.`,
        technicalDetails: {
          walletAuthCount,
          technicalDetail: `Approving signs ${walletAuthCount} separate Soroban authorization entries with your Smart Account.`,
        },
      });
    }

    if (normalizedWallet && walletAuthCount === 0) {
      pushAggregateWarning({
        code: "NO_WALLET_AUTH",
        severity: "warning",
        title: "No approval needed from this wallet",
        description:
          "This pending transaction does not ask for an approval from your currently unlocked wallet.",
        technicalDetails: {
          technicalDetail:
            "This pending transaction does not contain a recorded Soroban authorization entry for your unlocked Smart Account.",
        },
      });
    }

    return {
      ok: true,
      data: {
        operationType,
        contractId,
        method,
        argCount,
        networkIdHex,
        networkName,
        expectedNetworkName,
        networkMatchesExpected,
        entries,
        walletAuthCount,
        hasNestedSubInvocations,
        hasTruncatedValues,
        risks: {
          isHighRisk:
            hasSelfCallDanger ||
            hasNetworkWarning ||
            aggregateWarnings.some((w) => w.severity === "danger"),
          hasSelfCallDanger,
          hasNetworkWarning,
          warnings: aggregateWarnings,
        },
      },
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Invalid Soroban transaction XDR: ${detail}`,
    };
  }
}

function decodeOuterHostFunction(
  hostFn: xdr.HostFunction,
  state: { truncated: boolean; count: number },
): DecodedSorobanInvocation {
  state.count += 1;
  let kind: DecodedSorobanInvocation["kind"] = "contract_fn";
  let contractId: string | null = null;
  let functionName = "";
  let rawArgs: xdr.ScVal[] = [];
  let createContractDetails: DecodedCreateContractDetails | undefined;

  switch (hostFn.type) {
    case "hostFunctionTypeInvokeContract": {
      kind = "contract_fn";
      contractId = Address.fromScAddress(hostFn.invokeContract.contractAddress).toString();
      functionName = hostFn.invokeContract.functionName.toString();
      rawArgs = hostFn.invokeContract.args;
      break;
    }
    case "hostFunctionTypeCreateContract": {
      kind = "create_contract";
      functionName = "create_contract";
      createContractDetails = decodeCreateContractDetails(
        hostFn.createContract.contractIdPreimage,
        hostFn.createContract.executable,
      );
      break;
    }
    case "hostFunctionTypeCreateContractV2": {
      kind = "create_contract_v2";
      functionName = "create_contract_v2";
      createContractDetails = decodeCreateContractDetails(
        hostFn.createContractV2.contractIdPreimage,
        hostFn.createContractV2.executable,
      );
      rawArgs = hostFn.createContractV2.constructorArgs;
      break;
    }
    case "hostFunctionTypeUploadContractWasm": {
      kind = "upload_contract_wasm";
      functionName = "upload_contract_wasm";
      return {
        kind,
        contractId: null,
        functionName,
        args: [`${hostFn.wasm.length} bytes`],
        argsTruncated: false,
        subInvocations: [],
        subInvocationsTruncated: false,
      };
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

  return {
    kind,
    contractId,
    functionName,
    args,
    argsTruncated,
    createContractDetails,
    subInvocations: [],
    subInvocationsTruncated: false,
  };
}

/**
 * Strictly decodes and risk-checks a base64-encoded Soroban TransactionV1Envelope
 * for `turq:sign_transaction`. Validates strict base64, rejects trailing bytes and
 * non-single-InvokeHostFunction envelopes, decodes outer host function details and
 * every `SorobanAuthorizationEntry` tree, and runs `evaluateSorobanAuthRisks` across
 * the outer call, all auth entries matching `walletCAddress`, and `networkPassphrase`.
 */
export function inspectSorobanTransactionEnvelopeXdr(
  unsignedXdrB64: string,
  options?: {
    walletCAddress?: string | null;
    networkPassphrase?: string | null;
    expectedNetworkPassphrase?: string;
  },
): InspectSorobanTransactionResult {
  try {
    const parsedEnvelope = parseSorobanInvokeEnvelope(unsignedXdrB64, {
      base64FieldName: "unsignedXdr",
      trailingBytes: "Invalid unsignedXdr: unexpected trailing bytes after XDR payload.",
      unsupportedEnvelopeType: (envelopeType) =>
        `Unsupported TransactionEnvelope type "${envelopeType}". Only TransactionV1Envelope is supported.`,
      invalidOperationCount: (operationCount) =>
        `Unsupported transaction operation count (${operationCount}). Expected exactly 1 invokeHostFunction operation.`,
      unsupportedOperationType: (operationType) =>
        `Unsupported operation type "${operationType}". Only invokeHostFunction operations are supported.`,
    });
    if (!parsedEnvelope.ok) {
      return parsedEnvelope;
    }

    const invokeOp = parsedEnvelope.invokeHostFunctionOp;
    const normalizedWallet = options?.walletCAddress?.trim() || null;

    const treeState = { truncated: false, count: 0 };
    const outerInvocation = decodeOuterHostFunction(invokeOp.hostFunction, treeState);

    const rawCalls: Array<{ contractId: string; functionName: string; isNested: boolean }> = [];
    if (outerInvocation.kind === "contract_fn" && outerInvocation.contractId) {
      rawCalls.push({
        contractId: outerInvocation.contractId,
        functionName: outerInvocation.functionName,
        isNested: false,
      });
    }

    const totalAuthEntryCount = invokeOp.auth.length;
    const authEntriesTruncated = totalAuthEntryCount > MAX_COLLECTION_ITEMS;
    if (authEntriesTruncated) {
      treeState.truncated = true;
    }

    const authEntries: DecodedSorobanTxAuthEntry[] = [];
    let matchingWalletAuthEntryCount = 0;
    const riskScanState = { visited: 0 };

    for (let i = 0; i < totalAuthEntryCount; i++) {
      const entry = invokeOp.auth[i];
      if (!entry) continue;
      const credentialAddress = getCredentialAddressStr(entry);
      const matchesWallet = Boolean(normalizedWallet && credentialAddress === normalizedWallet);
      if (matchesWallet) {
        matchingWalletAuthEntryCount += 1;
        const { calls: entryCalls, truncated: riskScanTruncated } = collectRawContractCalls(
          entry.rootInvocation,
          {
            scanState: riskScanState,
            treatRootAsNested: true,
          },
        );
        if (riskScanTruncated) {
          return {
            ok: false,
            error: `Transaction authorization risk scan could not inspect every invocation node (exceeded ${MAX_RISK_SCAN_NODES}-node safety limit or encountered an unparseable contract address). Signing is disabled.`,
          };
        }
        rawCalls.push(...entryCalls);
      }

      if (i < MAX_COLLECTION_ITEMS) {
        const creds = getAddressCreds(entry.credentials);
        authEntries.push({
          credentialsType: entry.credentials.type,
          credentialAddress,
          matchesWallet,
          nonce: creds ? creds.nonce.toString() : null,
          signatureExpirationLedger: creds ? creds.signatureExpirationLedger : null,
          rootInvocation: decodeInvocationTree(entry.rootInvocation, 0, treeState),
        });
      }
    }

    const {
      effectivePassphrase,
      networkIdHex,
      networkName,
      expectedNetworkName,
      networkMatchesExpected,
    } = resolveSorobanNetwork(options);

    const risks = evaluateSorobanAuthRisks({
      networkIdHex,
      networkName,
      expectedNetworkName,
      networkMatchesExpected,
      authorizingAddress: null,
      calls: rawCalls,
      walletCAddress: normalizedWallet,
    });

    return {
      ok: true,
      data: {
        networkPassphrase: effectivePassphrase,
        networkIdHex,
        networkName,
        expectedNetworkName,
        networkMatchesExpected,
        outerInvocation,
        authEntries,
        totalAuthEntryCount,
        matchingWalletAuthEntryCount,
        authEntriesTruncated,
        totalInvocationCount: treeState.count,
        hasTruncatedValues: treeState.truncated,
        risks,
      },
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Invalid Soroban transaction XDR: ${detail}`,
    };
  }
}
