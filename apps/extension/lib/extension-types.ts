import type {
  TurqConnectMethod,
  TurqDappApprovalParams,
  TurqDappRpcMethod,
} from "@turq/wallet-core/turq-connect";

export type {
  ConnectedSiteRecord,
  OnboardingDraft,
  RuntimeEndpointConfig,
} from "@turq/wallet-ui/types";

export type ExtensionSurface = "popup" | "sidepanel" | "tab" | "confirm";

export type DappRpcMethod = TurqDappRpcMethod;

export type DappApprovalParams = TurqDappApprovalParams;

export interface PendingDappApproval {
  reqId: string;
  origin: string;
  method: TurqConnectMethod;
  params: DappApprovalParams;
  createdAt: string;
  expiresAt: number;
  tabId?: number;
  windowId?: number;
}
