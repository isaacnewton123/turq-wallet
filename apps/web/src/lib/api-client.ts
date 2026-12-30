import {
  ApiError,
  createTurqApiClient,
  formatActionableError,
} from "@turq/wallet-core/api-client";
import { getTurqApiBaseUrl } from "@/lib/runtime-config";

export { ApiError, formatActionableError };

export const turqApi = createTurqApiClient(getTurqApiBaseUrl);
