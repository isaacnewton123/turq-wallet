import { HEALTH_CHECK_TIMEOUT_MS, fetchWithTimeout } from "@turq/wallet-core/fetch-with-timeout";
import { DEFAULT_PULSE_CONTRACT_ID, getTurqApiUrl } from "./constants";

export interface PulseHealthInfo {
  pulseContractId: string;
  relayerAddress: string;
  latestLedger: number | null;
  protocolVersion: number | null;
  rpcHealthy: boolean;
}

export async function fetchPulseHealth(options?: {
  signal?: AbortSignal;
  priority?: "high" | "low" | "auto";
}): Promise<PulseHealthInfo> {
  const res = await fetchWithTimeout(`${getTurqApiUrl()}/api/v1/health`, {
    cache: "no-store",
    timeoutMs: HEALTH_CHECK_TIMEOUT_MS,
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.priority ? { priority: options.priority } : {}),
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
