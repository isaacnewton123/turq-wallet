import { describe, expect, it } from "vitest";
import {
  createInitialPulseState,
  getBalanceDisplayMode,
  pulseReducer,
  type PulseState,
} from "../use-pulse-state";

const ACCOUNT_A = {
  cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  publicKeyHex: "aa".repeat(32),
  network: "testnet",
};

const ACCOUNT_B = {
  cAddress: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2KM",
  publicKeyHex: "bb".repeat(32),
  network: "testnet",
};

const HEALTH_INFO = {
  rpcHealthy: true,
  protocolVersion: 30,
  latestLedger: 6500123,
  relayerAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  pulseContractId: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2KM",
};

const BALANCES = {
  walletXlmStroops: 50_000_000n,
  walletUsdcStroops: 0n,
  vaultXlmStroops: 10_000_000n,
  vaultUsdcStroops: 0n,
};

function connectedReadyState(): PulseState {
  let state = createInitialPulseState(true);
  state = pulseReducer(state, { type: "HEALTH_LOAD_SUCCESS", health: HEALTH_INFO });
  state = pulseReducer(state, { type: "CONNECT_SUCCESS", account: ACCOUNT_A, mode: "extension" });
  state = pulseReducer(state, { type: "BALANCE_LOAD_SUCCESS", balances: BALANCES });
  return state;
}

describe("pulseReducer and getBalanceDisplayMode", () => {
  it("starts disconnected with idle balance status and nullable balances (never zero defaults)", () => {
    const state = createInitialPulseState(false);
    expect(state.balances).toBeNull();
    expect(state.balanceStatus).toBe("idle");
    expect(state.health).toBeNull();
    expect(state.healthError).toBeNull();
    expect(state.balanceError).toBeNull();
    expect(state.connectError).toBeNull();
    expect(state.actionError).toBeNull();
    expect(state.amountError).toBeNull();
    expect(state.connectBusyMode).toBeNull();
    expect(getBalanceDisplayMode(state)).toBe("disconnected");
  });

  it("transitions through initial load, health failure, and recovery without fabricating zero balances", () => {
    let state = createInitialPulseState(true);
    // Hydrated while health is still in flight -> loading
    state = pulseReducer(state, {
      type: "ACCOUNT_HYDRATED",
      account: ACCOUNT_A,
      mode: "extension",
    });
    expect(state.balances).toBeNull();
    expect(state.balanceStatus).toBe("loading");
    expect(getBalanceDisplayMode(state)).toBe("loading");

    // Health fails -> unavailable (not zero)
    state = pulseReducer(state, {
      type: "HEALTH_LOAD_ERROR",
      error: { message: "Could not connect to the TurqPulse service right now." },
    });
    expect(state.healthError).not.toBeNull();
    expect(state.balances).toBeNull();
    expect(state.balanceStatus).toBe("error");
    expect(getBalanceDisplayMode(state)).toBe("unavailable");

    // Retrying health clears healthError and returns to loading
    state = pulseReducer(state, { type: "HEALTH_LOAD_START" });
    expect(state.healthError).toBeNull();
    expect(getBalanceDisplayMode(state)).toBe("loading");

    // Health succeeds -> still loading until balances arrive
    state = pulseReducer(state, { type: "HEALTH_LOAD_SUCCESS", health: HEALTH_INFO });
    expect(state.health).toEqual(HEALTH_INFO);
    expect(getBalanceDisplayMode(state)).toBe("loading");

    // Balances arrive -> ready
    state = pulseReducer(state, { type: "BALANCE_LOAD_SUCCESS", balances: BALANCES });
    expect(state.balanceStatus).toBe("ready");
    expect(state.balances).toEqual(BALANCES);
    expect(getBalanceDisplayMode(state)).toBe("ready");
  });

  it("isolates balanceError from actionError and amountError across fetch failure and retry", () => {
    let state = connectedReadyState();

    state = pulseReducer(state, { type: "BALANCE_LOAD_START" });
    expect(state.balanceStatus).toBe("loading");
    expect(state.balanceError).toBeNull();
    expect(getBalanceDisplayMode(state)).toBe("loading");

    state = pulseReducer(state, {
      type: "BALANCE_LOAD_ERROR",
      error: { message: "Loading your balances timed out.", technicalDetails: "RPC timeout" },
    });
    expect(state.balanceStatus).toBe("error");
    expect(state.balances).toBeNull();
    expect(state.balanceError?.message).toBe("Loading your balances timed out.");
    expect(state.actionError).toBeNull();
    expect(state.amountError).toBeNull();
    expect(getBalanceDisplayMode(state)).toBe("unavailable");

    // Retry clears balanceError immediately so repeated identical failures re-announce
    state = pulseReducer(state, { type: "BALANCE_LOAD_START" });
    expect(state.balanceError).toBeNull();
    expect(state.balanceStatus).toBe("loading");
    expect(getBalanceDisplayMode(state)).toBe("loading");

    // Recovery restores ready balances
    state = pulseReducer(state, { type: "BALANCE_LOAD_SUCCESS", balances: BALANCES });
    expect(state.balanceStatus).toBe("ready");
    expect(state.balances).toEqual(BALANCES);
    expect(state.balanceError).toBeNull();
    expect(getBalanceDisplayMode(state)).toBe("ready");
  });

  it("clears amountError and actionError on asset switch, mode switch, amount edit, and disconnect", () => {
    const withBothErrors = (base: PulseState): PulseState => {
      let next = pulseReducer(base, { type: "AMOUNT_ERROR_SET", error: "Enter an amount." });
      next = pulseReducer(next, {
        type: "ACTION_ERROR_SET",
        error: { message: "Transaction failed." },
      });
      return next;
    };

    const base = connectedReadyState();

    // Asset switch clears both
    const afterAsset = pulseReducer(withBothErrors(base), {
      type: "VAULT_ASSET_SELECT",
      asset: "usdc",
    });
    expect(afterAsset.vaultAsset).toBe("usdc");
    expect(afterAsset.amountError).toBeNull();
    expect(afterAsset.actionError).toBeNull();

    // Mode switch clears both
    const afterMode = pulseReducer(withBothErrors(base), {
      type: "VAULT_ACTION_SELECT",
      action: "withdraw",
    });
    expect(afterMode.vaultAction).toBe("withdraw");
    expect(afterMode.amountError).toBeNull();
    expect(afterMode.actionError).toBeNull();

    // Amount edit clears both
    const afterEdit = pulseReducer(withBothErrors(base), {
      type: "AMOUNT_INPUT_CHANGE",
      value: "5",
    });
    expect(afterEdit.amountInput).toBe("5");
    expect(afterEdit.amountError).toBeNull();
    expect(afterEdit.actionError).toBeNull();

    // Disconnect clears both plus account, balances, tx state, and balanceError
    let dirty = withBothErrors(base);
    dirty = pulseReducer(dirty, {
      type: "BALANCE_LOAD_ERROR",
      error: { message: "Balance fetch failed." },
    });
    dirty = pulseReducer(dirty, { type: "TX_START", step: "Preparing…" });
    const afterDisconnect = pulseReducer(dirty, { type: "DISCONNECT" });
    expect(afterDisconnect.account).toBeNull();
    expect(afterDisconnect.walletMode).toBeNull();
    expect(afterDisconnect.balances).toBeNull();
    expect(afterDisconnect.balanceStatus).toBe("idle");
    expect(afterDisconnect.balanceError).toBeNull();
    expect(afterDisconnect.actionError).toBeNull();
    expect(afterDisconnect.amountError).toBeNull();
    expect(afterDisconnect.txStep).toBeNull();
    expect(afterDisconnect.txCompletionMessage).toBeNull();
    expect(getBalanceDisplayMode(afterDisconnect)).toBe("disconnected");
  });

  it("routes header and dialog connect errors, supports dismissal, and clears connectError on state transitions", () => {
    let state = createInitialPulseState(true);
    state = pulseReducer(state, { type: "CONNECT_MENU_OPEN_SET", open: true });
    state = pulseReducer(state, { type: "CONNECT_START", mode: "web" });
    expect(state.connectBusyMode).toBe("web");
    expect(state.connectError).toBeNull();
    expect(state.actionError).toBeNull();

    // Header connect failure writes to connectError and leaves actionError empty.
    state = pulseReducer(state, {
      type: "CONNECT_ERROR",
      source: "header",
      error: { message: "Popup blocked by the browser." },
    });
    expect(state.connectBusyMode).toBeNull();
    expect(state.connectMenuOpen).toBe(false);
    expect(state.connectError?.message).toBe("Popup blocked by the browser.");
    expect(state.actionError).toBeNull();

    // Dismissing connectError via CONNECT_ERROR_SET clears it.
    state = pulseReducer(state, { type: "CONNECT_ERROR_SET", error: null });
    expect(state.connectError).toBeNull();

    // Dialog connect failure writes to actionError and leaves connectError empty.
    state = pulseReducer(state, {
      type: "CONNECT_ERROR",
      source: "dialog",
      error: { message: "Request declined in Turq Wallet." },
    });
    expect(state.actionError?.message).toBe("Request declined in Turq Wallet.");
    expect(state.connectError).toBeNull();

    // Retrying via CONNECT_START clears both connectError and actionError.
    state = pulseReducer(state, {
      type: "CONNECT_ERROR_SET",
      error: { message: "Stale header error." },
    });
    state = pulseReducer(state, { type: "CONNECT_START", mode: "extension" });
    expect(state.connectError).toBeNull();
    expect(state.actionError).toBeNull();

    // CONNECT_SUCCESS clears connectError.
    const withHeaderError = pulseReducer(createInitialPulseState(true), {
      type: "CONNECT_ERROR",
      source: "header",
      error: { message: "Popup blocked by the browser." },
    });
    expect(
      pulseReducer(withHeaderError, {
        type: "CONNECT_SUCCESS",
        account: ACCOUNT_A,
        mode: "extension",
      }).connectError,
    ).toBeNull();

    // ACCOUNT_HYDRATED clears connectError.
    expect(
      pulseReducer(withHeaderError, {
        type: "ACCOUNT_HYDRATED",
        account: ACCOUNT_A,
        mode: "extension",
      }).connectError,
    ).toBeNull();

    // ACCOUNT_CHANGED clears connectError.
    const connectedWithHeaderError = pulseReducer(connectedReadyState(), {
      type: "CONNECT_ERROR_SET",
      error: { message: "Stale connect error." },
    });
    expect(
      pulseReducer(connectedWithHeaderError, {
        type: "ACCOUNT_CHANGED",
        cAddress: ACCOUNT_B.cAddress,
      }).connectError,
    ).toBeNull();

    // DISCONNECT clears connectError.
    expect(pulseReducer(connectedWithHeaderError, { type: "DISCONNECT" }).connectError).toBeNull();
  });

  it("resets balances to loading when extension switches to a different account", () => {
    let state = connectedReadyState();
    state = pulseReducer(state, { type: "ACCOUNT_CHANGED", cAddress: ACCOUNT_B.cAddress });
    expect(state.account?.cAddress).toBe(ACCOUNT_B.cAddress);
    expect(state.balances).toBeNull();
    expect(state.balanceStatus).toBe("loading");
    expect(getBalanceDisplayMode(state)).toBe("loading");
  });
});
