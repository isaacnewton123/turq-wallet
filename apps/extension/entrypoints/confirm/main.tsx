import "@/assets/globals.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { SkipLink } from "@/components/skip-link";
import { initThemeFromStorage } from "@/components/theme-toggle";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import { ExtensionRouterProvider } from "@/context/router-context";
import { WalletProvider } from "@/context/wallet-context";

document.documentElement.dataset.turqSurface = "confirm";
initThemeFromStorage();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ExtensionRouterProvider>
      <WalletProvider surface="confirm">
        <SkipLink />
        <ConfirmDappView />
      </WalletProvider>
    </ExtensionRouterProvider>
  </React.StrictMode>,
);
