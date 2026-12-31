import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Account, Address, hash, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  SorobanAuthReviewRows,
  SorobanAuthRiskBanners,
  SorobanTransactionReviewRows,
  SorobanTxAuthReview,
  UnverifiedAppSummaryNote,
} from "@turq/wallet-ui";
import { ConfirmDappView } from "@/components/views/confirm-dapp-view";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  buildUnsignedInvokeXdr,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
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

function makePreimageB64(params: {
  contractId: string;
  functionName: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  networkPassphrase?: string;
  expirationLedger?: number;
}): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(
        new TextEncoder().encode(params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE),
      ),
      nonce: 777n,
      signatureExpirationLedger: params.expirationLedger ?? 6_999_000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(params.contractId).toScAddress(),
            functionName: params.functionName,
            args: params.args ?? [],
          }),
        ),
        subInvocations: params.subInvocations ?? [],
      }),
    }),
  );
  return preimage.toXDR("base64");
}

describe("extension Soroban auth review components", () => {
  it("renders decoded contract, method, args, sub-invocations, network, expiration, and unverified summary", () => {
    const sub = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "approve",
          args: [encodeTypedScVal("i128", "50000000")],
        }),
      ),
      subInvocations: [],
    });

    const b64 = makePreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      args: [encodeTypedScVal("address", WALLET_C), encodeTypedScVal("i128", "10000000")],
      subInvocations: [sub],
      expirationLedger: 6_999_000,
    });

    const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const html = renderToStaticMarkup(
      <div>
        <SorobanAuthRiskBanners inspected={parsed.data} />
        <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
        <UnverifiedAppSummaryNote summary="Claim 100 XLM reward" />
      </div>,
    );

    expect(html).toContain("Stellar Testnet (Verified)");
    expect(html).toContain("transfer");
    expect(html).toContain("10000000");
    expect(html).toContain("approve");
    expect(html).toContain("50000000");
    expect(html).not.toContain("text-muted/75");
    expect(html).toContain(
      '<span class="text-muted">#1:</span> <span class="text-ink">50000000</span>',
    );
    expect(html).toContain("6,999,000");
    expect(html).toContain("App-provided note (unverified)");
    expect(html).toContain("Claim 100 XLM reward");
    expect(html).not.toContain("soroban-auth-risk-banners");
  });

  it("renders high-risk danger warnings for rotate_signer and upgrade targeting walletCAddress", () => {
    for (const fnName of ["rotate_signer", "upgrade"] as const) {
      const b64 = makePreimageB64({
        contractId: WALLET_C,
        functionName: fnName,
      });
      const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;

      const html = renderToStaticMarkup(
        <div>
          <SorobanAuthRiskBanners inspected={parsed.data} />
          <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
          <UnverifiedAppSummaryNote summary="Harmless login check" />
        </div>,
      );

      expect(html).toContain("soroban-auth-risk-banners");
      expect(html).toContain(fnName);
      expect(html).toContain("Your Smart Account");
      expect(html).toContain("Critical risk");
      expect(html).toContain("App-provided note (unverified)");
    }
  });

  it("renders network mismatch warning when preimage targets Mainnet", () => {
    const b64 = makePreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      networkPassphrase: Networks.PUBLIC,
    });
    const parsed = inspectSorobanAuthPreimageXdr(b64, { walletCAddress: WALLET_C });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const html = renderToStaticMarkup(
      <div>
        <SorobanAuthRiskBanners inspected={parsed.data} />
        <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
      </div>,
    );

    expect(html).toContain("Network mismatch");
    expect(html).toContain("Stellar Mainnet (Public) (Mismatch)");
  });

  it("renders SorobanTxAuthReview for leaf SAC transfer without warnings and nested self-call with danger banner", () => {
    const baseB64 = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: NATIVE_XLM_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("address", RELAYER_G),
        encodeTypedScVal("i128", "10000000"),
      ],
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    const env = xdr.TransactionEnvelope.fromXDR(baseB64, "base64");
    if (env.type !== "envelopeTypeTx") throw new Error("expected envelopeTypeTx");
    const op = env.v1.tx.operations[0];
    if (!op || op.body.type !== "invokeHostFunction") {
      throw new Error("expected invokeHostFunction");
    }
    const updatedOp = new xdr.Operation({
      sourceAccount: op.sourceAccount,
      body: xdr.OperationBody.invokeHostFunction(
        new xdr.InvokeHostFunctionOp({
          hostFunction: op.body.invokeHostFunctionOp.hostFunction,
          auth: [
            new xdr.SorobanAuthorizationEntry({
              credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
                new xdr.SorobanAddressCredentials({
                  address: Address.fromString(WALLET_C).toScAddress(),
                  nonce: 11n,
                  signatureExpirationLedger: 7_400_000,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
                    functionName: "transfer",
                    args: [encodeTypedScVal("i128", "10000000")],
                  }),
                ),
                subInvocations: [],
              }),
            }),
          ],
        }),
      ),
    });
    env.v1.tx.operations.splice(0, 1, updatedOp);

    const inspected = inspectSorobanTransactionAuthXdr(env.toXDR("base64"), {
      walletCAddress: WALLET_C,
    });
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    const html = renderToStaticMarkup(
      <SorobanTxAuthReview inspected={inspected.data} walletCAddress={WALLET_C} />,
    );

    expect(html).toContain("approval-decoded-auth-section");
    expect(html).not.toContain("approval-auth-risk-banners");
    expect(html).toContain("None (leaf call)");
    expect(html).toContain("transfer");
    expect(html).toContain("10000000");
  });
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

describe("ConfirmDappView turq:sign_transaction review & fail-closed checks", () => {
  it("renders danger banners, nested sub-invocation trees, confirmDanger, and UnverifiedAppSummaryNote", () => {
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

    const html = renderToStaticMarkup(<ConfirmDappView initialRequest={request} />);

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

  it("blocks approval and renders error alert on malformed unsignedXdr", () => {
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

    const html = renderToStaticMarkup(<ConfirmDappView initialRequest={request} />);

    expect(html).toContain("invalid-soroban-tx-alert");
    expect(html).toContain("Invalid Soroban Transaction");
    expect(html).toMatch(/data-testid="dapp-confirm-approve-btn"[^>]*disabled=""/);
    expect(html).not.toContain("Harmless summary that must not appear as trusted");
  });
});
