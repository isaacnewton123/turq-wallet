import "@/assets/globals.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { initThemeFromStorage } from "@/components/theme-toggle";
import { WalletApp } from "@/components/wallet-app";

document.documentElement.dataset.turqSurface = "popup";
initThemeFromStorage();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WalletApp surface="popup" />
  </React.StrictMode>,
);
