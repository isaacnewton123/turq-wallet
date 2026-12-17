import { describe, expect, it } from "vitest";
import {
  buildCallbackResultUrl,
  decodeConnectRequestParam,
  encodeConnectPayload,
  validateCallbackUrl,
} from "@/lib/turq-connect";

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
});
