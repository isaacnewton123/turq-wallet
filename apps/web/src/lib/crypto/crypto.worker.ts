import { startCryptoWorker } from "@turq/wallet-core/crypto/worker";
import initWasm from "@turq/wallet-core/wasm";

startCryptoWorker({
  autoInitWasm: () => initWasm().then(() => undefined),
});
