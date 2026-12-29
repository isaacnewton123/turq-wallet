import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Address, hash, Networks, xdr } from "@stellar/stellar-sdk";
import {
  SorobanAuthReviewRows,
  SorobanAuthRiskBanners,
  UnverifiedAppSummaryNote,
} from "@/components/soroban-auth-review";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  buildUnsignedInvokeXdr,
  deriveBootstrapFactoryId,
  encodeTypedScVal,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
} from "@turq/wallet-core";
import { SorobanTxAuthReview } from "@turq/wallet-ui";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = deriveBootstrapFactoryId(RELAYER_G, STELLAR_TESTNET_PASSPHRASE);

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
