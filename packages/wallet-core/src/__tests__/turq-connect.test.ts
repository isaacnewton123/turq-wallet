import { describe, expect, it } from "vitest";
import {
  buildCallbackResultUrl,
  decodeConnectRequestParam,
  encodeConnectPayload,
  isReservedAdminDomain,
  parseValidHttpOrigin,
  resolveOffchainSignMessageDomain,
  resolvePopupReplyTarget,
  validateCallbackUrl,
  validateIncomingPostMessageRequest,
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
