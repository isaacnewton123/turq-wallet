import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useWalletActions, useWalletAuth, useWalletData } from "../../context/wallet-context";
import { MOCK_C_ADDRESS, MOCK_FACTORY_ID } from "../platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../wallet-test-provider";

describe("createWalletTestSlices and WalletTestProvider", () => {
  it("provides unlocked defaults and merges caller overrides", async () => {
    const announceNotice = vi.fn();
    const slices = createWalletTestSlices({
      surface: "sidepanel",
      status: "locked",
      announceNotice,
    });

    expect(slices.surface).toBe("sidepanel");
    expect(slices.status).toBe("locked");
    expect(slices.identity?.c_address).toBe(MOCK_C_ADDRESS);
    expect(slices.factoryContractId).toBe(MOCK_FACTORY_ID);
    expect(slices.accountInfo?.deployed).toBe(true);
    expect(slices.approvals).toEqual([]);

    slices.announceNotice?.("info", "hello");
    expect(announceNotice).toHaveBeenCalledWith("info", "hello");
    await expect(slices.refreshHealth?.()).resolves.toBeNull();
    await expect(slices.requestTxApproval?.({} as never)).resolves.toBeNull();
  });

  it("renders consumers wrapped in WalletTestProvider with createWalletTestSlices", () => {
    function Probe() {
      const auth = useWalletAuth();
      const data = useWalletData();
      const actions = useWalletActions();
      return React.createElement(
        "span",
        null,
        `${auth.status}:${data.accountInfo?.c_address}:${typeof actions.lock}`,
      );
    }

    const html = renderToStaticMarkup(
      React.createElement(
        WalletTestProvider,
        { value: createWalletTestSlices() },
        React.createElement(Probe),
      ),
    );
    expect(html).toContain(`unlocked:${MOCK_C_ADDRESS}:function`);
  });
});
