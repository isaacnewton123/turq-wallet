import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_PULSE_CONTRACT_ID,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  getStellarRpcUrl,
  getTurqApiUrl,
  stellarLabTxUrl,
} from "./constants";
import { bytesToHex, hexToBytes } from "./format";

export interface PulseHealthInfo {
  pulseContractId: string;
  relayerAddress: string;
  latestLedger: number | null;
  protocolVersion: number | null;
  rpcHealthy: boolean;
}

export interface AttestationRecord {
  digestHex: string;
  note: string;
  timestamp: number;
}

export interface PulseBalances {
  walletXlmStroops: bigint;
  walletUsdcStroops: bigint;
  vaultXlmStroops: bigint;
  vaultUsdcStroops: bigint;
}

export interface SponsorResult {
  txHash: string;
  ledger: number;
  feeStroops: number;
  stellarLabUrl: string;
}

function createRpcServer(): rpc.Server {
  const rpcUrl = getStellarRpcUrl();
  const allowHttp = rpcUrl.startsWith("http://");
  return new rpc.Server(rpcUrl, { allowHttp });
}

export async function fetchPulseHealth(): Promise<PulseHealthInfo> {
  const res = await fetch(`${getTurqApiUrl()}/api/v1/health`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Could not reach Turq relayer (${res.status}).`);
  }
  const data = (await res.json()) as {
    rpc_healthy?: boolean;
    protocol_version?: number | null;
    latest_ledger?: number | null;
    relayer_address?: string;
    pulse_contract_id?: string | null;
  };
  if (!data.relayer_address) {
    throw new Error("Relayer address missing from health response.");
  }
  return {
    pulseContractId: data.pulse_contract_id || DEFAULT_PULSE_CONTRACT_ID,
    relayerAddress: data.relayer_address,
    latestLedger: data.latest_ledger ?? null,
    protocolVersion: data.protocol_version ?? null,
    rpcHealthy: Boolean(data.rpc_healthy),
  };
}

function toBigIntValue(val: unknown): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return BigInt(Math.trunc(val));
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

function decodeAttestationValue(raw: unknown): AttestationRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as {
    digest?: Uint8Array | number[] | string;
    note?: string;
    timestamp?: bigint | number | string;
  };
  let digestHex = "";
  if (typeof obj.digest === "string") {
    digestHex = obj.digest.replace(/^0x/i, "").toLowerCase();
  } else if (obj.digest instanceof Uint8Array || Array.isArray(obj.digest)) {
    digestHex = bytesToHex(obj.digest instanceof Uint8Array ? obj.digest : Uint8Array.from(obj.digest));
  }
  if (!digestHex) return null;
  return {
    digestHex,
    note: typeof obj.note === "string" ? obj.note : "",
    timestamp: Number(obj.timestamp ?? 0),
  };
}

async function simulateRead(
  server: rpc.Server,
  sourceAddress: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<unknown> {
  const source = new Account(sourceAddress, "0");
  const tx = new TransactionBuilder(source, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || `Contract read ${method} failed.`);
  }
  const retval = sim.result?.retval;
  if (!retval) return null;
  return scValToNative(retval);
}

export async function fetchAllBalances(params: {
  userCAddress: string;
  pulseContractId: string;
  relayerAddress: string;
}): Promise<PulseBalances> {
  const server = createRpcServer();
  const userSc = Address.fromString(params.userCAddress).toScVal();
  const xlmSc = Address.fromString(NATIVE_XLM_SAC_TESTNET).toScVal();
  const usdcSc = Address.fromString(USDC_SAC_TESTNET).toScVal();

  const [walletXlm, walletUsdc, vaultXlm, vaultUsdc] = await Promise.all([
    simulateRead(server, params.relayerAddress, NATIVE_XLM_SAC_TESTNET, "balance", [userSc]).catch(
      () => 0n,
    ),
    simulateRead(server, params.relayerAddress, USDC_SAC_TESTNET, "balance", [userSc]).catch(
      () => 0n,
    ),
    simulateRead(server, params.relayerAddress, params.pulseContractId, "balance_of", [
      userSc,
      xlmSc,
    ]).catch(() => 0n),
    simulateRead(server, params.relayerAddress, params.pulseContractId, "balance_of", [
      userSc,
      usdcSc,
    ]).catch(() => 0n),
  ]);

  return {
    walletXlmStroops: toBigIntValue(walletXlm),
    walletUsdcStroops: toBigIntValue(walletUsdc),
    vaultXlmStroops: toBigIntValue(vaultXlm),
    vaultUsdcStroops: toBigIntValue(vaultUsdc),
  };
}

export async function fetchAttestation(params: {
  authorAddress: string;
  pulseContractId: string;
  relayerAddress: string;
}): Promise<AttestationRecord | null> {
  const server = createRpcServer();
  const authorSc = Address.fromString(params.authorAddress).toScVal();
  const raw = await simulateRead(
    server,
    params.relayerAddress,
    params.pulseContractId,
    "get_attestation",
    [authorSc],
  );
  return decodeAttestationValue(raw);
}

interface RawSimResponse {
  result?: {
    error?: string;
    transactionData?: string;
    minResourceFee?: string;
    results?: Array<{ auth?: string[] }>;
  };
  error?: { code: number; message: string };
}

export async function buildSimulatedCallXdr(params: {
  relayerAddress: string;
  pulseContractId: string;
  method: "deposit" | "withdraw" | "attest";
  args: xdr.ScVal[];
}): Promise<string> {
  const server = createRpcServer();
  const account = await server.getAccount(params.relayerAddress);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(new Contract(params.pulseContractId).call(params.method, ...params.args))
    .setTimeout(180)
    .build();

  const resp = await fetch(getStellarRpcUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params: {
        transaction: tx.toXDR(),
        authMode: "record",
      },
    }),
  });
  if (!resp.ok) {
    throw new Error(`Soroban RPC simulateTransaction failed (HTTP ${resp.status}).`);
  }
  const decoded = (await resp.json()) as RawSimResponse;
  if (decoded.error) {
    throw new Error(`Soroban RPC error (${decoded.error.code}): ${decoded.error.message}`);
  }
  if (!decoded.result || decoded.result.error) {
    throw new Error(
      decoded.result?.error || `Transaction simulation failed for ${params.method}.`,
    );
  }

  const env = xdr.TransactionEnvelope.fromXDR(tx.toXDR(), "base64");
  if (env.type !== "envelopeTypeTx") {
    throw new Error("Expected TransactionV1Envelope.");
  }
  const v1 = env.v1;
  const op = v1.tx.operations[0];
  if (!op || op.body.type !== "invokeHostFunction") {
    throw new Error("Expected InvokeHostFunction operation.");
  }
  const invokeOp = op.body.invokeHostFunctionOp;
  const nextAuths = decoded.result.results?.[0]?.auth
    ? decoded.result.results[0].auth.map((b64) =>
        xdr.SorobanAuthorizationEntry.fromXDR(b64, "base64"),
      )
    : invokeOp.auth;
  const nextExt = decoded.result.transactionData
    ? xdr.TransactionExt.sorobanData(
        xdr.SorobanTransactionData.fromXDR(decoded.result.transactionData, "base64"),
      )
    : v1.tx.ext;
  let nextFee = v1.tx.fee;
  if (decoded.result.minResourceFee) {
    const feeTotal = BigInt(decoded.result.minResourceFee) + 100n;
    nextFee = feeTotal > 0xffffffffn ? 0xffffffff : Number(feeTotal);
  }
  const newOp = new xdr.Operation({
    sourceAccount: op.sourceAccount,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: invokeOp.hostFunction,
        auth: nextAuths,
      }),
    ),
  });
  const newTx = new xdr.Transaction({
    sourceAccount: v1.tx.sourceAccount,
    fee: nextFee,
    seqNum: v1.tx.seqNum,
    cond: v1.tx.cond,
    memo: v1.tx.memo,
    operations: [newOp],
    ext: nextExt,
  });
  return xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({
      tx: newTx,
      signatures: v1.signatures,
    }),
  ).toXDR("base64");
}

export function buildVaultArgs(params: {
  userCAddress: string;
  tokenSac: string;
  amountStroops: bigint;
}): xdr.ScVal[] {
  return [
    Address.fromString(params.userCAddress).toScVal(),
    Address.fromString(params.tokenSac).toScVal(),
    nativeToScVal(params.amountStroops, { type: "i128" }),
  ];
}

export function buildAttestArgs(params: {
  authorCAddress: string;
  digestHex: string;
  note: string;
}): xdr.ScVal[] {
  return [
    Address.fromString(params.authorCAddress).toScVal(),
    xdr.ScVal.scvBytes(hexToBytes(params.digestHex)),
    nativeToScVal(params.note, { type: "string" }),
  ];
}

export async function submitSponsoredTx(signedXdr: string): Promise<SponsorResult> {
  const res = await fetch(`${getTurqApiUrl()}/api/v1/tx/sponsor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signed_xdr: signedXdr }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    tx_hash?: string;
    ledger?: number;
    fee_stroops?: number;
    stellar_lab_url?: string;
    error?: { message?: string };
    message?: string;
  };
  if (!res.ok || !body.tx_hash) {
    throw new Error(body.error?.message || body.message || `Broadcast failed (${res.status}).`);
  }
  return {
    txHash: body.tx_hash,
    ledger: body.ledger ?? 0,
    feeStroops: body.fee_stroops ?? 0,
    stellarLabUrl: body.stellar_lab_url || stellarLabTxUrl(body.tx_hash),
  };
}
