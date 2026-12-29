import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatBalanceDisplay,
  formatStroopsExact,
  isValidContractAddress,
  parseUnits7ToStroops,
} from "../format";
import { buildVaultArgs, submitSponsoredTx } from "../pulse-chain";
import { DEFAULT_PULSE_CONTRACT_ID, NATIVE_XLM_SAC_TESTNET, stellarExpertTxUrl } from "../constants";
import { connectWallet } from "../turq-wallet-client";

describe("TurqPulse savings helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses and formats 7-decimal stroop amounts precisely", () => {
    expect(parseUnits7ToStroops("10")).toBe(100_000_000n);
    expect(parseUnits7ToStroops("12.3456789")).toBe(123_456_789n);
    expect(formatStroopsExact(123_456_789n)).toBe("12.3456789");
    expect(formatBalanceDisplay(100_000_000n)).toBe("10.00");
    expect(formatBalanceDisplay(1_234_500_000n)).toBe("123.45");
    expect(() => parseUnits7ToStroops("0")).toThrow();
    expect(() => parseUnits7ToStroops("-5")).toThrow();
    expect(() => parseUnits7ToStroops("1.12345678")).toThrow();
  });

  it("encodes valid Soroban vault ScVal arguments", () => {
    expect(isValidContractAddress(DEFAULT_PULSE_CONTRACT_ID)).toBe(true);
    expect(isValidContractAddress("GINVALID")).toBe(false);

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
    expect(result.explorerUrl).toBe(stellarExpertTxUrl(hash));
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
            result: { cAddress: "CTEST", publicKeyHex: "ab".repeat(32), network: "stellar:testnet" },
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
            result: { cAddress: "CTEST2", publicKeyHex: "cd".repeat(32), network: "stellar:testnet" },
          },
        } as unknown as MessageEvent);
      }
      await p2;
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
