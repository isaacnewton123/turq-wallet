import {
  ApiError,
  createTurqApiClient,
  formatActionableError,
  type AdminProofHeaders,
  type AdminProofSigner,
  type TurqApiClient,
} from "@turq/wallet-core";
import { getTurqApiBaseUrl } from "@/lib/runtime-config";

export { ApiError, formatActionableError };
export type { AdminProofHeaders, AdminProofSigner, TurqApiClient };

export const turqApi = createTurqApiClient(getTurqApiBaseUrl);
