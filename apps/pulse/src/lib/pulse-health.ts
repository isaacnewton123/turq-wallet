import { createTurqApiClient } from "@turq/wallet-core/api-client";
import { DEFAULT_PULSE_CONTRACT_ID, getTurqApiUrl } from "./constants";

export interface PulseHealthInfo {
  pulseContractId: string;
  relayerAddress: string;
  latestLedger: number | null;
  protocolVersion: number | null;
  rpcHealthy: boolean;
}

const pulseApiClient = createTurqApiClient(getTurqApiUrl);

export async function fetchPulseHealth(options?: {
  signal?: AbortSignal;
  priority?: "high" | "low" | "auto";
}): Promise<PulseHealthInfo> {
  const data = await pulseApiClient.getHealth(undefined, options);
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
