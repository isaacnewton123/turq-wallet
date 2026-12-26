import { describe, expect, it } from "vitest";
import {
  isAllowedDappOrigin,
  sealSessionPassphrase,
  unsealSessionPassphrase,
} from "@/lib/session-seal";

describe("extension session seal and origin checks", () => {
  it("seals and unseals passphrases via AES-256-GCM", async () => {
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase("my-vault-passphrase", 15, now);

    expect(envelope.ciphertextB64).not.toContain("my-vault-passphrase");
    expect(envelope.expiresAt).toBe(now + 15 * 60_000);

    const restored = await unsealSessionPassphrase(envelope, now + 60_000);
    expect(restored?.passphrase).toBe("my-vault-passphrase");
    expect(restored?.autoLockMinutes).toBe(15);

    const expired = await unsealSessionPassphrase(envelope, now + 15 * 60_000);
    expect(expired).toBeNull();
  });

  it("supports never-expiring session when autoLockMinutes is 0", async () => {
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase("long-session", 0, now);
    expect(envelope.expiresAt).toBe(0);
    const restored = await unsealSessionPassphrase(envelope, now + 86_400_000);
    expect(restored?.passphrase).toBe("long-session");
  });

  it("rejects tampered ciphertext", async () => {
    const envelope = await sealSessionPassphrase("secret", 10);
    const tampered = { ...envelope, ivB64: btoa("123456789012") };
    expect(await unsealSessionPassphrase(tampered)).toBeNull();
  });

  it("restricts dApp origins to http and https", () => {
    expect(isAllowedDappOrigin("https://app.turqwallet.xyz/swap?x=1")).toBe(
      "https://app.turqwallet.xyz",
    );
    expect(isAllowedDappOrigin("http://127.0.0.1:4123/test")).toBe("http://127.0.0.1:4123");
    expect(isAllowedDappOrigin("chrome-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("moz-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("file:///tmp/index.html")).toBeNull();
    expect(isAllowedDappOrigin("javascript:alert(1)")).toBeNull();
    expect(isAllowedDappOrigin(undefined)).toBeNull();
  });
});
