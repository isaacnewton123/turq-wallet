import { startMockStellarTestnet } from "../e2e/mock-stellar-testnet.mjs";

const port = Number(process.env.MOCK_STELLAR_PORT ?? 18000);
const host = process.env.MOCK_STELLAR_HOST ?? "127.0.0.1";

const mock = await startMockStellarTestnet({ port, host });

console.log(`Mock Stellar Testnet listening on ${mock.baseUrl}`);
console.log(`  STELLAR_RPC_URL=${mock.rpcUrl}`);
console.log(`  STELLAR_HORIZON_URL=${mock.baseUrl}`);
console.log(`  STELLAR_FRIENDBOT_URL=${mock.friendbotUrl}`);
console.log(`  Pre-seeded exposed classic G: ${mock.exposedClassicG}`);
console.log(`  Pre-seeded asset issuer G:    ${mock.corpIssuerG}`);
console.log("Press Ctrl+C to stop.");

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await mock.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
