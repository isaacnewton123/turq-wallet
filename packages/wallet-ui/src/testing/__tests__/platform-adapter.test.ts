import { describe, expect, it, vi } from "vitest";
import {
  MOCK_C_ADDRESS,
  createMockPlatformAdapter,
  createRenderIsolationHarness,
  makeAccountInfo,
  makeApproval,
  makeIdentity,
  makeSseEvent,
} from "../platform-adapter";

describe("shared mock PlatformAdapter factory", () => {
  it("builds a complete PlatformAdapter with partial overrides", async () => {
    const push = vi.fn();
    const listTokens = vi.fn(async () => []);

    const adapter = createMockPlatformAdapter({
      navigation: { pathname: "/agents", push },
      surface: { surface: "tab", isCompact: true },
      services: {
        api: { listTokens },
        runtime: { getWebAppUrl: () => "http://127.0.0.1:3000" },
      },
    });

    expect(adapter.navigation.pathname).toBe("/agents");
    expect(adapter.navigation.fullPath).toBe("/agents");
    adapter.navigation.push("/send");
    expect(push).toHaveBeenCalledWith("/send");

    expect(adapter.surface).toEqual({ surface: "tab", isCompact: true });
    expect(adapter.services.runtime.getWebAppUrl()).toBe("http://127.0.0.1:3000");
    expect(adapter.services.runtime.getTurqApiBaseUrl()).toBe("http://127.0.0.1:4000");

    await adapter.services.api.listTokens(
      MOCK_C_ADDRESS,
      adapter.services.cryptoWorker.signAdminProof,
    );
    expect(listTokens).toHaveBeenCalledTimes(1);
    expect(adapter.services.stroops.NATIVE_XLM_SAC_TESTNET).toBeTruthy();
  });

  it("keeps services, surface, and assets referentially stable across render-isolation makeAdapter calls", async () => {
    const harness = createRenderIsolationHarness();
    const first = harness.makeAdapter("/");
    const second = harness.makeAdapter("/explore", "q=pulse");

    expect(first.navigation.fullPath).toBe("/");
    expect(second.navigation.fullPath).toBe("/explore?q=pulse");
    expect(second.navigation.searchParams.get("q")).toBe("pulse");

    expect(second.services).toBe(first.services);
    expect(second.surface).toBe(first.surface);
    expect(second.assets).toBe(first.assets);

    const updatedAccount = makeAccountInfo({ is_frozen: true });
    const updatedApprovals = [makeApproval("apr_1")];
    harness.setNextData({ account: updatedAccount, approvals: updatedApprovals });

    expect(await first.services.api.getAccount(MOCK_C_ADDRESS)).toBe(updatedAccount);
    expect(
      await first.services.api.listApprovals(
        MOCK_C_ADDRESS,
        first.services.cryptoWorker.signAdminProof,
      ),
    ).toBe(updatedApprovals);

    const received: string[] = [];
    const unsubscribe = first.services.api.subscribeApprovalStream(
      MOCK_C_ADDRESS,
      first.services.cryptoWorker.signAdminProof,
      (ev) => received.push(`${ev.approval_id}:${ev.summary}`),
    );
    harness.triggerSse(makeSseEvent("apr_1", "Transfer 1 XLM"));
    expect(received).toEqual(["apr_1:Transfer 1 XLM"]);
    unsubscribe();
    harness.triggerSse(makeSseEvent("apr_2", "Ignored after unsubscribe"));
    expect(received).toEqual(["apr_1:Transfer 1 XLM"]);

    expect(makeIdentity().c_address).toBe(MOCK_C_ADDRESS);
  });
});
