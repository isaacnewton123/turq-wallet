import "@/assets/globals.css";
import { SkipLink, WalletProvider, initThemeFromStorage } from "@turq/wallet-ui";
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
          <SkipLink />
          <ConfirmDappView />
        </WalletProvider>
      </ExtensionPlatformProvider>
    </ExtensionRouterProvider>
  </React.StrictMode>,
);
