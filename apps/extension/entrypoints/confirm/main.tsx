import "@/assets/globals.css";
import { WalletProvider, initThemeFromStorage } from "@turq/wallet-ui";
import React from "react";
import ReactDOM from "react-dom/client";
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import { ExtensionRouterProvider } from "@/context/router-context";

document.documentElement.dataset.turqSurface = "confirm";
initThemeFromStorage();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ExtensionRouterProvider>
      <ExtensionPlatformProvider surface="confirm">
        <WalletProvider>
          <ConfirmDappView />
        </WalletProvider>
      </ExtensionPlatformProvider>
    </ExtensionRouterProvider>
  </React.StrictMode>,
);
