import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { TX_BROADCAST_TIMEOUT_MS, fetchWithTimeout } from "@turq/wallet-core/fetch-with-timeout";
import {
  applySimulationToEnvelope,
  simulateContractRead,
  simulateRawRpc,
} from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  getStellarRpcUrl,
  getTurqApiUrl,
  stellarExpertTxUrl,
} from "./constants";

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

function toBigIntValue(val: unknown): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return BigInt(Math.trunc(val));
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

function simulateRead(
  rpcUrl: string,
  sourceAddress: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<unknown> {
  return simulateContractRead({
    rpcUrl,
    sourceGAddress: sourceAddress,
    contractId,
    method,
    args,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
  });
}

export async function fetchAllBalances(params: {
  userCAddress: string;
  pulseContractId: string;
  relayerAddress: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PulseBalances> {
  const rpcUrl = getStellarRpcUrl();
  const userSc = Address.fromString(params.userCAddress).toScVal();
  const xlmSc = Address.fromString(NATIVE_XLM_SAC_TESTNET).toScVal();
  const usdcSc = Address.fromString(USDC_SAC_TESTNET).toScVal();
  const readOptions = { signal: params.signal, timeoutMs: params.timeoutMs };

  const [walletXlm, walletUsdc, vaultXlm, vaultUsdc] = await Promise.all([
    simulateRead(
      rpcUrl,
      params.relayerAddress,
      NATIVE_XLM_SAC_TESTNET,
      "balance",
      [userSc],
      readOptions,
    ),
    simulateRead(rpcUrl, params.relayerAddress, USDC_SAC_TESTNET, "balance", [userSc], readOptions),
    simulateRead(
      rpcUrl,
      params.relayerAddress,
      params.pulseContractId,
      "balance_of",
      [userSc, xlmSc],
      readOptions,
    ),
    simulateRead(
      rpcUrl,
      params.relayerAddress,
      params.pulseContractId,
      "balance_of",
      [userSc, usdcSc],
      readOptions,
    ),
  ]);

  return {
    walletXlmStroops: toBigIntValue(walletXlm),
    walletUsdcStroops: toBigIntValue(walletUsdc),
    vaultXlmStroops: toBigIntValue(vaultXlm),
    vaultUsdcStroops: toBigIntValue(vaultUsdc),
  };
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

  const txXdr = tx.toXDR();
  const sim = await simulateRawRpc(getStellarRpcUrl(), txXdr, "record");
  return applySimulationToEnvelope(txXdr, sim, true);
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
