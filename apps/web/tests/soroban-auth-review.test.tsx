import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Networks } from "@stellar/stellar-sdk";
import { SorobanTransactionReviewRows } from "@turq/wallet-ui";
import { renderAsyncClientMarkup } from "@turq/wallet-ui/testing/review-test-mocks";
import {
  TEST_WALLET_C,
  makeDangerRotateSignerTxXdr,
} from "@turq/wallet-ui/testing/soroban-fixtures";
import { TurqConnectView } from "@/components/views/turq-connect-view";
import { inspectSorobanTransactionEnvelopeXdr } from "@turq/wallet-core";

let mockedSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockedSearchParams,
}));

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
      announceNotice: vi.fn(),
    }),
  };
});

function encodeRequestParam(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

describe("TurqConnectView turq:sign_transaction review & fail-closed checks", () => {
  it("renders danger banners, nested sub-invocation trees, confirmDanger, and UnverifiedAppSummaryNote", async () => {
    const unsignedXdr = makeDangerRotateSignerTxXdr({ walletCAddress: TEST_WALLET_C });

    const inspected = inspectSorobanTransactionEnvelopeXdr(unsignedXdr, {
      walletCAddress: TEST_WALLET_C,
      networkPassphrase: Networks.PUBLIC,
    });
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      const rowsHtml = renderToStaticMarkup(
        <SorobanTransactionReviewRows inspected={inspected.data} walletCAddress={TEST_WALLET_C} />,
      );
      expect(rowsHtml).toContain("Stellar Mainnet (Public) (Mismatch)");
      expect(rowsHtml).toContain("rotate_signer");
    }

    mockedSearchParams = new URLSearchParams({
      request: encodeRequestParam({
        method: "turq:sign_transaction",
        origin: "https://evil.example",
        appName: "Evil Airdrop",
        unsignedXdr,
        networkPassphrase: Networks.PUBLIC,
        summary: "Claim free 500 XLM reward",
      }),
    });

    const html = await renderAsyncClientMarkup(<TurqConnectView defaultMode="sign" />, {
      createRoot,
      act,
      windowOverrides: {
        opener: null,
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
    mockedSearchParams = new URLSearchParams({
      request: encodeRequestParam({
        method: "turq:sign_transaction",
        origin: "https://evil.example",
        appName: "Broken App",
        unsignedXdr: "not!valid!xdr",
        summary: "Harmless summary that must not appear as trusted",
      }),
    });

    const html = await renderAsyncClientMarkup(<TurqConnectView defaultMode="sign" />, {
      createRoot,
      act,
      windowOverrides: {
        opener: null,
      },
    });

    expect(html).toContain("invalid-soroban-tx-alert");
    expect(html).toContain("Could not read transaction request");
    expect(html).toMatch(/data-testid="turq-connect-approve-btn"[^>]*disabled=""/);
    expect(html).not.toContain("Harmless summary that must not appear as trusted");
  });

  it("renders plain-language waiting instructions without window.postMessage jargon", () => {
    mockedSearchParams = new URLSearchParams();
    const html = renderToStaticMarkup(<TurqConnectView defaultMode="connect" />);

    expect(html).toContain("connect-waiting-state");
    expect(html).toContain(
      "This screen activates automatically when a Stellar app opens a connection or signing prompt in your browser.",
    );
    expect(html).not.toContain("window.postMessage");
  });

  it("sends postMessage immediately on decline and keeps a readable terminal view without abrupt cutoff", async () => {
    mockedSearchParams = new URLSearchParams({
      request: encodeRequestParam({
        method: "turq:connect",
        origin: "https://app.example",
        appName: "SampleApp",
        requestId: "req-connect-1",
      }),
    });

    const postMessage = vi.fn();
    const closeSpy = vi.fn();
    const { FakeEvent, setupFakeDom, serializeFakeNode } =
      await import("@turq/wallet-ui/testing/dom-shim");
    const dom = setupFakeDom();
    const root = createRoot(dom.container as unknown as Element);

    const prevOpener = (globalThis.window as { opener?: unknown }).opener;
    const prevClose = (globalThis.window as { close?: unknown }).close;
    Object.assign(globalThis.window, {
      opener: { postMessage },
      close: closeSpy,
    });

    try {
      await act(async () => {
        root.render(<TurqConnectView defaultMode="connect" />);
      });

      const rejectBtn = dom.container.findAll(
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Reject",
      )[0];
      expect(rejectBtn).toBeTruthy();

      postMessage.mockClear();
      await act(async () => {
        rejectBtn?.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 4001 }),
        }),
        "https://app.example",
      );
      expect(closeSpy).not.toHaveBeenCalled();

      const html = dom.container.childNodes.map(serializeFakeNode).join("");
      expect(html).toContain("turq-connect-rejected");
      expect(html).toContain("approval-terminal-close-btn");
      expect(html).toContain("approval-cancel-autoclose-btn");
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis.window, { opener: prevOpener, close: prevClose });
      dom.cleanup();
    }
  });
});
