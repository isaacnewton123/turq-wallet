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
  HEALTH_CHECK_TIMEOUT_MS,
  RPC_SIMULATION_TIMEOUT_MS,
  TX_BROADCAST_TIMEOUT_MS,
  fetchWithTimeout,
} from "@turq/wallet-core/fetch-with-timeout";
import { createRpcServer } from "@turq/wallet-core/stellar-xdr";
import {
  DEFAULT_PULSE_CONTRACT_ID,
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  getStellarRpcUrl,
  getTurqApiUrl,
  stellarExpertTxUrl,
} from "./constants";

export interface PulseHealthInfo {
  pulseContractId: string;
  relayerAddress: string;
  latestLedger: number | null;
  protocolVersion: number | null;
  rpcHealthy: boolean;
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
  explorerUrl: string;
}

function createPulseRpcServer(): rpc.Server {
  return createRpcServer(getStellarRpcUrl());
}

export async function fetchPulseHealth(): Promise<PulseHealthInfo> {
  const res = await fetchWithTimeout(`${getTurqApiUrl()}/api/v1/health`, {
    cache: "no-store",
    timeoutMs: HEALTH_CHECK_TIMEOUT_MS,
  });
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
  const server = createPulseRpcServer();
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
  method: "deposit" | "withdraw";
  args: xdr.ScVal[];
}): Promise<string> {
  const account = new Account(params.relayerAddress, "0");
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(new Contract(params.pulseContractId).call(params.method, ...params.args))
    .setTimeout(180)
    .build();

  const resp = await fetchWithTimeout(getStellarRpcUrl(), {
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
    timeoutMs: RPC_SIMULATION_TIMEOUT_MS,
  });
  if (!resp.ok) {
    throw new Error(`Soroban RPC simulateTransaction failed (HTTP ${resp.status}).`);
  }
  const decoded = (await resp.json()) as RawSimResponse;
  if (decoded.error) {
    throw new Error(`Soroban RPC error (${decoded.error.code}): ${decoded.error.message}`);
  }
  if (!decoded.result || decoded.result.error) {
    throw new Error(decoded.result?.error || `Transaction simulation failed for ${params.method}.`);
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

export async function submitSponsoredTx(signedXdr: string): Promise<SponsorResult> {
  const res = await fetchWithTimeout(`${getTurqApiUrl()}/api/v1/tx/sponsor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signed_tx_xdr: signedXdr }),
    timeoutMs: TX_BROADCAST_TIMEOUT_MS,
  });
  const rawText = await res.text();
  let body: {
    tx_hash?: string;
    ledger?: number;
    fee_stroops?: number;
    error?: { message?: string };
    message?: string;
  } = {};
  if (rawText) {
    try {
      body = JSON.parse(rawText) as typeof body;
    } catch {
      body = { message: rawText };
    }
  }
  if (!res.ok || !body.tx_hash) {
    throw new Error(
      body.error?.message || body.message || `Broadcast failed (HTTP ${res.status}).`,
    );
  }
  return {
    txHash: body.tx_hash,
    ledger: body.ledger ?? 0,
    feeStroops: body.fee_stroops ?? 0,
    explorerUrl: stellarExpertTxUrl(body.tx_hash),
  };
}
