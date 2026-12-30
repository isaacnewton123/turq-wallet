import "@/assets/globals.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { initThemeFromStorage } from "@turq/wallet-ui/theme-toggle";
import { WalletApp } from "@/components/wallet-app";

document.documentElement.dataset.turqSurface = "sidepanel";
initThemeFromStorage();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WalletApp surface="sidepanel" />
  </React.StrictMode>,
);
