import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlatformAdapterProvider } from "../../context/platform-adapter";
import { findElement } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeAccountInfo } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";
import { MigrationDestinationCard } from "../migration-destination-card";

const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const OTHER_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

describe("MigrationDestinationCard", () => {
  let env: FakeDomMountEnv<Root>;

  beforeEach(() => {
    env = createFakeDomMount<Root>({ createRoot, act });
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("displays the matching XLM and custom SAC balances from WalletDataContext", () => {
    const adapter = createMockPlatformAdapter();
    const nativeXlmSac = adapter.services.stroops.NATIVE_XLM_SAC_TESTNET;
    const accountInfo = makeAccountInfo({
      balances: [
        {
          asset: "XLM",
          sac_address: nativeXlmSac,
          amount_stroops: "125000000",
          display: "12.5000000 XLM",
        },
        {
          asset: "USDC",
          sac_address: USDC_SAC,
          amount_stroops: "420000000",
          display: "42.0000000 USDC",
        },
      ],
    });

    act(() => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices({ accountInfo })}>
            <MigrationDestinationCard selectedAssetSac={nativeXlmSac} selectedAssetCode="XLM" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const balanceEl = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-balance",
    );
    expect(balanceEl?.textContent).toBe("12.50 XLM");

    // Switch to custom SAC asset
    act(() => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices({ accountInfo })}>
            <MigrationDestinationCard selectedAssetSac={USDC_SAC} selectedAssetCode="USDC" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const usdcBalanceEl = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-balance",
    );
    expect(usdcBalanceEl?.textContent).toBe("42.00 USDC");
  });

  it("shows 0 balance for assets not yet held and em-dash when accountInfo is null", () => {
    const adapter = createMockPlatformAdapter();
    const accountInfo = makeAccountInfo({ balances: [] });

    act(() => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices({ accountInfo })}>
            <MigrationDestinationCard selectedAssetSac={OTHER_SAC} selectedAssetCode="CORP" />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const zeroBalanceEl = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-balance",
    );
    expect(zeroBalanceEl?.textContent).toBe("0.00 CORP");

    act(() => {
      env.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={createWalletTestSlices({ accountInfo: null })}>
            <MigrationDestinationCard
              selectedAssetSac={OTHER_SAC}
              selectedAssetCode="CORP"
              isRefreshing
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const card = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-card",
    );
    const nullBalanceEl = findElement(
      env.container,
      (el) => el.getAttribute("data-testid") === "migration-destination-balance",
    );
    expect(nullBalanceEl?.textContent).toBe("—");
    expect(card?.textContent).toContain("updating…");
  });
});
