import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  LogOut,
  Moon,
  MoreHorizontal,
  RefreshCw,
  Sun,
  Wallet,
  X,
} from "lucide-react";
import {
  AccessibleDialog,
  BrandLogoPicture,
  CompactTextButton,
  CompactTextLink,
  CopyButton,
  NON_PROSE_INPUT_PROPS,
  SegmentedControl,
  SkipLink,
  StatusMessage,
  TestnetBadge,
  bindPopoverFallbackPositioning,
  fluidButtonClassName,
  getToggleButtonProps,
  getToggleGroupProps,
  hideNativePopover,
  restoreFocus,
  useFocusTransition,
} from "@turq/wallet-ui/primitives";
import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import { createLatestRequestController } from "@turq/wallet-core/wallet-refresh";
import { useTurqTheme } from "@turq/wallet-ui/theme-toggle";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  DEFAULT_PULSE_CONTRACT_ID,
  DOCS_URL,
  EXTENSION_DOWNLOAD_URL,
  LANDING_URL,
  SUPPORT_EMAIL,
  VAULT_ASSETS,
  getWebWalletUrl,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "./lib/constants";
import {
  formatBalanceDisplay,
  formatStroopsExact,
  parseUnits7ToStroops,
  truncateAddress,
} from "./lib/format";
import {
  formatBalanceError,
  formatConnectError,
  formatHealthError,
  formatTransactionError,
} from "./lib/pulse-errors";
import { fetchPulseHealth, type PulseHealthInfo } from "./lib/pulse-health";
import {
  connectWallet,
  isExtensionInstalled,
  signPulseTransaction,
  waitForExtensionProvider,
  type WalletConnectionMode,
} from "./lib/turq-wallet-client";
import { getBalanceDisplayMode, usePulseState } from "./lib/use-pulse-state";

const loadPulseChain = () => import("./lib/pulse-chain");

export default function App() {
  const { theme, toggleTheme } = useTurqTheme({
    storageKey: "turq_pulse_theme",
    changeEvent: "turq-pulse-theme-change",
  });
  const [state, dispatch] = usePulseState(isExtensionInstalled);
  const {
    health,
    healthError,
    extensionReady,
    account,
    walletMode,
    connectBusyMode,
    connectMenuOpen,
    vaultAsset,
    vaultAction,
    amountInput,
    balanceStatus,
    balances,
    balanceError,
    txStep,
    txCompletionMessage,
    connectError,
    actionError,
    amountError,
    receipts,
  } = state;
  const connectMenuBaseId = useId();
  const connectTriggerId = `${connectMenuBaseId}-trigger`;
  const connectPopoverId = `${connectMenuBaseId}-popover`;
  const connectDialogTitleId = `${connectMenuBaseId}-dialog-title`;
  const connectDialogDescId = `${connectMenuBaseId}-dialog-desc`;
  const connectTriggerRef = useRef<HTMLButtonElement>(null);
  const bottomConnectBtnRef = useRef<HTMLButtonElement>(null);
  const connectPopoverRef = useRef<HTMLDivElement>(null);
  const connectDialogPrimaryOptionRef = useRef<HTMLButtonElement>(null);
  const connectInvokerRef = useRef<HTMLElement | null>(null);
  const restoreFocusAfterConnectRef = useRef<HTMLElement | null>(null);
  const restoreFocusAfterConnectErrorRef = useRef<HTMLElement | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const accountMenuBaseId = useId();
  const accountTriggerId = `${accountMenuBaseId}-trigger`;
  const accountPopoverId = `${accountMenuBaseId}-popover`;
  const accountTriggerRef = useRef<HTMLButtonElement>(null);
  const accountPopoverRef = useRef<HTMLDivElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [balanceController] = useState(() => createLatestRequestController());
  const isDisconnected = !account;
  const { arm: armDisconnectFocus } = useFocusTransition({
    transitionKey: isDisconnected,
    requireArmed: true,
    enabled: isDisconnected,
    resolveTarget: () => connectTriggerRef.current,
  });
  const { arm: armSwitchToDepositFocus } = useFocusTransition({
    transitionKey: vaultAction,
    requireArmed: true,
    enabled: vaultAction === "deposit",
    resolveTarget: () => {
      const input = amountInputRef.current;
      if (input && !input.disabled) {
        return input;
      }
      return typeof document !== "undefined"
        ? document.querySelector<HTMLElement>('[data-testid="pulse-action-deposit"]')
        : null;
    },
  });

  useEffect(() => {
    if (!isDisconnected) {
      const target = restoreFocusAfterConnectRef.current;
      restoreFocusAfterConnectRef.current = null;
      if (target && typeof document !== "undefined") {
        const active = document.activeElement;
        if (!active || active === document.body || active === document.documentElement) {
          restoreFocus(target, document);
        }
      }
      return;
    }
    const popover = connectPopoverRef.current;
    const trigger = connectTriggerRef.current;
    if (!popover || !trigger) return;
    return bindPopoverFallbackPositioning({
      popover,
      trigger,
      onOpenChange: (open) => {
        dispatch({ type: "CONNECT_MENU_OPEN_SET", open });
        if (!open) {
          connectInvokerRef.current = null;
        }
      },
      getRestoreFocusTarget: () => connectInvokerRef.current,
    });
  }, [dispatch, isDisconnected]);

  useEffect(() => {
    if (isDisconnected) return;
    const popover = accountPopoverRef.current;
    const trigger = accountTriggerRef.current;
    if (!popover || !trigger) return;
    return bindPopoverFallbackPositioning({
      popover,
      trigger,
      onOpenChange: setAccountMenuOpen,
      getRestoreFocusTarget: () => accountTriggerRef.current,
    });
  }, [isDisconnected]);

  const closeAccountMenu = useCallback((options?: { restoreFocus?: boolean }) => {
    hideNativePopover(
      accountPopoverRef.current,
      options?.restoreFocus ? accountTriggerRef.current : null,
    );
  }, []);

  const closeConnectMenu = useCallback((options?: { restoreFocus?: boolean }) => {
    const restoreTarget = options?.restoreFocus
      ? (connectInvokerRef.current ?? connectTriggerRef.current)
      : null;
    connectInvokerRef.current = null;
    hideNativePopover(connectPopoverRef.current, restoreTarget);
  }, []);

  const openConnectDialog = useCallback(() => {
    if (connectBusyMode !== null) return;
    closeConnectMenu({ restoreFocus: false });
    setConnectDialogOpen(true);
  }, [closeConnectMenu, connectBusyMode]);

  const closeConnectDialog = useCallback(() => {
    if (connectBusyMode !== null) return;
    setConnectDialogOpen(false);
  }, [connectBusyMode]);

  const balanceDisplayMode = getBalanceDisplayMode(state);
  const refreshing = balanceStatus === "loading";
  const connectBusy = connectBusyMode !== null;

  useEffect(() => {
    if (connectBusy) return;
    const target = restoreFocusAfterConnectErrorRef.current;
    if (!target) return;
    restoreFocusAfterConnectErrorRef.current = null;
    if (typeof document !== "undefined") {
      restoreFocus(target, document);
    }
  }, [connectBusy]);
  const walletOptions: readonly WalletConnectionMode[] = extensionReady
    ? ["extension", "web"]
    : ["web", "extension"];
  const hasCardTransactionStatus = Boolean(txStep || txCompletionMessage || actionError);

  const actionErrorId = useId();
  const amountErrorId = useId();
  const xlmAssetButtonRef = useRef<HTMLButtonElement>(null);
  const usdcAssetButtonRef = useRef<HTMLButtonElement>(null);

  const pulseContractId = health?.pulseContractId || DEFAULT_PULSE_CONTRACT_ID;

  const loadHealth = useCallback(
    async (options?: { signal?: AbortSignal }) => {
      if (options?.signal?.aborted) return null;
      dispatch({ type: "HEALTH_LOAD_START" });
      try {
        const info = await fetchPulseHealth(
          options?.signal ? { signal: options.signal } : undefined,
        );
        if (options?.signal?.aborted) return null;
        dispatch({ type: "HEALTH_LOAD_SUCCESS", health: info });
        return info;
      } catch (err) {
        if (options?.signal?.aborted || isAbortError(err)) return null;
        dispatch({ type: "HEALTH_LOAD_ERROR", error: formatHealthError(err) });
        return null;
      }
    },
    [dispatch],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchPulseHealth({ signal: controller.signal, priority: "low" })
      .then((info) => {
        if (controller.signal.aborted) return;
        dispatch({ type: "HEALTH_LOAD_SUCCESS", health: info });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        dispatch({ type: "HEALTH_LOAD_ERROR", error: formatHealthError(err) });
      });
    return () => {
      controller.abort();
    };
  }, [dispatch]);

  useEffect(() => {
    let active = true;
    void waitForExtensionProvider(1600).then(async (found) => {
      if (!active) return;
      dispatch({ type: "EXTENSION_READY_SET", ready: found });
      if (found && window.turq) {
        try {
          const existing = await window.turq.getAccount();
          if (active && existing?.cAddress) {
            dispatch({ type: "ACCOUNT_HYDRATED", account: existing, mode: "extension" });
          }
        } catch {
          // Not connected yet
        }
      }
    });

    const onAccountsChanged = (payload: unknown) => {
      const obj = payload as { cAddress?: string } | null;
      if (!obj?.cAddress) {
        dispatch({ type: "DISCONNECT" });
      } else {
        dispatch({ type: "ACCOUNT_CHANGED", cAddress: obj.cAddress });
      }
    };
    const onDisconnect = () => {
      dispatch({ type: "DISCONNECT" });
    };

    const attach = () => {
      window.turq?.on("accountsChanged", onAccountsChanged);
      window.turq?.on("disconnect", onDisconnect);
    };
    attach();
    window.addEventListener("turq#initialized", attach);
    return () => {
      active = false;
      window.removeEventListener("turq#initialized", attach);
      window.turq?.off("accountsChanged", onAccountsChanged);
      window.turq?.off("disconnect", onDisconnect);
    };
  }, [dispatch]);

  const refreshBalances = useCallback(
    async (cAddress?: string, infoOverride?: PulseHealthInfo | null) => {
      const targetAddr = cAddress ?? account?.cAddress;
      if (!targetAddr) return;
      const req = balanceController.start();
      try {
        const activeHealth = infoOverride ?? health ?? (await loadHealth({ signal: req.signal }));
        if (!activeHealth || !req.isCurrent()) return;
        dispatch({ type: "BALANCE_LOAD_START" });
        const { fetchAllBalances } = await loadPulseChain();
        if (!req.isCurrent()) return;
        const nextBalances = await fetchAllBalances({
          userCAddress: targetAddr,
          pulseContractId: activeHealth.pulseContractId,
          relayerAddress: activeHealth.relayerAddress,
          signal: req.signal,
        });
        if (!req.isCurrent()) return;
        dispatch({ type: "BALANCE_LOAD_SUCCESS", balances: nextBalances });
      } catch (err) {
        if (!req.isCurrent() || isAbortError(err)) return;
        dispatch({ type: "BALANCE_LOAD_ERROR", error: formatBalanceError(err) });
      } finally {
        req.finish();
      }
    },
    [account?.cAddress, balanceController, dispatch, health, loadHealth],
  );

  useEffect(() => {
    const cAddress = account?.cAddress;
    if (!cAddress || !health) {
      balanceController.cancel();
      return;
    }
    void refreshBalances(cAddress, health);
    return () => {
      balanceController.cancel();
    };
  }, [account?.cAddress, balanceController, health, refreshBalances]);

  const handleConnect = async (mode: WalletConnectionMode) => {
    const wasDialogOpen = connectDialogOpen;
    dispatch({ type: "CONNECT_START", mode });
    try {
      const connected = await connectWallet(mode);
      if (wasDialogOpen) {
        restoreFocusAfterConnectRef.current = amountInputRef.current;
        setConnectDialogOpen(false);
      } else {
        restoreFocusAfterConnectRef.current =
          connectInvokerRef.current ?? connectTriggerRef.current;
        closeConnectMenu({ restoreFocus: true });
      }
      dispatch({ type: "CONNECT_SUCCESS", account: connected, mode });
      if (!health) {
        await loadHealth();
      }
    } catch (err) {
      if (wasDialogOpen) {
        setConnectDialogOpen(false);
      } else {
        restoreFocusAfterConnectErrorRef.current =
          connectInvokerRef.current ?? connectTriggerRef.current;
        closeConnectMenu({ restoreFocus: false });
      }
      dispatch({
        type: "CONNECT_ERROR",
        error: formatConnectError(err),
        source: wasDialogOpen ? "dialog" : "header",
      });
    }
  };

  const handleDisconnect = async () => {
    balanceController.cancel();
    armDisconnectFocus();
    if (walletMode === "extension" && window.turq) {
      await window.turq.disconnect().catch(() => {});
    }
    dispatch({ type: "DISCONNECT" });
  };

  const activeAsset = VAULT_ASSETS[vaultAsset];
  const activeWalletStroops = balances
    ? vaultAsset === "xlm"
      ? balances.walletXlmStroops
      : balances.walletUsdcStroops
    : null;
  const activeVaultStroops = balances
    ? vaultAsset === "xlm"
      ? balances.vaultXlmStroops
      : balances.vaultUsdcStroops
    : null;
  const maxForAction = vaultAction === "deposit" ? activeWalletStroops : activeVaultStroops;

  const handlePreset = (pct: number) => {
    if (balanceDisplayMode !== "ready" || maxForAction === null || maxForAction <= 0n) return;
    const part = (maxForAction * BigInt(pct)) / 100n;
    dispatch({
      type: "AMOUNT_INPUT_CHANGE",
      value: part > 0n ? formatStroopsExact(part) : "0",
    });
  };

  const handleVaultSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!account || !walletMode) {
      openConnectDialog();
      return;
    }
    dispatch({ type: "AMOUNT_ERROR_SET", error: null });
    dispatch({ type: "ACTION_ERROR_SET", error: null });
    dispatch({ type: "TX_COMPLETION_DISMISS" });
    let stroops: bigint;
    try {
      stroops = parseUnits7ToStroops(amountInput);
    } catch (err) {
      dispatch({
        type: "AMOUNT_ERROR_SET",
        error: err instanceof Error ? err.message : "Invalid amount.",
      });
      amountInputRef.current?.focus();
      return;
    }
    if (activeVaultStroops !== null && vaultAction === "withdraw" && stroops > activeVaultStroops) {
      dispatch({
        type: "AMOUNT_ERROR_SET",
        error: `Amount exceeds your ${activeAsset.symbol} vault balance.`,
      });
      amountInputRef.current?.focus();
      return;
    }
    if (
      activeWalletStroops !== null &&
      vaultAction === "deposit" &&
      stroops > activeWalletStroops
    ) {
      dispatch({
        type: "AMOUNT_ERROR_SET",
        error: `Amount exceeds your available wallet ${activeAsset.symbol} balance.`,
      });
      amountInputRef.current?.focus();
      return;
    }

    try {
      const info = health ?? (await loadHealth());
      if (!info) {
        throw new Error("Turq relayer is unavailable right now.");
      }

      const verb = vaultAction === "deposit" ? "Deposit" : "Withdraw";
      const prep = vaultAction === "deposit" ? "into" : "from";
      const summary = `${verb} ${formatBalanceDisplay(stroops)} ${activeAsset.symbol} ${prep} TurqPulse vault`;

      dispatch({ type: "TX_START", step: "Preparing transaction on Stellar Testnet…" });
      const { buildSimulatedCallXdr, buildVaultArgs, submitSponsoredTx } = await loadPulseChain();
      const unsignedXdr = await buildSimulatedCallXdr({
        relayerAddress: info.relayerAddress,
        pulseContractId: info.pulseContractId,
        method: vaultAction,
        args: buildVaultArgs({
          userCAddress: account.cAddress,
          tokenSac: activeAsset.sacAddress,
          amountStroops: stroops,
        }),
      });

      dispatch({
        type: "TX_STEP_SET",
        step:
          walletMode === "extension"
            ? "Approve and sign in the Turq Wallet extension…"
            : "Approve and sign in the Turq Web Wallet window…",
      });
      const signed = await signPulseTransaction({
        mode: walletMode,
        unsignedXdr,
        summary,
      });

      dispatch({ type: "TX_STEP_SET", step: "Submitting to Stellar Testnet…" });
      const result = await submitSponsoredTx(signed.signedXdr);

      dispatch({
        type: "TX_SUCCESS",
        receipt: {
          id: result.txHash,
          label: summary,
          txHash: result.txHash,
          explorerUrl: result.explorerUrl || stellarExpertTxUrl(result.txHash),
        },
        completionMessage: `Transaction confirmed: ${summary}.`,
      });
      await refreshBalances(account.cAddress, info);
    } catch (err) {
      dispatch({ type: "TX_ERROR", error: formatTransactionError(err) });
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-ink">
      <SkipLink label="Skip to main content" />
      <header className="@container/pulse-header sticky top-0 z-30 border-b border-hairline bg-surface">
        <div className="mx-auto flex min-h-16 max-w-[820px] flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2 @sm/pulse-header:gap-3 sm:px-6">
          <div className="flex shrink-0 items-center gap-2 @sm/pulse-header:gap-2.5">
            <BrandLogoPicture
              src={theme === "dark" ? "/brand/dark-mode-logo.png" : "/brand/light-mode-logo.png"}
              alt=""
              width={28}
              height={28}
              fetchPriority="high"
              pictureClassName="shrink-0"
              className="h-7 w-7 shrink-0 object-contain"
            />
            <span className="whitespace-nowrap text-sm font-semibold text-ink">TurqPulse</span>
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 @sm/pulse-header:gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:text-ink"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            {account ? (
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 @sm/pulse-header:gap-1.5">
                <CopyButton
                  text={account.cAddress}
                  resetMs={1600}
                  data-testid="pulse-connected-address"
                  leadingContent={
                    <span
                      className="turq-status-dot-accent h-2 w-2 rounded-full bg-accent"
                      aria-hidden="true"
                    />
                  }
                  label={truncateAddress(account.cAddress, 4, 4)}
                  copiedLabel={truncateAddress(account.cAddress, 4, 4)}
                  labelTranslate="no"
                  errorLabel="Copy failed"
                  srOnlyLabel=" Copy connected wallet address"
                  iconPosition="end"
                  iconClassName="h-3.5 w-3.5"
                  idleIconClassName="text-muted"
                  copiedIconClassName="text-success"
                  errorIconClassName="text-danger"
                  errorClassName="border-danger/60 text-danger"
                  liveStatus={{
                    copiedMessage: "Connected wallet address copied",
                    errorMessage: "Could not copy connected wallet address. Copy it manually.",
                    testId: "pulse-copy-status",
                  }}
                  className={fluidButtonClassName(
                    "md",
                    "shrink-0 whitespace-nowrap gap-1.5 rounded-full border border-hairline bg-well px-2.5 font-mono text-xs text-ink transition-colors hover:bg-container-high @sm/pulse-header:px-3",
                  )}
                />
                <div className="hidden items-center gap-1.5 @md/pulse-header:flex">
                  <a
                    href={stellarExpertContractUrl(account.cAddress)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="View account on StellarExpert"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:text-ink"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleDisconnect()}
                    aria-label="Disconnect wallet"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:bg-danger-container hover:text-on-danger-container"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex items-center @md/pulse-header:hidden">
                  <button
                    ref={accountTriggerRef}
                    id={accountTriggerId}
                    type="button"
                    popoverTarget={accountPopoverId}
                    aria-controls={accountPopoverId}
                    aria-expanded={accountMenuOpen}
                    aria-label="Wallet session actions"
                    data-testid="pulse-account-menu-trigger"
                    className="turq-pulse-account-trigger inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-well text-muted transition-colors hover:bg-container-high hover:text-ink"
                  >
                    <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                  </button>

                  <div
                    ref={accountPopoverRef}
                    id={accountPopoverId}
                    popover="auto"
                    role="region"
                    aria-labelledby={accountTriggerId}
                    data-testid="pulse-account-menu-dropdown"
                    className="turq-disclosure-popover turq-pulse-account-popover surface-sheet w-56 max-w-[calc(100dvw-1.5rem)] space-y-1 p-2 text-ink"
                  >
                    <a
                      href={stellarExpertContractUrl(account.cAddress)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => closeAccountMenu({ restoreFocus: true })}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-ink transition-colors hover:bg-well"
                    >
                      <ExternalLink
                        className="h-3.5 w-3.5 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <span>View on StellarExpert</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        closeAccountMenu();
                        void handleDisconnect();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-danger transition-colors hover:bg-danger-container hover:text-on-danger-container"
                    >
                      <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Disconnect wallet</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <button
                  ref={connectTriggerRef}
                  id={connectTriggerId}
                  type="button"
                  disabled={connectBusy}
                  popoverTarget={connectPopoverId}
                  aria-controls={connectPopoverId}
                  aria-expanded={connectMenuOpen}
                  data-testid="pulse-connect-btn"
                  className={fluidButtonClassName(
                    "md",
                    "turq-pulse-connect-trigger gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-45",
                  )}
                >
                  {connectBusy ? (
                    <>
                      <RefreshCw
                        className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                        aria-hidden="true"
                      />
                      <span>Connecting…</span>
                    </>
                  ) : (
                    <>
                      <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Connect Wallet</span>
                    </>
                  )}
                </button>

                <div
                  ref={connectPopoverRef}
                  id={connectPopoverId}
                  popover="auto"
                  role="region"
                  aria-labelledby={connectTriggerId}
                  data-testid="pulse-connect-dropdown"
                  className="turq-disclosure-popover turq-pulse-connect-popover surface-sheet w-72 max-w-[calc(100dvw-2rem)] space-y-2 p-3 text-ink"
                >
                  {walletOptions.map((mode) =>
                    mode === "extension" ? (
                      <button
                        key="extension"
                        type="button"
                        data-testid="pulse-connect-extension-btn"
                        disabled={connectBusy || !extensionReady}
                        onClick={() => void handleConnect("extension")}
                        className="flex w-full items-center justify-between rounded-2xl bg-well px-3.5 py-2.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                      >
                        <span>Browser Extension</span>
                        <span className="text-caption font-medium text-muted">
                          {connectBusyMode === "extension"
                            ? "Connecting..."
                            : extensionReady
                              ? "Detected"
                              : "Not installed"}
                        </span>
                      </button>
                    ) : (
                      <button
                        key="web"
                        type="button"
                        data-testid="pulse-connect-web-btn"
                        disabled={connectBusy}
                        onClick={() => void handleConnect("web")}
                        className="flex w-full items-center justify-between rounded-2xl bg-well px-3.5 py-2.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                      >
                        <span>Turq Web Wallet</span>
                        <span className="text-caption font-medium text-muted">
                          {connectBusyMode === "web" ? "Connecting..." : "Open in browser"}
                        </span>
                      </button>
                    ),
                  )}
                  {!extensionReady && (
                    <a
                      href={EXTENSION_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => closeConnectMenu({ restoreFocus: true })}
                      className="flex items-center justify-between rounded-xl px-2 py-1.5 text-caption font-medium text-primary hover:underline"
                    >
                      <span>Install Turq Wallet extension</span>
                      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-workspace"
        tabIndex={-1}
        className="mx-auto w-full max-w-[680px] flex-1 space-y-5 px-4 py-8 sm:px-6 sm:py-12"
      >
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-display-md">
            Save XLM and USDC on Stellar Testnet.
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <TestnetBadge tone="accent" data-testid="pulse-testnet-badge" />
            <p className="text-sm text-muted">
              Deposit and withdraw test funds anytime with Turq Wallet.
            </p>
          </div>
        </div>

        <StatusMessage
          politeness="assertive"
          data-testid="pulse-health-error"
          restoreFocusTo={amountInputRef}
          className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
        >
          {healthError ? (
            <>
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <span className="block break-words">{healthError.message}</span>
                  {healthError.technicalDetails ? (
                    <details className="text-caption">
                      <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                        Technical details
                      </summary>
                      <p className="mt-1 break-words font-mono">{healthError.technicalDetails}</p>
                    </details>
                  ) : null}
                </div>
              </div>
              <CompactTextButton
                onClick={() => void loadHealth()}
                className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
              >
                Try again
              </CompactTextButton>
            </>
          ) : null}
        </StatusMessage>

        <StatusMessage
          politeness="assertive"
          data-testid="pulse-connect-error"
          restoreFocusTo={() => connectTriggerRef.current}
          className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
        >
          {connectError ? (
            <>
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <span className="block break-words">{connectError.message}</span>
                  {connectError.technicalDetails ? (
                    <details className="text-caption">
                      <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                        Technical details
                      </summary>
                      <p className="mt-1 break-words font-mono">{connectError.technicalDetails}</p>
                    </details>
                  ) : null}
                </div>
              </div>
              <CompactTextButton
                onClick={() => dispatch({ type: "CONNECT_ERROR_SET", error: null })}
                className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
              >
                Dismiss
              </CompactTextButton>
            </>
          ) : null}
        </StatusMessage>

        <section className="surface-sheet space-y-3 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">Balances</h2>
            <button
              type="button"
              disabled={!account || refreshing}
              onClick={() => void refreshBalances()}
              aria-label="Refresh vault balances"
              className={fluidButtonClassName(
                "sm",
                "gap-1.5 rounded-full bg-well px-3 text-xs font-medium text-ink transition-colors hover:bg-container-high disabled:opacity-45",
              )}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "motion-safe:animate-spin" : ""}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>

          <StatusMessage
            politeness="assertive"
            data-testid="pulse-balance-error"
            restoreFocusTo={() =>
              (vaultAsset === "xlm" ? xlmAssetButtonRef.current : usdcAssetButtonRef.current) ??
              amountInputRef.current
            }
            className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
          >
            {balanceError ? (
              <>
                <div className="flex min-w-0 items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 space-y-1">
                    <span className="block break-words">{balanceError.message}</span>
                    {balanceError.technicalDetails ? (
                      <details className="text-caption">
                        <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                          Technical details
                        </summary>
                        <p className="mt-1 break-words font-mono">
                          {balanceError.technicalDetails}
                        </p>
                      </details>
                    ) : null}
                  </div>
                </div>
                <CompactTextButton
                  onClick={() => void refreshBalances()}
                  className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
                >
                  Try again
                </CompactTextButton>
              </>
            ) : null}
          </StatusMessage>

          <div
            {...getToggleGroupProps("Select vault asset")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {(["xlm", "usdc"] as const).map((key) => {
              const cfg = VAULT_ASSETS[key];
              const vaultBal = balances
                ? key === "xlm"
                  ? balances.vaultXlmStroops
                  : balances.vaultUsdcStroops
                : null;
              const walletBal = balances
                ? key === "xlm"
                  ? balances.walletXlmStroops
                  : balances.walletUsdcStroops
                : null;
              const selected = vaultAsset === key;
              return (
                <button
                  key={key}
                  ref={key === "xlm" ? xlmAssetButtonRef : usdcAssetButtonRef}
                  type="button"
                  {...getToggleButtonProps(selected)}
                  data-testid={`pulse-asset-${key}`}
                  onClick={() => dispatch({ type: "VAULT_ASSET_SELECT", asset: key })}
                  className={`flex flex-col gap-2.5 rounded-2xl border p-4 text-left transition-colors ${
                    selected
                      ? "border-primary bg-secondary-container/40"
                      : "border-hairline bg-well hover:bg-container-high"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{cfg.name}</span>
                    <span className="text-xs font-medium text-muted" translate="no">
                      {cfg.symbol}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-caption text-muted">In vault</span>
                      <span
                        data-testid={`pulse-vault-balance-${key}`}
                        className="font-mono text-lg font-semibold tabular-nums text-ink"
                      >
                        {balanceDisplayMode === "ready" && vaultBal !== null ? (
                          <>
                            {formatBalanceDisplay(vaultBal)}{" "}
                            <span translate="no">{cfg.symbol}</span>
                          </>
                        ) : balanceDisplayMode === "loading" ? (
                          "Loading…"
                        ) : (
                          "—"
                        )}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-caption text-muted">In wallet</span>
                      <span
                        data-testid={`pulse-wallet-balance-${key}`}
                        className="font-mono text-xs tabular-nums text-muted"
                      >
                        {balanceDisplayMode === "ready" && walletBal !== null ? (
                          <>
                            {formatBalanceDisplay(walletBal)}{" "}
                            <span translate="no">{cfg.symbol}</span>
                          </>
                        ) : balanceDisplayMode === "loading" ? (
                          "Loading…"
                        ) : (
                          "—"
                        )}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section data-testid="pulse-vault-card" className="surface-sheet space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              variant="toggle"
              ariaLabel="Vault action"
              itemClassName="px-4 py-1.5 text-xs font-semibold"
              items={[
                {
                  value: "deposit",
                  label: "Deposit",
                  active: vaultAction === "deposit",
                  dataTestId: "pulse-action-deposit",
                  onSelect: () => dispatch({ type: "VAULT_ACTION_SELECT", action: "deposit" }),
                },
                {
                  value: "withdraw",
                  label: "Withdraw",
                  active: vaultAction === "withdraw",
                  dataTestId: "pulse-action-withdraw",
                  onSelect: () => dispatch({ type: "VAULT_ACTION_SELECT", action: "withdraw" }),
                },
              ]}
            />

            <span className="font-mono text-xs text-muted">
              Available:{" "}
              <span data-testid="pulse-available-balance" className="text-ink">
                {balanceDisplayMode === "disconnected" ? (
                  "Connect wallet"
                ) : balanceDisplayMode === "loading" ? (
                  "Loading…"
                ) : balanceDisplayMode === "unavailable" ? (
                  "Unavailable"
                ) : maxForAction !== null ? (
                  <>
                    {formatBalanceDisplay(maxForAction)}{" "}
                    <span translate="no">{activeAsset.symbol}</span>
                  </>
                ) : (
                  "Unavailable"
                )}
              </span>
            </span>
          </div>

          <form noValidate onSubmit={(e) => void handleVaultSubmit(e)} className="space-y-4">
            {!account ? (
              <p
                data-testid="pulse-disconnected-prompt"
                className="rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs text-muted"
              >
                Connect Turq Wallet to view your balances and enter an amount.
              </p>
            ) : null}

            <div>
              <label htmlFor="pulse-vault-amount" className="block text-xs font-medium text-ink">
                Amount ({activeAsset.symbol})
              </label>
              <input
                ref={amountInputRef}
                id="pulse-vault-amount"
                name="amount"
                type="text"
                inputMode="decimal"
                {...NON_PROSE_INPUT_PROPS}
                enterKeyHint="done"
                required
                disabled={!account}
                value={amountInput}
                onChange={(e) => {
                  dispatch({ type: "AMOUNT_INPUT_CHANGE", value: e.target.value });
                }}
                placeholder="0.00"
                aria-invalid={Boolean(amountError)}
                aria-describedby={amountError ? amountErrorId : undefined}
                className={`mt-1.5 w-full rounded-2xl border bg-well px-4 py-3.5 font-mono text-2xl font-semibold tabular-nums text-ink placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-55 ${
                  amountError ? "border-danger" : "border-input-border"
                }`}
              />
              {amountError ? (
                <p
                  id={amountErrorId}
                  data-testid="pulse-amount-error"
                  className="mt-1.5 flex items-start gap-1.5 text-xs text-danger"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{amountError}</span>
                </p>
              ) : null}
              <div className="mt-2.5 flex flex-wrap gap-2">
                {[25, 50, 75, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={
                      balanceDisplayMode !== "ready" || maxForAction === null || maxForAction <= 0n
                    }
                    onClick={() => handlePreset(pct)}
                    className="rounded-full bg-well px-3 py-1 text-caption font-semibold text-ink hover:bg-container-high disabled:opacity-40"
                  >
                    {pct === 100 ? "Max" : `${pct}%`}
                  </button>
                ))}
              </div>
              {balanceDisplayMode === "ready" &&
              vaultAction === "deposit" &&
              activeWalletStroops === 0n ? (
                <div
                  data-testid="pulse-zero-balance-helper"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs text-muted"
                >
                  {vaultAsset === "xlm" ? (
                    <>
                      <span>No XLM in your wallet yet.</span>
                      <CompactTextLink
                        href={getWebWalletUrl()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="gap-1 font-semibold text-primary hover:underline"
                      >
                        Get free Testnet XLM in Turq Wallet
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </CompactTextLink>
                    </>
                  ) : (
                    <>
                      <span>No Testnet USDC in your wallet yet.</span>
                      <span className="font-medium text-ink">
                        Receive Testnet USDC to your Turq Wallet address to deposit here.
                      </span>
                    </>
                  )}
                </div>
              ) : null}
              {balanceDisplayMode === "ready" &&
              vaultAction === "withdraw" &&
              activeVaultStroops === 0n ? (
                <div
                  data-testid="pulse-zero-balance-helper"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-well px-3.5 py-2.5 text-xs text-muted"
                >
                  <span>No {activeAsset.symbol} in your vault yet.</span>
                  <CompactTextButton
                    data-testid="pulse-switch-to-deposit-btn"
                    onClick={() => {
                      armSwitchToDepositFocus();
                      dispatch({ type: "VAULT_ACTION_SELECT", action: "deposit" });
                    }}
                    className="-my-1 shrink-0 rounded-md px-1 font-semibold text-primary underline"
                  >
                    Switch to Deposit
                  </CompactTextButton>
                </div>
              ) : null}
            </div>

            <dl className="m-0 divide-y divide-hairline rounded-2xl border border-hairline bg-well px-4 text-xs">
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-muted">Network fee</dt>
                <dd className="m-0 font-semibold text-success">Free on Testnet</dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-muted">Approval</dt>
                <dd className="m-0 font-medium text-ink">Sign in Turq Wallet</dd>
              </div>
            </dl>

            {account ? (
              <button
                key="pulse-submit-btn"
                type="submit"
                data-testid="pulse-submit-btn"
                disabled={Boolean(txStep)}
                className={fluidButtonClassName(
                  "xl",
                  "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-45",
                )}
              >
                {txStep ? (
                  <>
                    <RefreshCw
                      className="h-4 w-4 shrink-0 motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                    <span className="truncate">{txStep}</span>
                  </>
                ) : vaultAction === "deposit" ? (
                  `Deposit ${activeAsset.symbol}`
                ) : (
                  `Withdraw ${activeAsset.symbol}`
                )}
              </button>
            ) : (
              <button
                key="pulse-bottom-connect-btn"
                ref={bottomConnectBtnRef}
                type="button"
                data-testid="pulse-bottom-connect-btn"
                disabled={connectBusy}
                onClick={openConnectDialog}
                className={fluidButtonClassName(
                  "xl",
                  "w-full gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-45",
                )}
              >
                {connectBusy ? (
                  <>
                    <RefreshCw
                      className="h-4 w-4 shrink-0 motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                    <span>Connecting…</span>
                  </>
                ) : (
                  "Connect Turq Wallet"
                )}
              </button>
            )}
          </form>

          <div
            data-testid="pulse-tx-status-region"
            className={hasCardTransactionStatus ? "space-y-3" : "!mt-0"}
          >
            <StatusMessage
              data-testid="pulse-tx-step-status"
              restoreFocusTo={amountInputRef}
              className={
                txStep
                  ? "flex items-center gap-2.5 rounded-2xl border border-primary/35 bg-secondary-container px-4 py-3 text-xs font-semibold text-on-secondary-container"
                  : txCompletionMessage
                    ? "flex items-start justify-between gap-3 rounded-2xl border border-success/35 bg-well px-4 py-3 text-xs font-semibold text-success"
                    : undefined
              }
            >
              {txStep ? (
                <>
                  <RefreshCw
                    className="h-4 w-4 shrink-0 motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                  <span>{txStep}</span>
                </>
              ) : txCompletionMessage ? (
                <>
                  <div className="flex min-w-0 items-start gap-2">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="break-words">{txCompletionMessage}</span>
                  </div>
                  <CompactTextButton
                    onClick={() => dispatch({ type: "TX_COMPLETION_DISMISS" })}
                    className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
                  >
                    Dismiss
                  </CompactTextButton>
                </>
              ) : null}
            </StatusMessage>

            <StatusMessage
              id={actionErrorId}
              politeness="assertive"
              data-testid="pulse-action-error"
              restoreFocusTo={() =>
                account
                  ? amountInputRef.current
                  : (bottomConnectBtnRef.current ?? connectTriggerRef.current)
              }
              className="flex items-start justify-between gap-3 rounded-2xl border border-danger/35 bg-danger-container px-4 py-3 text-xs text-on-danger-container"
            >
              {actionError ? (
                <>
                  <div className="flex min-w-0 items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 space-y-1">
                      <span className="block break-words">{actionError.message}</span>
                      {actionError.technicalDetails ? (
                        <details className="text-caption">
                          <summary className="inline-flex cursor-pointer items-center font-medium underline touch-target-24">
                            Technical details
                          </summary>
                          <p className="mt-1 break-words font-mono">
                            {actionError.technicalDetails}
                          </p>
                        </details>
                      ) : null}
                    </div>
                  </div>
                  <CompactTextButton
                    onClick={() => dispatch({ type: "ACTION_ERROR_SET", error: null })}
                    className="-my-1 shrink-0 rounded-md px-1 font-semibold underline"
                  >
                    Dismiss
                  </CompactTextButton>
                </>
              ) : null}
            </StatusMessage>
          </div>
        </section>

        {receipts.length > 0 && (
          <section className="surface-sheet space-y-3 p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-ink">Confirmed transactions</h2>
            <ul className="list-none m-0 p-0 divide-y divide-hairline" role="list">
              {receipts.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                    <span className="truncate font-medium text-ink">{item.label}</span>
                  </div>
                  <CompactTextLink
                    href={item.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 gap-1 font-medium text-primary hover:underline"
                  >
                    View on StellarExpert
                    <span className="sr-only"> for {item.label}</span>{" "}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </CompactTextLink>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      <footer className="border-t border-hairline bg-surface">
        <div className="mx-auto flex max-w-[820px] flex-col gap-3 px-4 py-5 text-xs text-muted sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>TurqPulse · Stellar Testnet savings vault</span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <CompactTextLink
                href={LANDING_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-ink"
              >
                turqwallet.xyz
              </CompactTextLink>
              <CompactTextLink
                href={getWebWalletUrl()}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-ink"
              >
                Web Wallet
              </CompactTextLink>
              <CompactTextLink
                href={DOCS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-ink"
              >
                Docs
              </CompactTextLink>
              <CompactTextLink
                href={`mailto:${SUPPORT_EMAIL}`}
                className="text-primary hover:underline"
              >
                {SUPPORT_EMAIL}
              </CompactTextLink>
            </div>
          </div>

          <details
            data-testid="pulse-technical-details"
            className="rounded-2xl border border-hairline bg-well px-3.5 py-2 text-caption"
          >
            <summary className="inline-flex cursor-pointer items-center font-medium text-muted transition-colors hover:text-ink touch-target-24">
              Technical details
            </summary>
            <dl className="m-0 mt-2.5 grid grid-cols-1 gap-2 border-t border-hairline pt-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Vault contract</dt>
                <dd className="m-0">
                  <CompactTextLink
                    href={stellarExpertContractUrl(pulseContractId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="gap-1 font-mono text-ink hover:text-primary hover:underline"
                  >
                    <span translate="no">{truncateAddress(pulseContractId, 5, 4)}</span>
                    <span className="sr-only">{" View TurqPulse contract on StellarExpert"}</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </CompactTextLink>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Signing</dt>
                <dd className="m-0 font-mono text-ink" translate="no">
                  ML-DSA-65
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Network</dt>
                <dd className="m-0 font-mono text-ink" translate="no">
                  Protocol 30
                </dd>
              </div>
              {health?.latestLedger != null ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted">Latest ledger</dt>
                  <dd className="m-0 font-mono tabular-nums text-ink">#{health.latestLedger}</dd>
                </div>
              ) : null}
            </dl>
          </details>
        </div>
      </footer>

      {isDisconnected && connectDialogOpen ? (
        <AccessibleDialog
          modal={true}
          dismissible={!connectBusy}
          onClose={closeConnectDialog}
          labelledBy={connectDialogTitleId}
          describedBy={connectDialogDescId}
          initialFocusRef={connectDialogPrimaryOptionRef}
          testId="pulse-connect-dialog"
          className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-sm min-w-0 overflow-y-auto"
        >
          <div className="space-y-4 p-5 @sm/dialog:p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h1
                  id={connectDialogTitleId}
                  className="text-base font-semibold text-ink @sm/dialog:text-lg"
                >
                  Connect Turq Wallet
                </h1>
                <p id={connectDialogDescId} className="text-xs text-muted">
                  Choose how to connect your Stellar Testnet wallet.
                </p>
              </div>
              <button
                type="button"
                disabled={connectBusy}
                onClick={closeConnectDialog}
                aria-label="Close wallet chooser"
                data-testid="pulse-connect-dialog-close"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-well hover:text-ink disabled:opacity-45"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-2">
              {walletOptions.map((mode, idx) =>
                mode === "extension" ? (
                  <button
                    key="extension"
                    ref={idx === 0 ? connectDialogPrimaryOptionRef : undefined}
                    type="button"
                    data-testid="pulse-connect-dialog-extension-btn"
                    disabled={connectBusy || !extensionReady}
                    onClick={() => void handleConnect("extension")}
                    className="flex w-full items-center justify-between rounded-2xl bg-well px-4 py-3 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                  >
                    <span>Browser Extension</span>
                    <span className="text-caption font-medium text-muted">
                      {connectBusyMode === "extension"
                        ? "Connecting…"
                        : extensionReady
                          ? "Detected"
                          : "Not installed"}
                    </span>
                  </button>
                ) : (
                  <button
                    key="web"
                    ref={idx === 0 ? connectDialogPrimaryOptionRef : undefined}
                    type="button"
                    data-testid="pulse-connect-dialog-web-btn"
                    disabled={connectBusy}
                    onClick={() => void handleConnect("web")}
                    className="flex w-full items-center justify-between rounded-2xl bg-well px-4 py-3 text-left text-xs font-semibold text-ink transition-colors hover:bg-container-high disabled:opacity-45"
                  >
                    <span>Turq Web Wallet</span>
                    <span className="text-caption font-medium text-muted">
                      {connectBusyMode === "web" ? "Connecting…" : "Open in browser"}
                    </span>
                  </button>
                ),
              )}
            </div>

            {!extensionReady ? (
              <CompactTextLink
                href={EXTENSION_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full justify-between rounded-xl px-2 py-1 text-caption font-medium text-primary hover:underline"
              >
                <span>Install Turq Wallet extension</span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </CompactTextLink>
            ) : null}
          </div>
        </AccessibleDialog>
      ) : null}
    </div>
  );
}
