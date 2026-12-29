import { startCryptoWorker } from "@turq/wallet-core/crypto/worker";
import initWasm from "@turq/wallet-core/wasm";

export const handleRequest = startCryptoWorker({
  autoInitWasm: () => initWasm().then(() => undefined),
});
