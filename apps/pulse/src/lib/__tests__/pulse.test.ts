import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  FetchTimeoutError,
  isAbortError,
  isTimeoutError,
} from "@turq/wallet-core/fetch-with-timeout";
import { formatBalanceDisplay, formatStroopsExact, parseUserAmountToStroops } from "../format";
import {
  buildSimulatedCallXdr,
  buildVaultArgs,
  fetchAllBalances,
  submitSponsoredTx,
} from "../pulse-chain";
import { formatBalanceError, formatHealthError, formatTransactionError } from "../pulse-errors";
import { fetchPulseHealth } from "../pulse-health";
import {
  DEFAULT_PULSE_CONTRACT_ID,
  NATIVE_XLM_SAC_TESTNET,
  stellarExpertTxUrl,
} from "../constants";
import {
  connectWallet,
  isExtensionInstalled,
  signPulseTransaction,
  waitForExtensionProvider,
} from "../turq-wallet-client";
import {
  SEP60_ANNOUNCE_PROVIDER,
  SEP60_REQUEST_PROVIDER,
  TURQ_WALLET_ICON_DATA_URI,
  TURQ_WALLET_NAME,
  TURQ_WALLET_RDNS,
} from "@turq/wallet-core/turq-connect";

describe("TurqPulse savings helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses and formats 7-decimal stroop amounts precisely", () => {
    expect(parseUserAmountToStroops("10")).toBe(100_000_000n);
    expect(parseUserAmountToStroops(".5")).toBe(5_000_000n);
    expect(parseUserAmountToStroops("1,000.00")).toBe(10_000_000_000n);
    expect(parseUserAmountToStroops("12.3456789")).toBe(123_456_789n);
    expect(formatStroopsExact(123_456_789n)).toBe("12.3456789");
    expect(formatBalanceDisplay(100_000_000n)).toBe("10.00");
    expect(formatBalanceDisplay(1_234_500_000n)).toBe("123.45");
    expect(() => parseUserAmountToStroops("0")).toThrow();
    expect(() => parseUserAmountToStroops("-5")).toThrow();
    expect(() => parseUserAmountToStroops("1.12345678")).toThrow();
    expect(() => parseUserAmountToStroops("1,00")).toThrow();
    expect(() => parseUserAmountToStroops(",500")).toThrow();
  });

  it("encodes valid Soroban vault ScVal arguments", () => {
    const vaultArgs = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 25_000_000n,
    });
    expect(vaultArgs).toHaveLength(3);
  });

  it("posts signed_tx_xdr and returns a StellarExpert Testnet URL", async () => {
    const hash = "a".repeat(64);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tx_hash: hash,
          status: "SUCCESS",
          ledger: 6486000,
          fee_stroops: 120000,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const result = await submitSponsoredTx("AAAA_TEST_XDR");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({ signed_tx_xdr: "AAAA_TEST_XDR" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(result.explorerUrl).toBe(stellarExpertTxUrl(hash));
  });

  it("fetchPulseHealth attaches a bounded AbortSignal timeout", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const health = await fetchPulseHealth();
    expect(health.rpcHealthy).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.priority).toBeUndefined();
  });

  it("fetchPulseHealth forwards caller AbortSignal and priority option", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          rpc_healthy: true,
          protocol_version: 23,
          latest_ledger: 6500123,
          relayer_address: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
          pulse_contract_id: DEFAULT_PULSE_CONTRACT_ID,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const controller = new AbortController();
    const health = await fetchPulseHealth({ signal: controller.signal, priority: "low" });
    expect(health.rpcHealthy).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.priority).toBe("low");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal).not.toBe(controller.signal);
    expect(init?.signal?.aborted).toBe(false);
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });

  it("opens web wallet popups with unique per-request window names containing rpcId", async () => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const openedNames: string[] = [];
    const openedUrls: string[] = [];
    const sentMessages: Array<{ data: unknown; origin: string }> = [];

    const mockPopup = {
      closed: false,
      close: vi.fn(),
      postMessage: vi.fn((data: unknown, origin: string) => {
        sentMessages.push({ data, origin });
      }),
    };

    const mockWindow = {
      location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
      open: vi.fn((url: string, name: string) => {
        openedUrls.push(url);
        openedNames.push(name);
        return mockPopup;
      }),
      addEventListener: vi.fn((type: string, cb: (event: MessageEvent) => void) => {
        if (type === "message") listeners.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: (event: MessageEvent) => void) => {
        if (type === "message") listeners.delete(cb);
      }),
    };

    vi.stubGlobal("window", mockWindow);

    const decodeReqParam = (rawUrl: string) => {
      const encoded = new URL(rawUrl).searchParams.get("request") ?? "";
      const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
      const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes)) as { rpcId: string };
    };

    try {
      const p1 = connectWallet("web");
      expect(openedNames).toHaveLength(1);
      expect(openedNames[0]).not.toBe("turq-wallet-popup");
      expect(openedNames[0]).toMatch(/^turq-wallet-popup-pulse_/);

      const url1 = new URL(openedUrls[0]);
      const decodedReq = decodeReqParam(openedUrls[0]);
      expect(openedNames[0]).toBe(`turq-wallet-popup-${decodedReq.rpcId}`);

      const walletOrigin = url1.origin;
      for (const listener of [...listeners]) {
        listener({
          origin: walletOrigin,
          source: mockPopup,
          data: { type: "turq:ready" },
        } as unknown as MessageEvent);
      }
      expect(sentMessages).toHaveLength(1);
      expect((sentMessages[0].data as { id: string }).id).toBe(decodedReq.rpcId);

      for (const listener of [...listeners]) {
        listener({
          origin: walletOrigin,
          source: mockPopup,
          data: {
            jsonrpc: "2.0",
            id: decodedReq.rpcId,
            result: {
              cAddress: "CTEST",
              publicKeyHex: "ab".repeat(32),
              network: "stellar:testnet",
            },
          },
        } as unknown as MessageEvent);
      }

      const account = await p1;
      expect(account.cAddress).toBe("CTEST");

      // Second request must receive a distinct popup window name
      const p2 = connectWallet("web");
      expect(openedNames).toHaveLength(2);
      expect(openedNames[1]).not.toBe(openedNames[0]);
      expect(openedNames[1]).toMatch(/^turq-wallet-popup-pulse_/);

      const url2 = new URL(openedUrls[1]);
      const decodedReq2 = decodeReqParam(openedUrls[1]);
      for (const listener of [...listeners]) {
        listener({
          origin: url2.origin,
          source: mockPopup,
          data: {
            jsonrpc: "2.0",
            id: decodedReq2.rpcId,
            result: {
              cAddress: "CTEST2",
              publicKeyHex: "cd".repeat(32),
              network: "stellar:testnet",
            },
          },
        } as unknown as MessageEvent);
      }
      await p2;
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("buildSimulatedCallXdr sends 1 simulateTransaction POST and zero getAccount calls", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    const rpcMethods: string[] = [];

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      rpcMethods.push(payload.method ?? "unknown");
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id ?? 1,
          result: {
            minResourceFee: "50000",
            results: [{ auth: [] }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const args = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 10_000_000n,
    });

    const simulatedXdr = await buildSimulatedCallXdr({
      relayerAddress,
      pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
      method: "deposit",
      args,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rpcMethods).toEqual(["simulateTransaction"]);
    expect(rpcMethods).not.toContain("getAccount");
    expect(rpcMethods).not.toContain("getLedgerEntries");

    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const reqBody = JSON.parse(String(init?.body)) as {
      method: string;
      params: { transaction: string; authMode: string };
    };
    expect(reqBody.method).toBe("simulateTransaction");
    expect(reqBody.params.authMode).toBe("record");

    const env = xdr.TransactionEnvelope.fromXDR(simulatedXdr, "base64");
    expect(env.type).toBe("envelopeTypeTx");
    if (env.type !== "envelopeTypeTx") {
      throw new Error("Expected TransactionV1Envelope");
    }
    expect(env.v1.tx.fee).toBe(50_100);
  });

  it("buildSimulatedCallXdr rejects malformed relayer addresses without making RPC calls", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const args = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 10_000_000n,
    });

    await expect(
      buildSimulatedCallXdr({
        relayerAddress: "NOT_A_VALID_STELLAR_ADDRESS",
        pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
        method: "withdraw",
        args,
      }),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("buildSimulatedCallXdr preserves 180s timeout bounds, assembles auth and sorobanData, and clamps uint32 fees", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(DEFAULT_PULSE_CONTRACT_ID).toScAddress(),
            functionName: "deposit",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    });
    const authEntryB64 = authEntry.toXDR("base64");

    const sorobanData = new xdr.SorobanTransactionData({
      ext: xdr.SorobanTransactionDataExt.v0(),
      resources: new xdr.SorobanResources({
        footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }),
        instructions: 123_456,
        diskReadBytes: 0,
        writeBytes: 0,
      }),
      resourceFee: xdr.Int64.fromString("50000"),
    });
    const sorobanDataB64 = sorobanData.toXDR("base64");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            latestLedger: 6500123,
            minResourceFee: "5000000000",
            transactionData: sorobanDataB64,
            results: [{ auth: [authEntryB64] }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const beforeSec = Math.floor(Date.now() / 1000);
    const simulatedXdr = await buildSimulatedCallXdr({
      relayerAddress,
      pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
      method: "deposit",
      args: buildVaultArgs({
        userCAddress: DEFAULT_PULSE_CONTRACT_ID,
        tokenSac: NATIVE_XLM_SAC_TESTNET,
        amountStroops: 10_000_000n,
      }),
    });
    const afterSec = Math.ceil(Date.now() / 1000);

    const env = xdr.TransactionEnvelope.fromXDR(simulatedXdr, "base64");
    expect(env.type).toBe("envelopeTypeTx");
    if (env.type !== "envelopeTypeTx") {
      throw new Error("Expected TransactionV1Envelope");
    }

    // 180-second timeout bounds preserved (not 0 / infinite)
    expect(env.v1.tx.cond.type).toBe("precondTime");
    if (env.v1.tx.cond.type !== "precondTime") {
      throw new Error("Expected precondTime preconditions");
    }
    const maxTime = Number(env.v1.tx.cond.timeBounds.maxTime.toString());
    expect(maxTime).toBeGreaterThanOrEqual(beforeSec + 175);
    expect(maxTime).toBeLessThanOrEqual(afterSec + 185);

    // Auth entries assembled
    const op = env.v1.tx.operations[0];
    expect(op?.body.type).toBe("invokeHostFunction");
    if (!op || op.body.type !== "invokeHostFunction") {
      throw new Error("Expected InvokeHostFunction operation");
    }
    expect(op.body.invokeHostFunctionOp.auth).toHaveLength(1);
    expect(op.body.invokeHostFunctionOp.auth[0]?.toXDR("base64")).toBe(authEntryB64);

    // sorobanData assembled
    expect(env.v1.tx.ext.type).toBe("sorobanData");
    if (env.v1.tx.ext.type !== "sorobanData") {
      throw new Error("Expected sorobanData transaction extension");
    }
    expect(env.v1.tx.ext.sorobanData.toXDR("base64")).toBe(sorobanDataB64);

    // Fee clamped to uint32 max
    expect(env.v1.tx.fee).toBe(0xffffffff);
  });

  it("buildSimulatedCallXdr propagates HTTP, JSON-RPC, empty-result, and simulation errors", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    const args = buildVaultArgs({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      tokenSac: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 10_000_000n,
    });
    const callParams = {
      relayerAddress,
      pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
      method: "deposit" as const,
      args,
    };

    const fetchMock = vi.spyOn(globalThis, "fetch");

    fetchMock.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
    await expect(buildSimulatedCallXdr(callParams)).rejects.toMatchObject({
      name: "WalletClientError",
      code: "RPC_UNAVAILABLE",
      technicalDetail: "Soroban RPC simulateTransaction failed (HTTP 503)",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32602, message: "Invalid params" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await expect(buildSimulatedCallXdr(callParams)).rejects.toMatchObject({
      name: "WalletClientError",
      code: "RPC_UNAVAILABLE",
      technicalDetail: "Soroban RPC error (-32602): Invalid params",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(buildSimulatedCallXdr(callParams)).rejects.toMatchObject({
      name: "WalletClientError",
      code: "RPC_UNAVAILABLE",
      technicalDetail: "Soroban RPC simulateTransaction returned an empty result",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            latestLedger: 6500123,
            error: "HostError: Error(Contract, #1)",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await expect(buildSimulatedCallXdr(callParams)).rejects.toMatchObject({
      name: "WalletClientError",
      code: "RPC_SIMULATION_FAILED",
      technicalDetail: "Soroban simulation failed: HostError: Error(Contract, #1)",
    });
  });

  it("fetchAllBalances issues exactly 4 simulateTransaction calls and zero getAccount calls", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    const rpcMethods: string[] = [];
    const balanceResponses = [100_000_000n, 250_000_000n, 40_000_000n, 15_000_000n];
    let callIdx = 0;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      rpcMethods.push(payload.method ?? "unknown");
      const val = balanceResponses[callIdx++] ?? 0n;
      const retvalXdr = nativeToScVal(val, { type: "i128" }).toXDR("base64");
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id ?? 1,
          result: {
            latestLedger: 6500123,
            results: [{ xdr: retvalXdr, auth: [] }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const balances = await fetchAllBalances({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
      relayerAddress,
    });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(rpcMethods).toEqual([
      "simulateTransaction",
      "simulateTransaction",
      "simulateTransaction",
      "simulateTransaction",
    ]);
    expect(balances).toEqual({
      walletXlmStroops: 100_000_000n,
      walletUsdcStroops: 250_000_000n,
      vaultXlmStroops: 40_000_000n,
      vaultUsdcStroops: 15_000_000n,
    });
  });

  it("fetchAllBalances propagates RPC simulation failures instead of silently returning 0n", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              latestLedger: 6500123,
              error: "HostError: Error(Storage, MissingValue)",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    await expect(
      fetchAllBalances({
        userCAddress: DEFAULT_PULSE_CONTRACT_ID,
        pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
        relayerAddress,
      }),
    ).rejects.toMatchObject({
      code: "RPC_SIMULATION_FAILED",
      technicalDetail: "Soroban simulation failed: HostError: Error(Storage, MissingValue)",
    });
  });

  it("maps raw relayer, balance, and transaction errors to plain language with technical details", () => {
    const healthErr = formatHealthError(new Error("Could not reach Turq relayer (503)."));
    expect(healthErr.message).toBe(
      "Could not connect to the TurqPulse service right now. Please try again in a moment.",
    );
    expect(healthErr.technicalDetails).toBe("Could not reach Turq relayer (503).");

    const balErr = formatBalanceError(new Error("HostError: Error(Contract, #1)"));
    expect(balErr.message).toBe(
      "Could not load your balances from Stellar Testnet. Try refreshing again.",
    );
    expect(balErr.technicalDetails).toBe("HostError: Error(Contract, #1)");

    const txErr = formatTransactionError(new Error("Broadcast failed (HTTP 502)."));
    expect(txErr.message).toBe(
      "Could not submit your transaction right now. Please try again in a moment.",
    );
    expect(txErr.technicalDetails).toBe("Broadcast failed (HTTP 502).");

    const declinedErr = formatTransactionError(new Error("Request declined in Turq Wallet."));
    expect(declinedErr.message).toBe("Request declined in Turq Wallet.");
    expect(declinedErr.technicalDetails).toBeUndefined();
  });

  it("fetchAllBalances forwards AbortSignal to all 4 reads and enforces timeouts", async () => {
    const relayerAddress = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
    const seenSignals: Array<AbortSignal | null | undefined> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      seenSignals.push(init?.signal);
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          reject(init?.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (init?.signal?.aborted) {
          onAbort();
          return;
        }
        init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    });

    const controller = new AbortController();
    const pending = fetchAllBalances({
      userCAddress: DEFAULT_PULSE_CONTRACT_ID,
      pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
      relayerAddress,
      signal: controller.signal,
    });
    expect(seenSignals).toHaveLength(4);
    for (const signal of seenSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }

    controller.abort();
    let abortErr: unknown;
    try {
      await pending;
    } catch (err) {
      abortErr = err;
    }
    expect(isAbortError(abortErr)).toBe(true);
    for (const signal of seenSignals) {
      expect(signal?.aborted).toBe(true);
    }

    let timeoutErr: unknown;
    try {
      await fetchAllBalances({
        userCAddress: DEFAULT_PULSE_CONTRACT_ID,
        pulseContractId: DEFAULT_PULSE_CONTRACT_ID,
        relayerAddress,
        timeoutMs: 15,
      });
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(FetchTimeoutError);
    expect(isTimeoutError(timeoutErr)).toBe(true);
  });

  it("classifies TimeoutError as timeout and never classifies AbortError as timeout", () => {
    const fetchTimeout = new FetchTimeoutError(20_000);
    const domTimeout = new DOMException("The operation timed out.", "TimeoutError");
    const domAbort = new DOMException("The operation was aborted.", "AbortError");
    const misleadingAbort = new Error("Request timed out after abort");
    misleadingAbort.name = "AbortError";

    for (const timeoutErr of [fetchTimeout, domTimeout]) {
      expect(formatHealthError(timeoutErr).message).toBe(
        "Connection to the TurqPulse service timed out. Please try again.",
      );
      expect(formatBalanceError(timeoutErr).message).toBe(
        "Loading your balances timed out. Try refreshing again.",
      );
      expect(formatTransactionError(timeoutErr).message).toBe(
        "The transaction took too long to complete. Please try again.",
      );
    }

    for (const abortErr of [domAbort, misleadingAbort]) {
      expect(formatHealthError(abortErr).message).toBe(
        "Could not connect to the TurqPulse service right now. Please try again in a moment.",
      );
      expect(formatBalanceError(abortErr).message).toBe(
        "Could not load your balances from Stellar Testnet. Try refreshing again.",
      );
      expect(formatTransactionError(abortErr).message).toBe(
        "Something went wrong while processing your transaction. Please try again.",
      );
    }
  });

  it("discovers, connects, and signs via SEP-60 first and falls back to window.turq for v0.1.6", async () => {
    const createWindowTarget = () => {
      const listeners = new Map<string, Set<(event: Event) => void>>();
      return {
        listeners,
        win: {
          location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
          addEventListener: vi.fn((type: string, cb: (event: Event) => void) => {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(cb);
          }),
          removeEventListener: vi.fn((type: string, cb: (event: Event) => void) => {
            listeners.get(type)?.delete(cb);
          }),
          dispatchEvent: vi.fn((event: Event) => {
            for (const fn of listeners.get(event.type) ?? []) {
              fn(event);
            }
            return true;
          }),
        } as Record<string, unknown>,
      };
    };

    const makeDetail = (overrides?: {
      getAddress?: ReturnType<typeof vi.fn>;
      signTransaction?: ReturnType<typeof vi.fn>;
    }) =>
      Object.freeze({
        info: Object.freeze({
          uuid: "12345678-1234-4234-8234-1234567890ab",
          name: TURQ_WALLET_NAME,
          icon: TURQ_WALLET_ICON_DATA_URI,
          rdns: TURQ_WALLET_RDNS,
          version: "0.1.6",
        }),
        provider: Object.freeze({
          getAddress:
            overrides?.getAddress ??
            vi.fn(async () => ({
              address: "CSEP60ACCOUNT",
              publicKeyHex: "ab".repeat(32),
              network: "stellar:testnet",
            })),
          getNetwork: vi.fn(async () => ({
            network: "TESTNET",
            networkPassphrase: "Test SDF Network ; September 2015",
          })),
          signTransaction:
            overrides?.signTransaction ??
            vi.fn(async () => ({
              signedTxXdr: "AAAA_SEP60_SIGNED",
              signerAddress: "CSEP60ACCOUNT",
              minResourceFeeStroops: "32100",
            })),
          signAuthEntry: vi.fn(async () => ({ signedAuthEntry: "AAAA" })),
          signMessage: vi.fn(async () => ({ signedMessage: "BBBB" })),
        }),
      });

    try {
      // 1. SEP-60-only environment (no window.turq)
      const sep60Only = createWindowTarget();
      const sep60Detail = makeDetail();
      sep60Only.win.addEventListener = vi.fn((type: string, cb: (event: Event) => void) => {
        let set = sep60Only.listeners.get(type);
        if (!set) {
          set = new Set();
          sep60Only.listeners.set(type, set);
        }
        set.add(cb);
      });
      vi.stubGlobal("window", sep60Only.win);

      expect(isExtensionInstalled()).toBe(false);
      (sep60Only.win.dispatchEvent as ReturnType<typeof vi.fn>).mockImplementation(
        (event: Event) => {
          for (const fn of sep60Only.listeners.get(event.type) ?? []) {
            fn(event);
          }
          if (event.type === SEP60_REQUEST_PROVIDER) {
            for (const fn of sep60Only.listeners.get(SEP60_ANNOUNCE_PROVIDER) ?? []) {
              fn({ type: SEP60_ANNOUNCE_PROVIDER, detail: sep60Detail } as unknown as Event);
            }
          }
          return true;
        },
      );

      expect(await waitForExtensionProvider(50)).toBe(true);
      expect(isExtensionInstalled()).toBe(true);
      await expect(connectWallet("extension")).resolves.toEqual({
        cAddress: "CSEP60ACCOUNT",
        publicKeyHex: "ab".repeat(32),
        network: "stellar:testnet",
      });
      await expect(
        signPulseTransaction({
          mode: "extension",
          unsignedXdr: "AAAA_UNSIGNED",
          summary: "Deposit 1 XLM",
          address: "CSEP60ACCOUNT",
        }),
      ).resolves.toEqual({
        cAddress: "CSEP60ACCOUNT",
        signedXdr: "AAAA_SEP60_SIGNED",
        minResourceFeeStroops: "32100",
      });

      // 2. Both SEP-60 and window.turq present -> SEP-60 preferred
      const legacyConnect = vi.fn(async () => ({
        cAddress: "CLEGACY",
        publicKeyHex: "cd".repeat(32),
        network: "stellar:testnet",
      }));
      const legacySign = vi.fn(async () => ({
        cAddress: "CLEGACY",
        signedXdr: "AAAA_LEGACY",
        minResourceFeeStroops: "100",
      }));
      const both = createWindowTarget();
      both.win.turq = { isTurq: true, connect: legacyConnect, signTransaction: legacySign };
      const preferredDetail = makeDetail();
      vi.stubGlobal("window", both.win);
      (both.win.dispatchEvent as ReturnType<typeof vi.fn>).mockImplementation((event: Event) => {
        if (event.type === SEP60_REQUEST_PROVIDER) {
          for (const fn of both.listeners.get(SEP60_ANNOUNCE_PROVIDER) ?? []) {
            fn({ type: SEP60_ANNOUNCE_PROVIDER, detail: preferredDetail } as unknown as Event);
          }
        }
        return true;
      });
      const connectedBoth = await connectWallet("extension");
      expect(connectedBoth.cAddress).toBe("CSEP60ACCOUNT");
      expect(legacyConnect).not.toHaveBeenCalled();
      await signPulseTransaction({
        mode: "extension",
        unsignedXdr: "AAAA_UNSIGNED",
        summary: "Deposit",
        address: "CSEP60ACCOUNT",
      });
      expect(legacySign).not.toHaveBeenCalled();

      // 3. Legacy window.turq-only environment (live Microsoft Edge v0.1.6 fallback)
      const legacyOnly = createWindowTarget();
      legacyOnly.win.turq = {
        isTurq: true,
        connect: legacyConnect,
        signTransaction: legacySign,
      };
      vi.stubGlobal("window", legacyOnly.win);
      expect(isExtensionInstalled()).toBe(true);
      await expect(connectWallet("extension")).resolves.toMatchObject({ cAddress: "CLEGACY" });
      await expect(
        signPulseTransaction({
          mode: "extension",
          unsignedXdr: "AAAA_UNSIGNED",
          summary: "Deposit",
        }),
      ).resolves.toMatchObject({ signedXdr: "AAAA_LEGACY" });
      expect(legacyConnect).toHaveBeenCalledTimes(1);
      expect(legacySign).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
