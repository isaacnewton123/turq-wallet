import type { ToastAction } from "@turq/wallet-core/toast-queue";

export type { AdminProofHeaders } from "@turq/wallet-core/api-client";
export type {
  VaultStatusSnapshot,
  VaultWorkerStatus,
} from "@turq/wallet-core/crypto/worker-protocol";
export type { ToastAction, ToastKind, ToastMessage } from "@turq/wallet-core/toast-queue";
export type * from "@turq/wallet-core/types";

export type WalletSurface = "web" | "popup" | "sidepanel" | "tab" | "confirm";

export interface AnnounceNoticeOptions {
  action?: ToastAction;
  durationMs?: number;
}

export interface RuntimeEndpointConfig {
  apiUrl: string;
  rpcUrl: string;
  webAppUrl: string;
}

export interface ConnectedSiteRecord {
  origin: string;
  appName?: string;
  cAddress: string;
  connectedAt: string;
}

export interface OnboardingDraft {
  step: 1 | 2 | 3;
  flow: "create" | "import";
  generatedMnemonic: string;
  restorePhrase: string;
  backedUp: boolean;
}
