import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformStellarXdr } from "../../context/platform-adapter";
import {
  useMigrationTransferState,
  type UseMigrationTransferStateOptions,
  type UseMigrationTransferStateResult,
} from "../use-migration-transfer-state";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import {
  MOCK_C_ADDRESS,
  MOCK_RELAYER_ADDRESS,
  createMockPlatformAdapter,
} from "../../testing/platform-adapter";
import type { ClassicAuditReport } from "../../types";

const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const FROZEN_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeReport(overrides?: Partial<ClassicAuditReport>): ClassicAuditReport {
  return {
    g_address: MOCK_RELAYER_ADDRESS,
    network: "stellar:testnet",
    exposure_tier: "EXPOSED_ACTIVE_ED25519",
    quantum_vulnerable: true,
    master_key_weight: 1,
    thresholds: { low: 1, med: 1, high: 1 },
    ed25519_signers_count: 1,
    outbound_tx_count_sampled: 3,
    xlm_balance_stroops: "100000000",
    xlm_reserve_stroops: "10000000",
    xlm_migratable_stroops: "90000000",
    assets: [
      {
        code: "USDC",
        issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        sac_address: USDC_SAC,
        sac_deployed: true,
        balance_stroops: "50000000",
        migratable_stroops: "50000000",
        flags: {
          auth_required: false,
          auth_revocable: false,
          auth_clawback_enabled: false,
          auth_immutable: false,
        },
        trustline_authorized: true,
        blocking_reasons: [],
      },
      {
        code: "FROZEN",
        issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        sac_address: FROZEN_SAC,
        sac_deployed: true,
        balance_stroops: "25000000",
        migratable_stroops: "0",
        flags: {
          auth_required: false,
          auth_revocable: true,
          auth_clawback_enabled: false,
          auth_immutable: false,
        },
        trustline_authorized: false,
        blocking_reasons: ["TRUSTLINE_FROZEN"],
      },
    ],
    recommended_action: "Move 9 XLM to your Turq wallet.",
    recommended_action_plain: "Move 9 XLM to your Turq wallet.",
    ...overrides,
  };
}

function makeXdrMod(
  buildFn?: PlatformStellarXdr["buildClassicMigrationXdrAndCli"],
): PlatformStellarXdr {
  return {
    encodeTypedScVal: vi.fn(),
    buildClassicMigrationXdrAndCli:
      buildFn ??
      vi.fn(({ amountStroops, sacAddress }) => ({
        unsignedXdrB64: `XDR_${sacAddress}_${amountStroops.toString()}`,
        cliCommand: `stellar contract invoke --id ${sacAddress} --amount ${amountStroops.toString()}`,
      })),
  } as unknown as PlatformStellarXdr;
}

describe("useMigrationTransferState", () => {
  let env: FakeDomMountEnv<Root>;

  beforeEach(() => {
    env = createFakeDomMount<Root>({ createRoot, act });
  });

  afterEach(async () => {
    await env.cleanup();
  });

  function mountHook(initialOptions: UseMigrationTransferStateOptions) {
    let latest!: UseMigrationTransferStateResult;
    function Harness({ options }: { options: UseMigrationTransferStateOptions }) {
      latest = useMigrationTransferState(options);
      return null;
    }

    act(() => {
      env.root.render(React.createElement(Harness, { options: initialOptions }));
    });

    return {
      get current() {
        return latest;
      },
      rerender: async (nextOptions: UseMigrationTransferStateOptions) => {
        await act(async () => {
          env.root.render(React.createElement(Harness, { options: nextOptions }));
          await Promise.resolve();
        });
      },
    };
  }

  it("transitions across idle -> loading-xdr -> ready -> refreshing -> ready", async () => {
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const refreshWalletDeferred = createDeferred<void>();
    const reauditDeferred = createDeferred<ClassicAuditReport>();

    const initialReport = makeReport();
    const auditClassicAccount = vi
      .fn()
      .mockResolvedValueOnce(initialReport)
      .mockReturnValueOnce(reauditDeferred.promise);
    const loadStellarXdr = vi.fn(() => xdrDeferred.promise);
    const refreshWalletState = vi.fn(() => refreshWalletDeferred.promise);
    const announceNotice = vi.fn();

    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount },
        loadStellarXdr,
      },
    });

    const hook = mountHook({
      initialQueryG: "",
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState,
      announceNotice,
    });

    expect(hook.current.transferState).toBe("idle");
    expect(hook.current.auditLoading).toBe(false);

    // Run manual audit -> enters loading-xdr while loadStellarXdr is pending
    await act(async () => {
      await hook.current.runAudit(MOCK_RELAYER_ADDRESS);
    });
    expect(hook.current.report).toEqual(initialReport);
    expect(hook.current.transferState).toBe("loading-xdr");
    expect(hook.current.migrationPlan).toBeNull();

    // Resolve XDR module -> enters ready
    await act(async () => {
      xdrDeferred.resolve(makeXdrMod());
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.transferState).toBe("ready");
    expect(hook.current.migrationPlan?.unsignedXdrB64).toContain("90000000");

    // Start coordinated refresh -> enters refreshing
    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = hook.current.refreshBalances();
      await Promise.resolve();
    });
    expect(hook.current.transferState).toBe("refreshing");
    expect(hook.current.isRefreshing).toBe(true);
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);

    // Concurrent refresh call is ignored while refreshing
    await act(async () => {
      await hook.current.refreshBalances();
    });
    expect(refreshWalletState).toHaveBeenCalledTimes(1);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);

    // Complete refresh -> returns to ready and announces success toast
    const refreshedReport = makeReport({ xlm_migratable_stroops: "40000000" });
    await act(async () => {
      refreshWalletDeferred.resolve();
      reauditDeferred.resolve(refreshedReport);
      await refreshPromise;
    });
    expect(hook.current.transferState).toBe("ready");
    expect(hook.current.isRefreshing).toBe(false);
    expect(hook.current.report?.xlm_migratable_stroops).toBe("40000000");
    expect(hook.current.migrationUnitsInput).toBe("4");
    expect(announceNotice).toHaveBeenCalledWith("success", "Balances refreshed.", {
      durationMs: 2400,
    });
  });

  it("transitions to xdr-error on loadStellarXdr failure and recovers via retryXdr", async () => {
    const retryDeferred = createDeferred<PlatformStellarXdr>();
    const loadStellarXdr = vi
      .fn()
      .mockRejectedValueOnce(new Error("Chunk load failed"))
      .mockReturnValueOnce(retryDeferred.promise);

    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeReport()) },
        loadStellarXdr,
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      },
    });

    const hook = mountHook({
      initialQueryG: "",
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    });

    await act(async () => {
      await hook.current.runAudit(MOCK_RELAYER_ADDRESS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.transferState).toBe("xdr-error");
    expect(hook.current.xdrError).toBe("Chunk load failed");
    expect(loadStellarXdr).toHaveBeenCalledTimes(1);

    // Retry re-triggers loadStellarXdr and transitions xdr-error -> loading-xdr -> ready
    await act(async () => {
      hook.current.retryXdr();
      await Promise.resolve();
    });
    expect(hook.current.transferState).toBe("loading-xdr");
    expect(hook.current.xdrError).toBeNull();
    expect(loadStellarXdr).toHaveBeenCalledTimes(2);

    await act(async () => {
      retryDeferred.resolve(makeXdrMod());
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.transferState).toBe("ready");
    expect(hook.current.migrationPlan).not.toBeNull();
  });

  it("transitions to xdr-error on buildClassicMigrationXdrAndCli error and recovers via retryXdr", async () => {
    const throwingMod = makeXdrMod(() => {
      throw new Error("Invalid Soroban SAC address");
    });
    const workingMod = makeXdrMod();
    const loadStellarXdr = vi
      .fn()
      .mockResolvedValueOnce(throwingMod)
      .mockResolvedValueOnce(workingMod);

    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeReport()) },
        loadStellarXdr,
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      },
    });

    const hook = mountHook({
      initialQueryG: "",
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    });

    await act(async () => {
      await hook.current.runAudit(MOCK_RELAYER_ADDRESS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.transferState).toBe("xdr-error");
    expect(hook.current.xdrError).toBe("Invalid Soroban SAC address");
    expect(hook.current.migrationPlan).toBeNull();

    await act(async () => {
      hook.current.retryXdr();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadStellarXdr).toHaveBeenCalledTimes(2);
    expect(hook.current.transferState).toBe("ready");
    expect(hook.current.xdrError).toBeNull();
    expect(hook.current.migrationPlan).not.toBeNull();
  });

  it("sets auditLoading immediately for ?g= audits and aborts cleanly on query change and unmount", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const auditDeferred1 = createDeferred<ClassicAuditReport>();
    const auditDeferred2 = createDeferred<ClassicAuditReport>();
    const auditClassicAccount = vi.fn((_g: string, signal?: AbortSignal) => {
      signals.push(signal);
      return signals.length === 1 ? auditDeferred1.promise : auditDeferred2.promise;
    });
    const announceNotice = vi.fn();

    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount },
        loadStellarXdr: vi.fn(async () => makeXdrMod()),
      },
    });

    const baseOptions: UseMigrationTransferStateOptions = {
      initialQueryG: MOCK_RELAYER_ADDRESS,
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState: vi.fn(async () => {}),
      announceNotice,
    };

    const hook = mountHook(baseOptions);

    // Loading state is active immediately while ?g= fetch is pending
    expect(hook.current.auditLoading).toBe(true);
    expect(auditClassicAccount).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Switching ?g= aborts the first request and keeps auditLoading active
    const secondG = adapter.services.stroops.USDC_ISSUER_TESTNET;
    await hook.rerender({ ...baseOptions, initialQueryG: secondG });
    expect(signals[0]?.aborted).toBe(true);
    expect(auditClassicAccount).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(hook.current.auditLoading).toBe(true);

    // Resolving second request clears auditLoading
    await act(async () => {
      auditDeferred2.resolve(makeReport({ g_address: secondG }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.auditLoading).toBe(false);
    expect(hook.current.report?.g_address).toBe(secondG);
    expect(announceNotice).not.toHaveBeenCalled();
  });

  it("ignores selecting zero-balance tokens and keeps transferState idle when amount is invalid", async () => {
    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeReport()) },
        loadStellarXdr: vi.fn(async () => makeXdrMod()),
      },
    });

    const hook = mountHook({
      initialQueryG: "",
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    });

    await act(async () => {
      await hook.current.runAudit(MOCK_RELAYER_ADDRESS);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.selectedAssetCode).toBe("XLM");
    expect(hook.current.transferState).toBe("ready");

    // Attempting to select zero-balance FROZEN token is ignored
    await act(async () => {
      hook.current.selectAsset(FROZEN_SAC, "0");
    });
    expect(hook.current.selectedAssetCode).toBe("XLM");

    // Selecting positive-balance USDC succeeds
    await act(async () => {
      hook.current.selectAsset(USDC_SAC, "50000000");
    });
    expect(hook.current.selectedAssetCode).toBe("USDC");
    expect(hook.current.migrationUnitsInput).toBe("5");
    expect(hook.current.transferState).toBe("ready");

    // Clearing amount moves transferState back to idle
    await act(async () => {
      hook.current.setMigrationUnitsInput("");
    });
    expect(hook.current.transferState).toBe("idle");
    expect(hook.current.migrationAmountError).toBe("Enter an amount to move.");
  });

  it("announces an error toast and exits refreshing when refreshBalances fails", async () => {
    const announceNotice = vi.fn();
    const adapter = createMockPlatformAdapter({
      services: {
        api: { auditClassicAccount: vi.fn(async () => makeReport()) },
        loadStellarXdr: vi.fn(async () => makeXdrMod()),
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      },
    });

    const hook = mountHook({
      initialQueryG: "",
      identityCAddress: MOCK_C_ADDRESS,
      services: adapter.services,
      refreshWalletState: vi.fn(async () => {
        throw new Error("Relayer timeout");
      }),
      announceNotice,
    });

    await act(async () => {
      await hook.current.runAudit(MOCK_RELAYER_ADDRESS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.transferState).toBe("ready");

    await act(async () => {
      await hook.current.refreshBalances();
    });

    expect(hook.current.isRefreshing).toBe(false);
    expect(hook.current.transferState).toBe("ready");
    expect(announceNotice).toHaveBeenCalledWith("error", "Relayer timeout");
  });
});
