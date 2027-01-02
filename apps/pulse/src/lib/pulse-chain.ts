import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { createTurqApiClient } from "@turq/wallet-core/api-client";
import { runRecordingSimulation, simulateContractRead } from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  getStellarRpcUrl,
  getTurqApiUrl,
  stellarExpertTxUrl,
} from "./constants";

const pulseApiClient = createTurqApiClient(getTurqApiUrl);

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
  const sim = await runRecordingSimulation({
    rpcUrl: getStellarRpcUrl(),
    sourceGAddress: params.relayerAddress,
    contractId: params.pulseContractId,
    method: params.method,
    args: params.args,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    timeoutSeconds: 180,
  });
  return sim.assembledXdrB64;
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
  const res = await pulseApiClient.sponsorTx(signedXdr);
  if (!res.tx_hash) {
    throw new Error("Broadcast failed: missing transaction hash.");
  }
  return {
    txHash: res.tx_hash,
    ledger: res.ledger ?? 0,
    feeStroops: res.fee_stroops ?? 0,
    explorerUrl: res.stellar_lab_url || stellarExpertTxUrl(res.tx_hash),
  };
}
