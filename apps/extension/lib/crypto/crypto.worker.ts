import { startCryptoWorker } from "@turq/wallet-core/crypto/worker";
import initWasm from "@turq/wallet-core/wasm";

startCryptoWorker({
  autoInitWasm: () =>
    initWasm({ module_or_path: new URL("/wasm/turq_crypto_bg.wasm", self.location.origin) }).then(
      () => undefined,
    ),
  messages: {
    lockedError: "Wallet is locked. Enter your password first.",
    noVaultError: "No encrypted wallet found on this device.",
  },
});
