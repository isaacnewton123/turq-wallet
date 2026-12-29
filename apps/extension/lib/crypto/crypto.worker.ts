import { startCryptoWorker } from "@turq/wallet-core/crypto/worker";

startCryptoWorker({
  messages: {
    lockedError: "Wallet is locked. Enter your password first.",
    noVaultError: "No encrypted wallet found on this device.",
  },
});
