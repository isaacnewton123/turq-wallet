import { defineService } from "e2e";
import { startTurqServer } from "../../../../scripts/turq-server-harness.mjs";
import { startMockStellarTestnet } from "../../scripts/mock-stellar-testnet.mjs";

export const turqService = defineService({
  startupTimeout: 180_000,
  shutdownTimeout: 15_000,
  async *start({ signal }) {
    const mockStellar = await startMockStellarTestnet({ port: 0, host: "127.0.0.1" });
    let turqServer: Awaited<ReturnType<typeof startTurqServer>> | undefined;

    try {
      turqServer = await startTurqServer({
        tmpDirPrefix: "turq-e2e-",
        dbFilename: "turq-e2e.db",
        walletWebUrl: "http://localhost:3100",
        mockStellar,
        signal,
      });

      yield {
        apiUrl: turqServer.apiUrl,
        rpcUrl: mockStellar.rpcUrl,
        exposedClassicG: mockStellar.exposedClassicG,
        corpIssuerG: mockStellar.corpIssuerG,
        resetLedger: () => {
          mockStellar.resetLedgerForTesting();
        },
      };
    } finally {
      await turqServer?.stop();
      await mockStellar.close();
    }
  },
});
