import { afterEach, describe, expect, it, vi } from "vitest";
import { turqApi } from "@/lib/api-client";

describe("apps/web api-client wiring", () => {
  const originalEndpoints = (
    globalThis as { window?: { __TURQ_ENDPOINTS__?: { apiUrl?: string } } }
  ).window?.__TURQ_ENDPOINTS__;

  afterEach(() => {
    vi.restoreAllMocks();
    if (typeof window !== "undefined") {
      if (originalEndpoints === undefined) {
        delete window.__TURQ_ENDPOINTS__;
      } else {
        window.__TURQ_ENDPOINTS__ = originalEndpoints;
      }
    } else {
      vi.unstubAllGlobals();
    }
  });

  it("routes requests through window.__TURQ_ENDPOINTS__.apiUrl when set", async () => {
    vi.stubGlobal("window", {
      __TURQ_ENDPOINTS__: { apiUrl: "https://custom-api.example.com/" },
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "ok", network: "testnet", rpc_healthy: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await turqApi.getHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://custom-api.example.com/api/v1/health",
    );
  });

  it("falls back to NEXT_PUBLIC_TURQ_API_URL or localhost when runtime override is absent", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "ok", network: "testnet", rpc_healthy: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await turqApi.getHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const expectedBase = (process.env.NEXT_PUBLIC_TURQ_API_URL ?? "http://127.0.0.1:4000").replace(
      /\/$/,
      "",
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${expectedBase}/api/v1/health`);
  });
});
