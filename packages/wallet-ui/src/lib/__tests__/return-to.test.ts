import { describe, expect, it } from "vitest";
import { buildOnboardingSetupHref, validateSafeReturnTo } from "../return-to";

describe("validateSafeReturnTo", () => {
  it("accepts allowed same-origin review routes with query strings and hashes", () => {
    expect(validateSafeReturnTo("/connect")).toBe("/connect");
    expect(validateSafeReturnTo("/connect?request=abc123")).toBe("/connect?request=abc123");
    expect(
      validateSafeReturnTo("/connect?request=abc123&callback=https%3A%2F%2Fpulse.turqwallet.xyz"),
    ).toBe("/connect?request=abc123&callback=https%3A%2F%2Fpulse.turqwallet.xyz");
    expect(validateSafeReturnTo("/sign")).toBe("/sign");
    expect(validateSafeReturnTo("/sign?request=eyJtZXRob2QiOiJzaWduIn0#review")).toBe(
      "/sign?request=eyJtZXRob2QiOiJzaWduIn0#review",
    );
    expect(validateSafeReturnTo("/pair/pair_123")).toBe("/pair/pair_123");
    expect(validateSafeReturnTo("/pair/pair_123?code=ABCD-1234")).toBe(
      "/pair/pair_123?code=ABCD-1234",
    );
    expect(validateSafeReturnTo("/approve/apr_456")).toBe("/approve/apr_456");
  });

  it("rejects empty, non-string, and non-review paths", () => {
    expect(validateSafeReturnTo(null)).toBeNull();
    expect(validateSafeReturnTo(undefined)).toBeNull();
    expect(validateSafeReturnTo("")).toBeNull();
    expect(validateSafeReturnTo("/")).toBeNull();
    expect(validateSafeReturnTo("/settings")).toBeNull();
    expect(validateSafeReturnTo("/send")).toBeNull();
    expect(validateSafeReturnTo("/agents")).toBeNull();
    expect(validateSafeReturnTo("/explore")).toBeNull();
    expect(validateSafeReturnTo("/connect-evil")).toBeNull();
    expect(validateSafeReturnTo("/signature")).toBeNull();
    expect(validateSafeReturnTo("/pair")).toBeNull();
    expect(validateSafeReturnTo("/pair/")).toBeNull();
    expect(validateSafeReturnTo("/approve")).toBeNull();
    expect(validateSafeReturnTo("/approve/")).toBeNull();
  });

  it("rejects external schemes, protocol-relative URLs, backslashes, control chars, and traversal", () => {
    expect(validateSafeReturnTo("https://evil.example/connect")).toBeNull();
    expect(validateSafeReturnTo("http://evil.example/sign")).toBeNull();
    expect(validateSafeReturnTo("javascript:alert(1)")).toBeNull();
    expect(validateSafeReturnTo("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(validateSafeReturnTo("//evil.example/connect")).toBeNull();
    expect(validateSafeReturnTo("//evil.example")).toBeNull();
    expect(validateSafeReturnTo("/\\evil.example/connect")).toBeNull();
    expect(validateSafeReturnTo("/connect\\evil")).toBeNull();
    expect(validateSafeReturnTo("/connect/../settings")).toBeNull();
    expect(validateSafeReturnTo("/pair/../settings")).toBeNull();
    expect(validateSafeReturnTo("/approve/..")).toBeNull();
    expect(validateSafeReturnTo(" /connect")).toBeNull();
    expect(validateSafeReturnTo("/connect ")).toBeNull();
    expect(validateSafeReturnTo("/connect\n?request=abc")).toBeNull();
    expect(validateSafeReturnTo("/connect\r\n")).toBeNull();
    expect(validateSafeReturnTo("\t/connect")).toBeNull();
  });
});

describe("buildOnboardingSetupHref", () => {
  it("encodes valid review paths into /?returnTo=...", () => {
    const connectPath = "/connect?request=abc123&callback=https%3A%2F%2Fpulse.turqwallet.xyz";
    const href = buildOnboardingSetupHref(connectPath);
    expect(href).toBe(`/?returnTo=${encodeURIComponent(connectPath)}`);

    // Round-trip through URLSearchParams matches the original fullPath
    const params = new URLSearchParams(href.slice(2));
    expect(validateSafeReturnTo(params.get("returnTo"))).toBe(connectPath);

    expect(buildOnboardingSetupHref("/pair/pair_123?code=ABCD-1234")).toBe(
      `/?returnTo=${encodeURIComponent("/pair/pair_123?code=ABCD-1234")}`,
    );
    expect(buildOnboardingSetupHref("/approve/apr_456")).toBe(
      `/?returnTo=${encodeURIComponent("/approve/apr_456")}`,
    );
  });

  it("falls back to / for non-review or invalid paths", () => {
    expect(buildOnboardingSetupHref("/")).toBe("/");
    expect(buildOnboardingSetupHref("/settings")).toBe("/");
    expect(buildOnboardingSetupHref("https://evil.example/connect")).toBe("/");
    expect(buildOnboardingSetupHref("//evil.example/connect")).toBe("/");
    expect(buildOnboardingSetupHref(null)).toBe("/");
  });
});
