import {
  ApiError,
  createTurqApiClient,
  formatActionableError,
  formatActionableErrorDetail,
} from "@turq/wallet-core/api-client";
import { getTurqApiBaseUrl } from "@/lib/runtime-config";

export { ApiError, formatActionableError, formatActionableErrorDetail };

export const turqApi = createTurqApiClient(getTurqApiBaseUrl);
