import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Account, Address, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { SorobanTransactionReviewRows } from "@turq/wallet-ui";
import { serializeFakeNode, setupFakeDom } from "@turq/wallet-ui/testing/dom-shim";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  inspectSorobanTransactionEnvelopeXdr,
} from "@turq/wallet-core";
import type { PendingDappApproval } from "@/lib/extension-types";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

vi.mock("@turq/wallet-ui/full-approval-screen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/full-approval-screen")>();
  return {
    ...actual,
    FullReviewScaffold: ({
      children,
      footer,
      testId = "full-approval-screen",
    }: {
      children: React.ReactNode;
      footer?: React.ReactNode;
      testId?: string;
    }) => (
      <div data-testid={testId}>
        {children}
        {footer}
      </div>
    ),
  };
});

vi.mock("@turq/wallet-ui/context/wallet-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/context/wallet-context")>();
  return {
    ...actual,
    useWalletAuth: () => ({
      status: "unlocked",
      identity: {
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
      },
    }),
    useWalletActions: () => ({
      announceNotice: vi.fn(),
    }),
    useWallet: () => ({
      status: "unlocked",
      identity: {
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
      },
      announceNotice: vi.fn(),
    }),
  };
});

function makeSorobanTxXdr(params: {
  outerContractId?: string;
  outerMethod?: string;
  outerArgs?: xdr.ScVal[];
  authEntries?: xdr.SorobanAuthorizationEntry[];
}): string {
  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(
              params.outerContractId ?? NATIVE_XLM_SAC_TESTNET,
            ).toScAddress(),
            functionName: params.outerMethod ?? "claim_reward",
            args: params.outerArgs ?? [],
          }),
        ),
        auth: params.authEntries ?? [],
      }),
    ),
  });
  const tx = new TransactionBuilder(new Account(RELAYER_G, "0"), {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build();
  return tx.toXDR();
}

async function renderAsyncClientMarkup(element: React.ReactElement): Promise<string> {
  const dom = setupFakeDom({
    windowOverrides: {
      location: { search: "" },
    },
  });
  const root = createRoot(dom.container as unknown as HTMLElement);
  try {
    await act(async () => {
      root.render(element);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return dom.container.childNodes.map(serializeFakeNode).join("");
  } finally {
    await act(async () => {
      root.unmount();
    });
    dom.cleanup();
  }
}

describe("ConfirmDappView turq:sign_transaction review & fail-closed checks", () => {
  it("renders danger banners, nested sub-invocation trees, confirmDanger, and UnverifiedAppSummaryNote", async () => {
    const hiddenRotate = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(WALLET_C).toScAddress(),
          functionName: "rotate_signer",
          args: [],
        }),
      ),
      subInvocations: [],
    });

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 99n,
          signatureExpirationLedger: 7_100_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "claim_reward",
            args: [encodeTypedScVal("i128", "50000000")],
          }),
        ),
        subInvocations: [hiddenRotate],
      }),
    });

    const unsignedXdr = makeSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      outerArgs: [encodeTypedScVal("address", WALLET_C)],
      authEntries: [authEntry],
    });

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

    const html = await renderAsyncClientMarkup(<ConfirmDappView initialRequest={request} />);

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

    const html = await renderAsyncClientMarkup(<ConfirmDappView initialRequest={request} />);

    expect(html).toContain("invalid-soroban-tx-alert");
    expect(html).toContain("Invalid Soroban Transaction");
    expect(html).toMatch(/data-testid="dapp-confirm-approve-btn"[^>]*disabled=""/);
    expect(html).not.toContain("Harmless summary that must not appear as trusted");
  });
});
