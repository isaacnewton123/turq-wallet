import { afterEach, describe, expect, it } from "vitest";
import { getPreconnectOrigins, resolveRequestOrigin } from "@/lib/runtime-config";

const ORIGINAL_API_URL = process.env.NEXT_PUBLIC_TURQ_API_URL;
const ORIGINAL_RPC_URL = process.env.NEXT_PUBLIC_STELLAR_RPC_URL;

function restoreEnv(): void {
  if (ORIGINAL_API_URL === undefined) {
    delete process.env.NEXT_PUBLIC_TURQ_API_URL;
  } else {
    process.env.NEXT_PUBLIC_TURQ_API_URL = ORIGINAL_API_URL;
  }

  if (ORIGINAL_RPC_URL === undefined) {
    delete process.env.NEXT_PUBLIC_STELLAR_RPC_URL;
  } else {
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = ORIGINAL_RPC_URL;
  }
}

describe("getPreconnectOrigins", () => {
  afterEach(() => {
    restoreEnv();
  });

  it("returns normalized cross-origin API and Soroban RPC origins in order", () => {
    process.env.NEXT_PUBLIC_TURQ_API_URL = "https://api.turqwallet.xyz:443/v1/";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "https://soroban-testnet.stellar.org/rpc?foo=bar";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([
      "https://api.turqwallet.xyz",
      "https://soroban-testnet.stellar.org",
    ]);
  });

  it("filters out loopback defaults and localhost variants", () => {
    delete process.env.NEXT_PUBLIC_TURQ_API_URL;
    delete process.env.NEXT_PUBLIC_STELLAR_RPC_URL;

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([
      "https://soroban-testnet.stellar.org",
    ]);

    process.env.NEXT_PUBLIC_TURQ_API_URL = "http://localhost:4000";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "http://[::1]:8000/soroban/rpc";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([]);
  });

  it("filters out origins matching the current app origin without prefix false positives", () => {
    process.env.NEXT_PUBLIC_TURQ_API_URL = "https://app.turqwallet.xyz:443/api";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "https://app.turqwallet.xyz.example.net/rpc";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([
      "https://app.turqwallet.xyz.example.net",
    ]);
  });

  it("deduplicates identical origins in order", () => {
    process.env.NEXT_PUBLIC_TURQ_API_URL = "https://rpc.turqwallet.xyz/api";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "https://rpc.turqwallet.xyz/soroban";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([
      "https://rpc.turqwallet.xyz",
    ]);
  });

  it("skips malformed URLs and non-HTTP(S) schemes safely", () => {
    process.env.NEXT_PUBLIC_TURQ_API_URL = "not-a-valid-url";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "javascript:alert(1)";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([]);

    process.env.NEXT_PUBLIC_TURQ_API_URL = "ftp://files.turqwallet.xyz";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "data:text/plain,hello";

    expect(getPreconnectOrigins("https://app.turqwallet.xyz")).toEqual([]);
  });

  it("handles missing or invalid currentOrigin without throwing", () => {
    process.env.NEXT_PUBLIC_TURQ_API_URL = "https://api.turqwallet.xyz";
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL = "https://soroban-testnet.stellar.org";

    expect(getPreconnectOrigins(undefined)).toEqual([
      "https://api.turqwallet.xyz",
      "https://soroban-testnet.stellar.org",
    ]);
    expect(getPreconnectOrigins("not-a-url")).toEqual([
      "https://api.turqwallet.xyz",
      "https://soroban-testnet.stellar.org",
    ]);
  });
});

describe("resolveRequestOrigin", () => {
  it("resolves origin from x-forwarded-host and x-forwarded-proto headers", () => {
    const headers = new Headers({
      "x-forwarded-host": "app.turqwallet.xyz, proxy.internal",
      "x-forwarded-proto": "https, http",
      host: "127.0.0.1:3000",
    });

    expect(resolveRequestOrigin(headers, "https://fallback.turqwallet.xyz")).toBe(
      "https://app.turqwallet.xyz",
    );
  });

  it("falls back to host header and defaults protocol to https for non-loopback and http for loopback", () => {
    const headers = new Headers({
      host: "staging.turqwallet.xyz",
    });

    expect(resolveRequestOrigin(headers, "https://app.turqwallet.xyz")).toBe(
      "https://staging.turqwallet.xyz",
    );

    expect(
      resolveRequestOrigin(new Headers({ host: "localhost:3000" }), "https://app.turqwallet.xyz"),
    ).toBe("http://localhost:3000");
    expect(
      resolveRequestOrigin(new Headers({ host: "127.0.0.1:3000" }), "https://app.turqwallet.xyz"),
    ).toBe("http://127.0.0.1:3000");
  });

  it("falls back to metadataBase origin when host headers are missing or malformed", () => {
    expect(resolveRequestOrigin(new Headers(), "https://app.turqwallet.xyz")).toBe(
      "https://app.turqwallet.xyz",
    );
    expect(
      resolveRequestOrigin(
        new Headers({ host: "invalid host name" }),
        "https://app.turqwallet.xyz",
      ),
    ).toBe("https://app.turqwallet.xyz");
  });
});
