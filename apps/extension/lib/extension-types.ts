export type {
  ConnectedSiteRecord,
  OnboardingDraft,
  RuntimeEndpointConfig,
} from "@turq/wallet-ui/types";

export type ExtensionSurface = "popup" | "sidepanel" | "tab" | "confirm";

export type DappRpcMethod =
  | "turq:is_connected"
  | "turq:get_network"
  | "turq:get_account"
  | "turq:disconnect"
  | "turq:connect"
  | "turq:sign_message"
  | "turq:sign_auth_entry"
  | "turq:sign_transaction";

export interface DappApprovalParams {
  appName?: string;
  onlyIfTrusted?: boolean;
  message?: string;
  preimageXdr?: string;
  unsignedXdr?: string;
  networkPassphrase?: string;
  summary?: string;
}

export interface PendingDappApproval {
  reqId: string;
  origin: string;
  method: "turq:connect" | "turq:sign_message" | "turq:sign_auth_entry" | "turq:sign_transaction";
  params: DappApprovalParams;
  createdAt: string;
  expiresAt: number;
  tabId?: number;
  windowId?: number;
}
