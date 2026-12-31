import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Networks } from "@stellar/stellar-sdk";
import { SorobanTransactionReviewRows } from "@turq/wallet-ui";
import { renderAsyncClientMarkup } from "@turq/wallet-ui/testing/review-test-mocks";
import {
  TEST_RELAYER_G,
  makeDangerRotateSignerTxXdr,
} from "@turq/wallet-ui/testing/soroban-fixtures";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import {
  STELLAR_TESTNET_PASSPHRASE,
  deriveBootstrapFactoryId,
  inspectSorobanTransactionEnvelopeXdr,
} from "@turq/wallet-core";
import { resolvePendingDappRequest } from "@/lib/extension-bridge";
import type { PendingDappApproval } from "@/lib/extension-types";

vi.mock("@/lib/extension-bridge", () => ({
  getPendingDappRequest: vi.fn(),
  resolvePendingDappRequest: vi.fn().mockResolvedValue(undefined),
}));

const WALLET_C = deriveBootstrapFactoryId(TEST_RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

vi.mock("@turq/wallet-ui/full-approval-screen", async (importOriginal) => {
  const [actual, { MockFullReviewScaffold }] = await Promise.all([
    importOriginal<typeof import("@turq/wallet-ui/full-approval-screen")>(),
    import("@turq/wallet-ui/testing/review-test-mocks"),
  ]);
  return {
    ...actual,
    FullReviewScaffold: MockFullReviewScaffold,
  };
});

vi.mock("@turq/wallet-ui/context/wallet-context", async (importOriginal) => {
  const [actual, { createUnlockedWalletContextMock }] = await Promise.all([
    importOriginal<typeof import("@turq/wallet-ui/context/wallet-context")>(),
    import("@turq/wallet-ui/testing/review-test-mocks"),
  ]);
  return {
    ...actual,
    ...createUnlockedWalletContextMock({
      walletCAddress: () => WALLET_C,
      announceNotice: vi.fn(),
    }),
  };
});

describe("ConfirmDappView turq:sign_transaction review & fail-closed checks", () => {
  it("renders danger banners, nested sub-invocation trees, confirmDanger, and UnverifiedAppSummaryNote", async () => {
    const unsignedXdr = makeDangerRotateSignerTxXdr({ walletCAddress: WALLET_C });

    const inspected = inspectSorobanTransactionEnvelopeXdr(unsignedXdr, {
      walletCAddress: WALLET_C,
      networkPassphrase: Networks.PUBLIC,
    });
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      const rowsHtml = renderToStaticMarkup(
        <SorobanTransactionReviewRows inspected={inspected.data} walletCAddress={WALLET_C} />,
      );
      expect(rowsHtml).toContain("Stellar Mainnet (Public) (Mismatch)");
      expect(rowsHtml).toContain("rotate_signer");
    }

    const request: PendingDappApproval = {
      reqId: "req-danger-1",
      origin: "https://evil.example",
      method: "turq:sign_transaction",
      params: {
        appName: "Evil Airdrop",
        unsignedXdr,
        networkPassphrase: Networks.PUBLIC,
        summary: "Claim free 500 XLM reward",
      },
      createdAt: "2026-12-29T00:00:00.000Z",
      expiresAt: Date.now() + 60_000,
    };

    const html = await renderAsyncClientMarkup(<ConfirmDappView initialRequest={request} />, {
      createRoot,
      act,
      windowOverrides: {
        location: { search: "" },
      },
    });

    expect(html).toContain("soroban-auth-risk-banners");
    expect(html).toContain("soroban-auth-risk-self_call_rotate_signer");
    expect(html).toContain("soroban-auth-risk-network_mismatch");
    expect(html).toContain("soroban-tx-auth-entries");
    expect(html).toContain("rotate_signer");
    expect(html).toContain("Your Smart Account");
    expect(html).toContain("App-provided note (unverified)");
    expect(html).toContain("Claim free 500 XLM reward");
    expect(html).toContain("bg-danger-container text-on-danger-container");
  });

  it("blocks approval and renders error alert on malformed unsignedXdr", async () => {
    const request: PendingDappApproval = {
      reqId: "req-malformed-1",
      origin: "https://evil.example",
      method: "turq:sign_transaction",
      params: {
        appName: "Broken App",
        unsignedXdr: "not!valid!xdr",
        summary: "Harmless summary that must not appear as trusted",
      },
      createdAt: "2026-12-29T00:00:00.000Z",
      expiresAt: Date.now() + 60_000,
    };

    const html = await renderAsyncClientMarkup(<ConfirmDappView initialRequest={request} />, {
      createRoot,
      act,
      windowOverrides: {
        location: { search: "" },
      },
    });

    expect(html).toContain("invalid-soroban-tx-alert");
    expect(html).toContain("Could not read transaction request");
    expect(html).toMatch(/data-testid="dapp-confirm-approve-btn"[^>]*disabled=""/);
    expect(html).not.toContain("Harmless summary that must not appear as trusted");
  });

  it("resolves pending request immediately on decline without synchronous window.close and renders terminal controls", async () => {
    vi.mocked(resolvePendingDappRequest).mockClear();
    const request: PendingDappApproval = {
      reqId: "req-decline-1",
      origin: "https://app.example",
      method: "turq:connect",
      params: {
        appName: "SampleApp",
      },
      createdAt: "2026-12-29T00:00:00.000Z",
      expiresAt: Date.now() + 60_000,
    };

    const closeSpy = vi.fn();
    const { FakeEvent, setupFakeDom, serializeFakeNode } =
      await import("@turq/wallet-ui/testing/dom-shim");
    const dom = setupFakeDom();
    const root = createRoot(dom.container as unknown as Element);
    const prevClose = (globalThis.window as { close?: unknown }).close;
    Object.assign(globalThis.window, {
      location: { search: "" },
      close: closeSpy,
    });

    try {
      await act(async () => {
        root.render(<ConfirmDappView initialRequest={request} />);
      });

      const rejectBtn = dom.container.findAll(
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Reject",
      )[0];
      expect(rejectBtn).toBeTruthy();

      await act(async () => {
        rejectBtn?.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(resolvePendingDappRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          reqId: "req-decline-1",
          approved: false,
        }),
      );
      expect(closeSpy).not.toHaveBeenCalled();

      const html = dom.container.childNodes.map(serializeFakeNode).join("");
      expect(html).toContain("Declined. Nothing was signed.");
      expect(html).toContain("approval-terminal-close-btn");
      expect(html).toContain("approval-cancel-autoclose-btn");
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis.window, { close: prevClose });
      dom.cleanup();
    }
  });
});
