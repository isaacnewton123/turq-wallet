"use client";

import { createTrustedWorkerFromFactory } from "@turq/wallet-core/crypto/trusted-worker";
import { CryptoWorkerClient } from "@turq/wallet-core/crypto/worker-client";

export const cryptoWorker = new CryptoWorkerClient({
  createWorker: () =>
    createTrustedWorkerFromFactory(
      () =>
        new Worker(new URL("./crypto.worker.ts", import.meta.url), {
          type: "module",
        }),
    ),
});
