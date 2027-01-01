"use client";

import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlatformServicesAdapter, PlatformStellarXdr } from "../context/platform-adapter";
import type { WalletActionsContextValue } from "../context/wallet-context";
import type { ClassicAuditReport } from "../types";

export type MigrationWizardState = "unfunded" | "locked" | "no-funds" | "editable";

export type MigrationTransferState = "idle" | "loading-xdr" | "xdr-error" | "ready" | "refreshing";

export type MigrationPlan = ReturnType<PlatformStellarXdr["buildClassicMigrationXdrAndCli"]>;

export interface UseMigrationTransferStateOptions {
  initialQueryG: string;
  identityCAddress: string | null | undefined;
  services: PlatformServicesAdapter;
  refreshWalletState: () => Promise<void>;
  announceNotice: WalletActionsContextValue["announceNotice"];
  onReportApplied?: () => void;
}

export interface UseMigrationTransferStateResult {
  auditLoading: boolean;
  report: ClassicAuditReport | null;
  selectedAssetSac: string;
  selectedAssetCode: string;
  selectedMaxStroops: string;
  selectedMaxStroopsBigInt: bigint;
  migrationUnitsInput: string;
  migrationAmountBlurred: boolean;
  migrationAmountStroops: bigint | null;
  migrationAmountError: string | null;
  migrationWizardState: MigrationWizardState | null;
  transferState: MigrationTransferState;
  migrationPlan: MigrationPlan | null;
  xdrError: string | null;
  isRefreshing: boolean;
  stroopsToEditableUnits: (stroops: string) => string;
  runAudit: (targetG: string) => Promise<void>;
  selectAsset: (sacAddress: string, migratableStroops: string) => void;
  setMigrationUnitsInput: (value: string) => void;
  setMigrationAmountBlurred: (blurred: boolean) => void;
  setMaxAmount: () => void;
  retryXdr: () => void;
  refreshBalances: () => Promise<void>;
}

export function parseStroopsSafe(stroops: string | undefined): bigint {
  try {
    return BigInt((stroops ?? "0").trim() || "0");
  } catch {
    return 0n;
  }
}

export function useMigrationTransferState({
  initialQueryG,
  identityCAddress,
  services,
  refreshWalletState,
  announceNotice,
  onReportApplied,
}: UseMigrationTransferStateOptions): UseMigrationTransferStateResult {
  const [manualAuditLoading, setManualAuditLoading] = useState(false);
  const [queryAuditSettledG, setQueryAuditSettledG] = useState<string | null>(null);
  const [report, setReport] = useState<ClassicAuditReport | null>(null);
  const [selectedAssetSac, setSelectedAssetSac] = useState<string>(
    services.stroops.NATIVE_XLM_SAC_TESTNET,
  );
  const [migrationUnitsInput, setMigrationUnitsInput] = useState<string>("");
  const [migrationAmountBlurred, setMigrationAmountBlurred] = useState(false);

  const [stellarXdrMod, setStellarXdrMod] = useState<PlatformStellarXdr | null>(null);
  const [xdrLoadError, setXdrLoadError] = useState<string | null>(null);
  const [xdrRetryCount, setXdrRetryCount] = useState(0);

  const [isRefreshing, setIsRefreshing] = useState(false);

  const activeAuditControllerRef = useRef<AbortController | null>(null);
  const activeRefreshControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onReportAppliedRef = useRef(onReportApplied);

  const cleanQueryG = initialQueryG.trim();
  const hasValidQueryG = cleanQueryG.length > 0 && services.stroops.isValidGAddress(cleanQueryG);
  const queryAuditLoading = hasValidQueryG && queryAuditSettledG !== cleanQueryG;
  const auditLoading = manualAuditLoading || queryAuditLoading;

  useEffect(() => {
    onReportAppliedRef.current = onReportApplied;
  }, [onReportApplied]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAuditControllerRef.current?.abort();
      activeAuditControllerRef.current = null;
      activeRefreshControllerRef.current?.abort();
      activeRefreshControllerRef.current = null;
    };
  }, []);

  const stroopsToEditableUnits = useCallback(
    (stroops: string): string => {
      try {
        if (BigInt(stroops || "0") <= 0n) return "0";
        return services.stroops.formatStroopsExact(stroops);
      } catch {
        return "0";
      }
    },
    [services.stroops],
  );

  const applyAuditReport = useCallback(
    (res: ClassicAuditReport, options?: { preserveSelectedSac?: string }) => {
      setReport(res);
      onReportAppliedRef.current?.();
      setMigrationAmountBlurred(false);

      const preservedSac = options?.preserveSelectedSac;
      if (preservedSac) {
        const preservedStroops =
          preservedSac === services.stroops.NATIVE_XLM_SAC_TESTNET
            ? res.xlm_migratable_stroops
            : res.assets.find((asset) => asset.sac_address === preservedSac)?.migratable_stroops;
        if (preservedStroops && parseStroopsSafe(preservedStroops) > 0n) {
          setSelectedAssetSac(preservedSac);
          setMigrationUnitsInput(stroopsToEditableUnits(preservedStroops));
          return;
        }
      }

      const xlmMigratable = parseStroopsSafe(res.xlm_migratable_stroops);
      if (xlmMigratable > 0n) {
        setSelectedAssetSac(services.stroops.NATIVE_XLM_SAC_TESTNET);
        setMigrationUnitsInput(stroopsToEditableUnits(res.xlm_migratable_stroops));
        return;
      }
      const firstMigratableAsset = res.assets.find(
        (asset) => parseStroopsSafe(asset.migratable_stroops) > 0n,
      );
      if (firstMigratableAsset) {
        setSelectedAssetSac(firstMigratableAsset.sac_address);
        setMigrationUnitsInput(stroopsToEditableUnits(firstMigratableAsset.migratable_stroops));
        return;
      }
      setSelectedAssetSac(services.stroops.NATIVE_XLM_SAC_TESTNET);
      setMigrationUnitsInput(stroopsToEditableUnits(res.xlm_migratable_stroops));
    },
    [services.stroops.NATIVE_XLM_SAC_TESTNET, stroopsToEditableUnits],
  );

  const runAudit = useCallback(
    async (targetG: string) => {
      const clean = targetG.trim();
      activeAuditControllerRef.current?.abort();
      const controller = new AbortController();
      activeAuditControllerRef.current = controller;
      if (hasValidQueryG) {
        setQueryAuditSettledG(cleanQueryG);
      }
      setManualAuditLoading(true);
      try {
        const res = await services.api.auditClassicAccount(clean, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        applyAuditReport(res);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || !mountedRef.current) return;
        announceNotice("error", services.formatActionableError(err));
      } finally {
        if (activeAuditControllerRef.current === controller) {
          activeAuditControllerRef.current = null;
          if (mountedRef.current) {
            setManualAuditLoading(false);
          }
        }
      }
    },
    [announceNotice, applyAuditReport, cleanQueryG, hasValidQueryG, services],
  );

  useEffect(() => {
    if (!hasValidQueryG) return;

    activeAuditControllerRef.current?.abort();
    const controller = new AbortController();
    activeAuditControllerRef.current = controller;

    void services.api
      .auditClassicAccount(cleanQueryG, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        applyAuditReport(res);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err) || !mountedRef.current) return;
        announceNotice("error", services.formatActionableError(err));
      })
      .finally(() => {
        if (activeAuditControllerRef.current === controller) {
          activeAuditControllerRef.current = null;
          if (mountedRef.current) {
            setQueryAuditSettledG(cleanQueryG);
          }
        }
      });

    return () => {
      controller.abort();
      if (activeAuditControllerRef.current === controller) {
        activeAuditControllerRef.current = null;
      }
    };
  }, [announceNotice, applyAuditReport, cleanQueryG, hasValidQueryG, services]);

  const isXdrLoading = report !== null && stellarXdrMod === null && xdrLoadError === null;

  useEffect(() => {
    if (!report || stellarXdrMod || xdrLoadError !== null) return;
    let active = true;
    void services
      .loadStellarXdr()
      .then((mod) => {
        if (!active || !mountedRef.current) return;
        setStellarXdrMod(mod);
        setXdrLoadError(null);
      })
      .catch((err) => {
        if (!active || !mountedRef.current) return;
        const message =
          services.formatActionableError(err) ||
          "Could not load the transaction builder. Please try again.";
        setXdrLoadError(message);
      });

    return () => {
      active = false;
    };
  }, [report, services, stellarXdrMod, xdrLoadError, xdrRetryCount]);

  const retryXdr = useCallback(() => {
    if (isXdrLoading) return;
    setStellarXdrMod(null);
    setXdrLoadError(null);
    setXdrRetryCount((count) => count + 1);
  }, [isXdrLoading]);

  const selectedMaxStroops = useMemo(() => {
    if (!report) return "0";
    if (selectedAssetSac === services.stroops.NATIVE_XLM_SAC_TESTNET) {
      return report.xlm_migratable_stroops;
    }
    return report.assets.find((a) => a.sac_address === selectedAssetSac)?.migratable_stroops ?? "0";
  }, [report, selectedAssetSac, services.stroops.NATIVE_XLM_SAC_TESTNET]);

  const selectedMaxStroopsBigInt = useMemo(
    () => parseStroopsSafe(selectedMaxStroops),
    [selectedMaxStroops],
  );

  const selectedAssetCode = useMemo(() => {
    if (!report || selectedAssetSac === services.stroops.NATIVE_XLM_SAC_TESTNET) {
      return "XLM";
    }
    return report.assets.find((a) => a.sac_address === selectedAssetSac)?.code ?? "tokens";
  }, [report, selectedAssetSac, services.stroops.NATIVE_XLM_SAC_TESTNET]);

  const hasAnyMigratableFunds = useMemo(() => {
    if (!report) return false;
    if (parseStroopsSafe(report.xlm_migratable_stroops) > 0n) return true;
    return report.assets.some((asset) => parseStroopsSafe(asset.migratable_stroops) > 0n);
  }, [report]);

  const migrationWizardState: MigrationWizardState | null = useMemo(() => {
    if (!report) return null;
    if (report.exposure_tier === "UNFUNDED") return "unfunded";
    if (report.exposure_tier === "LOCKED_ISSUER_OR_CONTRACT_MANAGED") return "locked";
    if (!hasAnyMigratableFunds) return "no-funds";
    return "editable";
  }, [hasAnyMigratableFunds, report]);

  const { migrationAmountStroops, migrationAmountError } = useMemo(() => {
    if (!report) {
      return {
        migrationAmountStroops: null as bigint | null,
        migrationAmountError: null as string | null,
      };
    }
    const trimmed = migrationUnitsInput.trim();
    if (!trimmed) {
      return { migrationAmountStroops: null, migrationAmountError: "Enter an amount to move." };
    }
    let amt: bigint;
    try {
      amt = services.stroops.parseUserAmountToStroops(trimmed);
    } catch (err) {
      return {
        migrationAmountStroops: null,
        migrationAmountError: services.formatActionableError(err),
      };
    }
    const maxStroops = parseStroopsSafe(selectedMaxStroops);
    if (amt > maxStroops) {
      return {
        migrationAmountStroops: null,
        migrationAmountError:
          maxStroops <= 0n
            ? `No migratable ${selectedAssetCode} balance is available on this account.`
            : `Amount exceeds the migratable balance of ${services.stroops.formatFriendlyAmount(selectedMaxStroops)} ${selectedAssetCode}.`,
      };
    }
    return { migrationAmountStroops: amt, migrationAmountError: null };
  }, [migrationUnitsInput, report, selectedAssetCode, selectedMaxStroops, services]);

  const { migrationPlan, xdrBuildError } = useMemo(() => {
    if (
      !report ||
      migrationWizardState !== "editable" ||
      !identityCAddress ||
      !stellarXdrMod ||
      migrationAmountStroops === null ||
      selectedMaxStroopsBigInt <= 0n
    ) {
      return { migrationPlan: null as MigrationPlan | null, xdrBuildError: null as string | null };
    }
    try {
      const plan = stellarXdrMod.buildClassicMigrationXdrAndCli({
        fromGAddress: report.g_address,
        toCAddress: identityCAddress,
        sacAddress: selectedAssetSac,
        amountStroops: migrationAmountStroops,
        networkPassphrase: services.stroops.STELLAR_TESTNET_PASSPHRASE,
      });
      return { migrationPlan: plan, xdrBuildError: null };
    } catch (err) {
      const message =
        services.formatActionableError(err) ||
        "Could not prepare the unsigned transfer. Please try again.";
      return { migrationPlan: null, xdrBuildError: message };
    }
  }, [
    identityCAddress,
    migrationAmountStroops,
    migrationWizardState,
    report,
    selectedAssetSac,
    selectedMaxStroopsBigInt,
    services,
    stellarXdrMod,
  ]);

  const xdrError = xdrLoadError ?? xdrBuildError;

  const transferState: MigrationTransferState = useMemo(() => {
    if (isRefreshing) return "refreshing";
    if (
      !report ||
      migrationWizardState !== "editable" ||
      !identityCAddress ||
      selectedMaxStroopsBigInt <= 0n ||
      migrationAmountError !== null
    ) {
      return "idle";
    }
    if (xdrError !== null) return "xdr-error";
    if (migrationPlan !== null) return "ready";
    return "loading-xdr";
  }, [
    identityCAddress,
    isRefreshing,
    migrationAmountError,
    migrationPlan,
    migrationWizardState,
    report,
    selectedMaxStroopsBigInt,
    xdrError,
  ]);

  const selectAsset = useCallback(
    (sacAddress: string, migratableStroops: string) => {
      if (parseStroopsSafe(migratableStroops) <= 0n) return;
      setSelectedAssetSac(sacAddress);
      setMigrationUnitsInput(stroopsToEditableUnits(migratableStroops));
      setMigrationAmountBlurred(false);
    },
    [stroopsToEditableUnits],
  );

  const setMaxAmount = useCallback(() => {
    if (selectedMaxStroopsBigInt <= 0n) return;
    setMigrationUnitsInput(stroopsToEditableUnits(selectedMaxStroops));
    setMigrationAmountBlurred(false);
  }, [selectedMaxStroops, selectedMaxStroopsBigInt, stroopsToEditableUnits]);

  const refreshBalances = useCallback(async () => {
    if (isRefreshing || !report) return;
    activeRefreshControllerRef.current?.abort();
    const controller = new AbortController();
    activeRefreshControllerRef.current = controller;
    setIsRefreshing(true);

    try {
      const [, refreshedReport] = await Promise.all([
        refreshWalletState(),
        services.api.auditClassicAccount(report.g_address, controller.signal),
      ]);
      if (controller.signal.aborted || !mountedRef.current) return;
      applyAuditReport(refreshedReport, { preserveSelectedSac: selectedAssetSac });
      announceNotice("success", "Balances refreshed.", { durationMs: 2400 });
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || !mountedRef.current) return;
      announceNotice("error", services.formatActionableError(err));
    } finally {
      if (activeRefreshControllerRef.current === controller) {
        activeRefreshControllerRef.current = null;
        if (mountedRef.current) {
          setIsRefreshing(false);
        }
      }
    }
  }, [
    announceNotice,
    applyAuditReport,
    isRefreshing,
    refreshWalletState,
    report,
    selectedAssetSac,
    services,
  ]);

  return {
    auditLoading,
    report,
    selectedAssetSac,
    selectedAssetCode,
    selectedMaxStroops,
    selectedMaxStroopsBigInt,
    migrationUnitsInput,
    migrationAmountBlurred,
    migrationAmountStroops,
    migrationAmountError,
    migrationWizardState,
    transferState,
    migrationPlan,
    xdrError,
    isRefreshing,
    stroopsToEditableUnits,
    runAudit,
    selectAsset,
    setMigrationUnitsInput,
    setMigrationAmountBlurred,
    setMaxAmount,
    retryXdr,
    refreshBalances,
  };
}
