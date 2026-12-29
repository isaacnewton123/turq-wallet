"use client";

import { CryptoWorkerClient } from "@turq/wallet-core/crypto/worker-client";

export const cryptoWorker = new CryptoWorkerClient({
  createWorker: () =>
    new Worker(new URL("./crypto.worker.ts", import.meta.url), {
      type: "module",
    }),
});
