import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_API_URL = "https://api.turqwallet.xyz";
export const NATIVE_XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const LANDING_URL = "https://turqwallet.xyz";
export const EXTENSION_DOWNLOAD_URL = "https://turqwallet.xyz/#extension";
export const DOCS_URL = "https://docs.turqwallet.xyz/dapp-integration";
export const PULSE_URL = "https://pulse.turqwallet.xyz";
export const SUPPORT_EMAIL = "support@turqwallet.xyz";

const STROOPS_PER_UNIT = 10_000_000n;

export function getTurqApiUrl(): string {
  const raw = import.meta.env.VITE_TURQ_API_URL?.trim();
  return (raw || DEFAULT_API_URL).replace(/\/+$/, "");
}

export function getStellarRpcUrl(): string {
  const raw = import.meta.env.VITE_STELLAR_RPC_URL?.trim();
  return (raw || DEFAULT_RPC_URL).replace(/\/+$/, "");
}

export function stellarExpertTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(contractId)}`;
}

export function parseUnits7ToStroops(raw: string): bigint {
  const cleaned = raw.trim().replace(/,/g, "");
  if (!cleaned) {
    throw new Error("Enter an XLM amount greater than 0.");
  }
  const match = /^(\d+)(?:\.(\d{0,7}))?$/.exec(cleaned);
  if (!match) {
    throw new Error("Enter a valid positive number with up to 7 decimal places.");
  }
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? "").padEnd(7, "0"));
  const total = whole * STROOPS_PER_UNIT + frac;
  if (total <= 0n) {
    throw new Error("Amount must be greater than 0.");
  }
  return total;
}

export function isValidRecipient(addr: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(addr.trim());
}

export function truncateAddress(addr: string, head = 6, tail = 5): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export interface RelayerInfo {
  relayerAddress: string;
  latestLedger: number | null;
}

export async function fetchRelayerInfo(): Promise<RelayerInfo> {
  const res = await fetch(`${getTurqApiUrl()}/api/v1/health`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Could not reach Turq relayer (${res.status}).`);
  }
  const data = (await res.json()) as {
    relayer_address?: string;
    latest_ledger?: number | null;
  };
  if (!data.relayer_address) {
    throw new Error("Missing relayer_address in health response.");
  }
  return {
    relayerAddress: data.relayer_address,
    latestLedger: data.latest_ledger ?? null,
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

export async function buildSimulatedXlmTransferXdr(params: {
  relayerAddress: string;
  fromCAddress: string;
  toAddress: string;
  amountStroops: bigint;
}): Promise<string> {
  const rpcUrl = getStellarRpcUrl();
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  const account = await server.getAccount(params.relayerAddress);

  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(
      new Contract(NATIVE_XLM_SAC_TESTNET).call(
        "transfer",
        Address.fromString(params.fromCAddress).toScVal(),
        Address.fromString(params.toAddress).toScVal(),
        nativeToScVal(params.amountStroops, { type: "i128" }),
      ),
    )
    .setTimeout(180)
    .build();

  const resp = await fetch(rpcUrl, {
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
    throw new Error(decoded.result?.error || "Simulation failed.");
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
    const total = BigInt(decoded.result.minResourceFee) + 100n;
    nextFee = total > 0xffffffffn ? 0xffffffff : Number(total);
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
    new xdr.TransactionV1Envelope({ tx: newTx, signatures: v1.signatures }),
  ).toXDR("base64");
}

export interface SponsorBroadcastResult {
  txHash: string;
  ledger: number;
  feeStroops: number;
  explorerUrl: string;
}

export async function broadcastSignedTx(signedXdr: string): Promise<SponsorBroadcastResult> {
  const res = await fetch(`${getTurqApiUrl()}/api/v1/tx/sponsor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signed_tx_xdr: signedXdr }),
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
    throw new Error(body.error?.message || body.message || `Broadcast failed (HTTP ${res.status}).`);
  }
  return {
    txHash: body.tx_hash,
    ledger: body.ledger ?? 0,
    feeStroops: body.fee_stroops ?? 0,
    explorerUrl: stellarExpertTxUrl(body.tx_hash),
  };
}
