import { describe, expect, it, vi } from "vitest";
import {
  SEP60_ANNOUNCE_PROVIDER,
  SEP60_REQUEST_PROVIDER,
  STELLAR_PUBLIC_NETWORK_PASSPHRASE,
  STELLAR_TESTNET_NETWORK_PASSPHRASE,
  TURQ_WALLET_ICON_DATA_URI,
  TURQ_WALLET_NAME,
  TURQ_WALLET_RDNS,
  base64ToHex,
  buildCallbackResultUrl,
  createSep43Error,
  createSep60Discovery,
  decodeConnectRequestParam,
  encodeConnectPayload,
  hexToBase64,
  isReservedAdminDomain,
  isValidSep60IconDataUri,
  isValidSep60ProviderDetail,
  isValidSep60Rdns,
  mapPassphraseToSep43Network,
  mapTurqRpcErrorToSep43,
  parseValidHttpOrigin,
  resolveOffchainSignMessageDomain,
  resolvePopupReplyTarget,
  validateCallbackUrl,
  validateIncomingPostMessageRequest,
  type StellarProvider,
  type TurqConnectRequestPayload,
} from "../turq-connect";
import { isLoopbackHostname, isLoopbackHttpUrl, isValidHttpEndpointUrl } from "../url-origin";

describe("Turq Connect protocol & security validation", () => {
  it("encodes and decodes base64url request payloads cleanly", () => {
    const encoded = encodeConnectPayload({
      method: "turq:sign_message",
      origin: "https://dex.example",
      appName: "Sample DEX",
      message: "Sign in to Sample DEX",
    });
    const decoded = decodeConnectRequestParam(encoded);
    expect(decoded.method).toBe("turq:sign_message");
    expect(decoded.appName).toBe("Sample DEX");
    expect(decoded.message).toBe("Sign in to Sample DEX");
  });

  it("accepts https and localhost callbacks while rejecting unsafe schemes", () => {
    expect(validateCallbackUrl("https://dapp.example/cb")).toBe("https://dapp.example/cb");
    expect(validateCallbackUrl("http://localhost:3005/cb")).toBe("http://localhost:3005/cb");
    expect(validateCallbackUrl("http://127.0.0.1:8080/done")).toBe("http://127.0.0.1:8080/done");

    expect(() => validateCallbackUrl("javascript:alert(1)")).toThrow();
    expect(() => validateCallbackUrl("data:text/html,hi")).toThrow();
    expect(() => validateCallbackUrl("http://evil.example/steal")).toThrow();
  });

  it("attaches fragment-encoded turq_result without leaking into query params", () => {
    const url = buildCallbackResultUrl("https://dapp.example/cb?session=1", {
      cAddress: "C123",
    });
    expect(url).toContain("https://dapp.example/cb?session=1#turq_result=");
  });

  it("validates only http/https origins and rejects null or unsafe origins", () => {
    expect(parseValidHttpOrigin("https://pulse.turqwallet.xyz")).toBe(
      "https://pulse.turqwallet.xyz",
    );
    expect(parseValidHttpOrigin("http://localhost:3200/path")).toBe("http://localhost:3200");
    expect(parseValidHttpOrigin("null")).toBeNull();
    expect(parseValidHttpOrigin("")).toBeNull();
    expect(parseValidHttpOrigin("javascript:alert(1)")).toBeNull();
    expect(parseValidHttpOrigin("file:///tmp/test.html")).toBeNull();
    expect(parseValidHttpOrigin("chrome-extension://abcdef")).toBeNull();
  });

  it("ignores postMessage events from non-opener windows or invalid origins", () => {
    const opener = {} as WindowProxy;
    const attacker = {} as WindowProxy;
    const validData = {
      jsonrpc: "2.0",
      id: "req-1",
      method: "turq:sign_message",
      params: { appName: "TurqPulse", message: "INITIAL_INERT_MARKER" },
    };

    expect(
      validateIncomingPostMessageRequest({
        eventSource: attacker,
        eventOrigin: "https://pulse.turqwallet.xyz",
        eventData: validData,
        opener,
        urlPayload: null,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "https://pulse.turqwallet.xyz",
        eventData: validData,
        opener: null,
        urlPayload: null,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "null",
        eventData: validData,
        opener,
        urlPayload: null,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "chrome-extension://abcdef",
        eventData: validData,
        opener,
        urlPayload: null,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();
  });

  it("locks the first valid opener postMessage and rejects subsequent overwrites", () => {
    const opener = {} as WindowProxy;
    const first = validateIncomingPostMessageRequest({
      eventSource: opener,
      eventOrigin: "https://pulse.turqwallet.xyz",
      eventData: {
        jsonrpc: "2.0",
        id: "rpc-1",
        method: "turq:sign_message",
        params: { appName: "TurqPulse", message: "INITIAL_INERT_MARKER" },
      },
      opener,
      urlPayload: null,
      urlParseError: null,
      lockedRequest: null,
      isTerminalState: false,
    });

    expect(first).not.toBeNull();
    expect(first?.rpcId).toBe("rpc-1");
    expect(first?.origin).toBe("https://pulse.turqwallet.xyz");
    expect(first?.payload.message).toBe("INITIAL_INERT_MARKER");

    const second = validateIncomingPostMessageRequest({
      eventSource: opener,
      eventOrigin: "https://pulse.turqwallet.xyz",
      eventData: {
        jsonrpc: "2.0",
        id: "rpc-2",
        method: "turq:sign_message",
        params: { appName: "TurqPulse", message: "SWAPPED_INERT_MARKER" },
      },
      opener,
      urlPayload: null,
      urlParseError: null,
      lockedRequest: first,
      isTerminalState: false,
    });

    expect(second).toBeNull();
  });

  it("enforces exact origin, rpcId, method, and payload match against ?request= query payloads", () => {
    const opener = {} as WindowProxy;
    const urlPayload: TurqConnectRequestPayload = {
      rpcId: "pulse_123",
      method: "turq:sign_transaction",
      origin: "https://pulse.turqwallet.xyz",
      appName: "TurqPulse",
      unsignedXdr: "AAAA_UNSIGNED_TX",
      networkPassphrase: "Test SDF Network ; September 2015",
      summary: "Deposit 10 XLM",
    };

    // Matching TurqPulse handshake succeeds once
    const matched = validateIncomingPostMessageRequest({
      eventSource: opener,
      eventOrigin: "https://pulse.turqwallet.xyz",
      eventData: {
        jsonrpc: "2.0",
        id: "pulse_123",
        method: "turq:sign_transaction",
        params: {
          appName: "TurqPulse",
          origin: "https://pulse.turqwallet.xyz",
          unsignedXdr: "AAAA_UNSIGNED_TX",
          networkPassphrase: "Test SDF Network ; September 2015",
          summary: "Deposit 10 XLM",
        },
      },
      opener,
      urlPayload,
      urlParseError: null,
      lockedRequest: null,
      isTerminalState: false,
    });
    expect(matched).not.toBeNull();
    expect(matched?.rpcId).toBe("pulse_123");

    // Mismatched origin rejected
    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "https://evil.example",
        eventData: {
          jsonrpc: "2.0",
          id: "pulse_123",
          method: "turq:sign_transaction",
          params: {
            appName: "TurqPulse",
            unsignedXdr: "AAAA_UNSIGNED_TX",
            networkPassphrase: "Test SDF Network ; September 2015",
            summary: "Deposit 10 XLM",
          },
        },
        opener,
        urlPayload,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    // Mismatched rpcId rejected
    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "https://pulse.turqwallet.xyz",
        eventData: {
          jsonrpc: "2.0",
          id: "swap-test-1",
          method: "turq:sign_transaction",
          params: {
            appName: "TurqPulse",
            unsignedXdr: "AAAA_UNSIGNED_TX",
            networkPassphrase: "Test SDF Network ; September 2015",
            summary: "Deposit 10 XLM",
          },
        },
        opener,
        urlPayload,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    // Mutated unsignedXdr rejected
    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "https://pulse.turqwallet.xyz",
        eventData: {
          jsonrpc: "2.0",
          id: "pulse_123",
          method: "turq:sign_transaction",
          params: {
            appName: "TurqPulse",
            unsignedXdr: "BBBB_EVIL_TX",
            networkPassphrase: "Test SDF Network ; September 2015",
            summary: "Deposit 10 XLM",
          },
        },
        opener,
        urlPayload,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();

    // Mutated method rejected
    expect(
      validateIncomingPostMessageRequest({
        eventSource: opener,
        eventOrigin: "https://pulse.turqwallet.xyz",
        eventData: {
          jsonrpc: "2.0",
          id: "pulse_123",
          method: "turq:sign_message",
          params: { appName: "TurqPulse", message: "SWAPPED_INERT_MARKER" },
        },
        opener,
        urlPayload,
        urlParseError: null,
        lockedRequest: null,
        isTerminalState: false,
      }),
    ).toBeNull();
  });

  it("resolves reply targets strictly to window.opener at a validated http/https origin", () => {
    const opener = {} as WindowProxy;
    const lockedRequest = {
      rpcId: "pulse_123",
      origin: "https://pulse.turqwallet.xyz",
      payload: { method: "turq:connect" as const, origin: "https://pulse.turqwallet.xyz" },
    };

    expect(
      resolvePopupReplyTarget({
        opener,
        lockedRequest,
        urlPayload: null,
      }),
    ).toEqual({
      target: opener,
      origin: "https://pulse.turqwallet.xyz",
      rpcId: "pulse_123",
    });

    expect(
      resolvePopupReplyTarget({
        opener: null,
        lockedRequest,
        urlPayload: null,
      }),
    ).toBeNull();

    expect(
      resolvePopupReplyTarget({
        opener,
        lockedRequest: { ...lockedRequest, origin: "null" },
        urlPayload: null,
      }),
    ).toBeNull();

    expect(
      resolvePopupReplyTarget({
        opener,
        lockedRequest: null,
        urlPayload: {
          rpcId: "pulse_456",
          method: "turq:connect",
          origin: "https://pulse.turqwallet.xyz/vault",
        },
      }),
    ).toEqual({
      target: opener,
      origin: "https://pulse.turqwallet.xyz",
      rpcId: "pulse_456",
    });
  });

  it("blocks reserved turq-admin: domains and invalid origins in off-chain message signing", () => {
    expect(isReservedAdminDomain("turq-admin:v1")).toBe(true);
    expect(isReservedAdminDomain("  TURQ-ADMIN:v1  ")).toBe(true);
    expect(isReservedAdminDomain("turq-admin:custom")).toBe(true);
    expect(isReservedAdminDomain("https://pulse.turqwallet.xyz")).toBe(false);
    expect(isReservedAdminDomain("TurqPulse")).toBe(false);

    // Rejects reserved admin domain via appName
    expect(() =>
      resolveOffchainSignMessageDomain({
        appName: "turq-admin:v1",
      }),
    ).toThrow(/reserved/i);
    expect(() =>
      resolveOffchainSignMessageDomain({
        appName: "  TURQ-ADMIN:v2 ",
      }),
    ).toThrow(/reserved/i);

    // Rejects non-HTTP(S) requestOrigin instead of falling back to raw value
    expect(() =>
      resolveOffchainSignMessageDomain({
        requestOrigin: "turq-admin:v1",
      }),
    ).toThrow(/http/i);
    expect(() =>
      resolveOffchainSignMessageDomain({
        requestOrigin: "javascript:alert(1)",
      }),
    ).toThrow(/http/i);

    // Preserves valid origins and normal app names
    expect(
      resolveOffchainSignMessageDomain({
        postMessageOrigin: "https://pulse.turqwallet.xyz",
        appName: "turq-admin:v1",
      }),
    ).toBe("https://pulse.turqwallet.xyz");
    expect(
      resolveOffchainSignMessageDomain({
        callbackUrl: "https://dapp.example/callback?step=2",
      }),
    ).toBe("https://dapp.example");
    expect(
      resolveOffchainSignMessageDomain({
        requestOrigin: "https://dex.example/trade",
      }),
    ).toBe("https://dex.example");
    expect(
      resolveOffchainSignMessageDomain({
        appName: "Sample DEX",
      }),
    ).toBe("Sample DEX");
    expect(resolveOffchainSignMessageDomain({})).toBe("turqwallet.xyz");
  });

  it("validates HTTP endpoint URLs and loopback hostnames via shared url-origin helpers", () => {
    expect(isValidHttpEndpointUrl("https://api.turqwallet.xyz")).toBe(true);
    expect(isValidHttpEndpointUrl("  http://127.0.0.1:4000/  ")).toBe(true);
    expect(isValidHttpEndpointUrl("ftp://api.turqwallet.xyz")).toBe(false);
    expect(isValidHttpEndpointUrl("javascript:alert(1)")).toBe(false);
    expect(isValidHttpEndpointUrl("null")).toBe(false);
    expect(isValidHttpEndpointUrl("")).toBe(false);

    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("LOCALHOST")).toBe(true);
    expect(isLoopbackHostname("sub.localhost")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("api.turqwallet.xyz")).toBe(false);

    expect(isLoopbackHttpUrl("http://localhost:4000/api")).toBe(true);
    expect(isLoopbackHttpUrl("http://wallet.localhost:4000")).toBe(true);
    expect(isLoopbackHttpUrl("http://[::1]:4000")).toBe(true);
    expect(isLoopbackHttpUrl("https://api.turqwallet.xyz")).toBe(false);
    expect(isLoopbackHttpUrl("not-a-url")).toBe(false);
  });
});

function makeStubStellarProvider(): StellarProvider {
  return Object.freeze({
    getAddress: vi.fn(async () => ({ address: "CTURQ" })),
    getNetwork: vi.fn(async () => ({
      network: "TESTNET",
      networkPassphrase: STELLAR_TESTNET_NETWORK_PASSPHRASE,
    })),
    signTransaction: vi.fn(async () => ({ signedTxXdr: "AAAA" })),
    signAuthEntry: vi.fn(async () => ({ signedAuthEntry: "BBBB" })),
    signMessage: vi.fn(async () => ({ signedMessage: "CCCC" })),
  });
}

describe("SEP-60 wallet discovery and SEP-43 helpers", () => {
  it("embeds a valid 96x96 PNG icon data URI", () => {
    expect(TURQ_WALLET_ICON_DATA_URI.startsWith("data:image/png;base64,")).toBe(true);
    const decoded = Buffer.from(
      TURQ_WALLET_ICON_DATA_URI.slice("data:image/png;base64,".length),
      "base64",
    );
    expect(decoded.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(decoded.readUInt32BE(16)).toBe(96);
    expect(decoded.readUInt32BE(20)).toBe(96);
  });

  it("round-trips hex and base64 cleanly including 3,309-byte ML-DSA-65 signatures", () => {
    const rawHex = Array.from({ length: 3309 }, (_, i) =>
      ((i * 37 + 13) & 0xff).toString(16).padStart(2, "0"),
    ).join("");
    expect(rawHex).toHaveLength(6618);
    const b64 = hexToBase64(rawHex);
    expect(b64).toHaveLength(4412);
    expect(base64ToHex(b64)).toBe(rawHex);
    expect(hexToBase64("")).toBe("");
    expect(base64ToHex("")).toBe("");
    expect(() => hexToBase64("abc")).toThrow(/invalid hex/i);
    expect(() => hexToBase64("zzzz")).toThrow(/invalid hex/i);
  });

  it("maps network passphrases and Turq RPC errors to SEP-43 codes", () => {
    expect(mapPassphraseToSep43Network(STELLAR_TESTNET_NETWORK_PASSPHRASE)).toBe("TESTNET");
    expect(mapPassphraseToSep43Network(STELLAR_PUBLIC_NETWORK_PASSPHRASE)).toBe("PUBLIC");
    expect(mapPassphraseToSep43Network("Custom ; Passphrase", "LOCAL")).toBe("LOCAL");

    const explicit = createSep43Error(-3, "Bad request", ["detail"]);
    expect(explicit).toBeInstanceOf(Error);
    expect(explicit.code).toBe(-3);
    expect(explicit.ext).toEqual(["detail"]);
    expect(mapTurqRpcErrorToSep43(explicit)).toBe(explicit);

    expect(mapTurqRpcErrorToSep43({ code: 4001, message: "Declined" }).code).toBe(-4);
    expect(mapTurqRpcErrorToSep43({ code: 4100, message: "Disconnected" }).code).toBe(-4);
    expect(mapTurqRpcErrorToSep43({ code: -32601, message: "No method" }).code).toBe(-3);
    expect(mapTurqRpcErrorToSep43({ code: -32602, message: "Invalid params" }).code).toBe(-3);
    expect(mapTurqRpcErrorToSep43({ code: -32002, message: "Pending" }).code).toBe(-1);
    expect(mapTurqRpcErrorToSep43({ code: -32603, message: "Internal" }).code).toBe(-1);
    expect(mapTurqRpcErrorToSep43(new Error("Soroban RPC timeout")).code).toBe(-2);
    expect(mapTurqRpcErrorToSep43(new Error("Failed to fetch")).code).toBe(-2);
  });

  it("validates SEP-60 rdns, icon data URIs, and provider details strictly", () => {
    expect(isValidSep60Rdns(TURQ_WALLET_RDNS)).toBe(true);
    expect(isValidSep60Rdns("io.example.wallet-1")).toBe(true);
    expect(isValidSep60Rdns("singlelabel")).toBe(false);
    expect(isValidSep60Rdns("bad rdns.com")).toBe(false);
    expect(isValidSep60Rdns("")).toBe(false);

    expect(isValidSep60IconDataUri(TURQ_WALLET_ICON_DATA_URI)).toBe(true);
    expect(isValidSep60IconDataUri("data:image/svg+xml;base64,PHN2Zz4=")).toBe(true);
    expect(isValidSep60IconDataUri("https://turqwallet.xyz/icon.png")).toBe(false);
    expect(isValidSep60IconDataUri("data:text/html,<h1>x</h1>")).toBe(false);

    const provider = makeStubStellarProvider();
    const validDetail = Object.freeze({
      info: Object.freeze({
        uuid: "11111111-1111-4111-8111-111111111111",
        name: TURQ_WALLET_NAME,
        icon: TURQ_WALLET_ICON_DATA_URI,
        rdns: TURQ_WALLET_RDNS,
        version: "0.1.6",
      }),
      provider,
    });
    expect(isValidSep60ProviderDetail(validDetail)).toBe(true);
    expect(
      isValidSep60ProviderDetail({
        info: { ...validDetail.info, icon: "https://evil.example/icon.png" },
        provider,
      }),
    ).toBe(false);
    expect(
      isValidSep60ProviderDetail({
        info: { ...validDetail.info, rdns: "invalid" },
        provider,
      }),
    ).toBe(false);
    expect(
      isValidSep60ProviderDetail({
        info: validDetail.info,
        provider: { getAddress: provider.getAddress },
      }),
    ).toBe(false);
  });

  it("attaches sep0060:announceProvider before requesting, deduplicates uuid, and rejects spoofed collisions", async () => {
    const callOrder: string[] = [];
    const listeners = new Map<string, Set<(event: Event) => void>>();
    const providerA = makeStubStellarProvider();
    const providerSpoof = makeStubStellarProvider();
    const detailA = Object.freeze({
      info: Object.freeze({
        uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        name: TURQ_WALLET_NAME,
        icon: TURQ_WALLET_ICON_DATA_URI,
        rdns: TURQ_WALLET_RDNS,
        version: "0.1.6",
      }),
      provider: providerA,
    });
    const detailSpoof = Object.freeze({
      info: detailA.info,
      provider: providerSpoof,
    });

    const target = {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        callOrder.push(`add:${type}`);
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener: (type: string, listener: (event: Event) => void) => {
        listeners.get(type)?.delete(listener);
      },
      dispatchEvent: (event: Event) => {
        callOrder.push(`dispatch:${event.type}`);
        for (const fn of listeners.get(event.type) ?? []) {
          fn(event);
        }
        return true;
      },
    };

    const discovery = createSep60Discovery(target);
    const updates: number[] = [];
    const unsubscribe = discovery.subscribe((providers) => {
      updates.push(providers.length);
    });

    expect(callOrder).toEqual([
      `add:${SEP60_ANNOUNCE_PROVIDER}`,
      `dispatch:${SEP60_REQUEST_PROVIDER}`,
    ]);

    const announce = (detail: unknown) => {
      target.dispatchEvent({ type: SEP60_ANNOUNCE_PROVIDER, detail } as unknown as Event);
    };

    announce(detailA);
    announce(detailA);
    announce(detailSpoof);

    expect(discovery.getProviders()).toHaveLength(1);
    expect(discovery.findByRdns("XYZ.TURQWALLET")?.provider).toBe(providerA);
    expect(updates).toEqual([1]);

    const immediate = await discovery.waitForProviderByRdns(TURQ_WALLET_RDNS, 20);
    expect(immediate?.provider).toBe(providerA);
    unsubscribe();
    discovery.stop();

    // Late announcement resolution and timeout null check
    const lateDiscovery = createSep60Discovery(target);
    const latePromise = lateDiscovery.waitForProviderByRdns(TURQ_WALLET_RDNS, 100);
    setTimeout(() => announce(detailA), 5);
    const lateResolved = await latePromise;
    expect(lateResolved?.provider).toBe(providerA);
    lateDiscovery.stop();

    const emptyDiscovery = createSep60Discovery({});
    expect(await emptyDiscovery.waitForProviderByRdns(TURQ_WALLET_RDNS, 10)).toBeNull();
    emptyDiscovery.stop();
  });
});
