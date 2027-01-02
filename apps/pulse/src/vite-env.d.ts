/// <reference types="vite/client" />

import type { TurqProvider } from "@turq/wallet-core/turq-connect";

export type {
  TurqAccount,
  TurqNetworkInfo,
  TurqProvider,
  TurqSignedAuthEntry,
  TurqSignedMessage,
  TurqSignedTransaction,
} from "@turq/wallet-core/turq-connect";

declare global {
  interface Window {
    turq?: TurqProvider;
  }
}
