import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, hash, Networks, xdr } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_SAC_TESTNET,
  buildUnsignedInvokeXdr,
  encodeTypedScVal,
  inspectSorobanAuthPreimageXdr,
  inspectSorobanTransactionAuthXdr,
  inspectSorobanTransactionEnvelopeXdr,
  truncateStrKey,
} from "@turq/wallet-core";
import {
  SorobanAuthReviewRows,
  SorobanTransactionReviewRows,
  SorobanTxAuthReview,
  SorobanTxAuthRiskBanners,
  UnverifiedAppSummaryNote,
  formatNetworkStatus,
  summarizeSorobanAuthPreimage,
  summarizeSorobanTransaction,
  summarizeSorobanTxAuth,
} from "../../index";
import { RiskBannerList } from "../soroban-auth-review";
import { findElement, findElements, setupFakeDom } from "../../testing/dom-shim";

const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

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

describe("Soroban auth review components", () => {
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
        <RiskBannerList
          warnings={parsed.data.risks.warnings}
          containerTestId="soroban-auth-risk-banners"
          itemTestIdPrefix="soroban-auth-risk"
        />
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
          <RiskBannerList
            warnings={parsed.data.risks.warnings}
            containerTestId="soroban-auth-risk-banners"
            itemTestIdPrefix="soroban-auth-risk"
          />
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
        <RiskBannerList
          warnings={parsed.data.risks.warnings}
          containerTestId="soroban-auth-risk-banners"
          itemTestIdPrefix="soroban-auth-risk"
        />
        <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} />
      </div>,
    );

    expect(html).toContain("Network mismatch");
    expect(html).toContain("Stellar Mainnet (Public) (Mismatch)");
  });

  it("renders SorobanTxAuthReview for leaf SAC transfer without warnings", () => {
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

  it("renders SorobanTxAuthReview with full authorization trees, nested sub-invocations, and risk banners", () => {
    const baseB64 = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: USDC_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("address", RELAYER_G),
        encodeTypedScVal("i128", "50000000"),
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
                  nonce: 55n,
                  signatureExpirationLedger: 7_300_000,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
                    functionName: "transfer",
                    args: [encodeTypedScVal("i128", "50000000")],
                  }),
                ),
                subInvocations: [
                  new xdr.SorobanAuthorizedInvocation({
                    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                      new xdr.InvokeContractArgs({
                        contractAddress: Address.fromString(WALLET_C).toScAddress(),
                        functionName: "rotate_signer",
                        args: [],
                      }),
                    ),
                    subInvocations: [],
                  }),
                ],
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
    expect(html).toContain("approval-auth-risk-banners");
    expect(html).toContain("Nested sub-invocations");
    expect(html).toContain("Critical risk: Replace wallet signing key");
    expect(html).toContain("rotate_signer");
    expect(html).toContain("Your Smart Account");
    expect(html).toContain("50000000");
  });

  it("derives plain-language summaries for transfers, approvals, self-calls, and generic contract calls", () => {
    const xlmTransfer = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("i128", "10000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(xlmTransfer.ok).toBe(true);
    if (xlmTransfer.ok) {
      expect(summarizeSorobanAuthPreimage(xlmTransfer.data, WALLET_C)).toEqual({
        actionLabel: "Send 1.00 XLM",
        balanceImpactLabel: "-1.00 XLM",
        recipientAddress: RELAYER_G,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }

    const usdcApprove = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: USDC_SAC_TESTNET,
        functionName: "approve",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("i128", "50000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(usdcApprove.ok).toBe(true);
    if (usdcApprove.ok) {
      expect(summarizeSorobanAuthPreimage(usdcApprove.data, WALLET_C)).toEqual({
        actionLabel: "Allow app to spend up to 5.00 USDC",
        balanceImpactLabel: "Up to 5.00 USDC",
        recipientAddress: null,
        tokenSymbol: "USDC",
        additionalActionsCount: 0,
      });
    }

    const rotateCall = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: WALLET_C,
        functionName: "rotate_signer",
      }),
      { walletCAddress: WALLET_C },
    );
    expect(rotateCall.ok).toBe(true);
    if (rotateCall.ok) {
      const rotateSummary = summarizeSorobanAuthPreimage(rotateCall.data, WALLET_C);
      expect(rotateSummary.actionLabel).toBe("Replace wallet signing key");
      expect(rotateSummary.balanceImpactLabel).toBeNull();
    }

    const genericCall = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "claim_reward",
        networkPassphrase: Networks.PUBLIC,
      }),
      { walletCAddress: WALLET_C },
    );
    expect(genericCall.ok).toBe(true);
    if (genericCall.ok) {
      const genericSummary = summarizeSorobanAuthPreimage(genericCall.data, WALLET_C);
      expect(genericSummary.actionLabel).toBe("Run XLM token action");
      expect(genericSummary.balanceImpactLabel).toBeNull();
    }

    expect(formatNetworkStatus("Stellar Testnet", true)).toBe("Stellar Testnet (Verified)");
    expect(formatNetworkStatus("Stellar Mainnet", false)).toBe("Stellar Mainnet (Mismatch)");
  });

  it("separates SorobanTxAuthRiskBanners from SorobanTxAuthReview when showRiskBanners is false and summarizes tx auth", () => {
    const baseB64 = buildUnsignedInvokeXdr({
      sourceGAddress: RELAYER_G,
      contractId: USDC_SAC_TESTNET,
      method: "transfer",
      args: [
        encodeTypedScVal("address", WALLET_C),
        encodeTypedScVal("address", RELAYER_G),
        encodeTypedScVal("i128", "50000000"),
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
                  nonce: 55n,
                  signatureExpirationLedger: 7_300_000,
                  signature: xdr.ScVal.scvVoid(),
                }),
              ),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
                    functionName: "transfer",
                    args: [
                      encodeTypedScVal("address", WALLET_C),
                      encodeTypedScVal("address", RELAYER_G),
                      encodeTypedScVal("i128", "50000000"),
                    ],
                  }),
                ),
                subInvocations: [
                  new xdr.SorobanAuthorizedInvocation({
                    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                      new xdr.InvokeContractArgs({
                        contractAddress: Address.fromString(WALLET_C).toScAddress(),
                        functionName: "rotate_signer",
                        args: [],
                      }),
                    ),
                    subInvocations: [],
                  }),
                ],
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

    const summary = summarizeSorobanTxAuth(inspected.data, WALLET_C);
    expect(summary.actionLabel).toBe("Send 5.00 USDC");
    expect(summary.balanceImpactLabel).toBe("-5.00 USDC");

    const bannersHtml = renderToStaticMarkup(
      <SorobanTxAuthRiskBanners inspected={inspected.data} />,
    );
    const detailsHtml = renderToStaticMarkup(
      <SorobanTxAuthReview
        inspected={inspected.data}
        walletCAddress={WALLET_C}
        showRiskBanners={false}
      />,
    );

    expect(bannersHtml).toContain("approval-auth-risk-banners");
    expect(bannersHtml).toContain("Critical risk: Replace wallet signing key");
    expect(bannersHtml.replace(/<[^>]+>/g, "")).not.toContain("rotate_signer");
    expect(detailsHtml).toContain("approval-decoded-auth-section");
    expect(detailsHtml).toContain("rotate_signer");
    expect(detailsHtml).not.toContain("approval-auth-risk-banners");
  });

  it("supports compact spacing on SorobanAuthReviewRows and SorobanTransactionReviewRows", () => {
    const parsed = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer",
      }),
      { walletCAddress: WALLET_C },
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const compactHtml = renderToStaticMarkup(
      <SorobanAuthReviewRows inspected={parsed.data} walletCAddress={WALLET_C} compact />,
    );
    expect(compactHtml).toContain("py-1.5");
    expect(compactHtml).not.toContain("py-2.5");

    expect(typeof summarizeSorobanTransaction).toBe("function");
    expect(typeof SorobanTransactionReviewRows).toBe("function");
  });

  it("uses canonical SEP-41 indices for full 4-arg transfer_from and 3-arg transfer_muxed", () => {
    const transferFrom = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer_from",
        args: [
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("i128", "42000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(transferFrom.ok).toBe(true);
    if (transferFrom.ok) {
      expect(summarizeSorobanAuthPreimage(transferFrom.data, WALLET_C)).toEqual({
        actionLabel: "Send 4.20 XLM",
        balanceImpactLabel: "-4.20 XLM",
        recipientAddress: RELAYER_G,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }

    const incomingTransferFrom = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: USDC_SAC_TESTNET,
        functionName: "transfer_from",
        args: [
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("i128", "15000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(incomingTransferFrom.ok).toBe(true);
    if (incomingTransferFrom.ok) {
      expect(summarizeSorobanAuthPreimage(incomingTransferFrom.data, WALLET_C)).toEqual({
        actionLabel: "Receive 1.50 USDC",
        balanceImpactLabel: "+1.50 USDC",
        recipientAddress: WALLET_C,
        tokenSymbol: "USDC",
        additionalActionsCount: 0,
      });
    }

    const transferMuxed = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer_muxed",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("address", RELAYER_G),
          encodeTypedScVal("i128", "25000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(transferMuxed.ok).toBe(true);
    if (transferMuxed.ok) {
      expect(summarizeSorobanAuthPreimage(transferMuxed.data, WALLET_C)).toEqual({
        actionLabel: "Send 2.50 XLM",
        balanceImpactLabel: "-2.50 XLM",
        recipientAddress: RELAYER_G,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }
  });

  it("summarizes fallback transfer/transfer_from, burn/burn_from, and mint using the last valid unsigned amount", () => {
    const fallbackTransfer = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer_from",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("i128", "10000000"),
          encodeTypedScVal("i128", "25000000"),
          encodeTypedScVal("i128", "-5000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(fallbackTransfer.ok).toBe(true);
    if (fallbackTransfer.ok) {
      expect(summarizeSorobanAuthPreimage(fallbackTransfer.data, WALLET_C)).toEqual({
        actionLabel: "Send 2.50 XLM",
        balanceImpactLabel: "-2.50 XLM",
        recipientAddress: null,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }

    const fallbackTransferNoAmount = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "transfer",
        args: [encodeTypedScVal("address", WALLET_C)],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(fallbackTransferNoAmount.ok).toBe(true);
    if (fallbackTransferNoAmount.ok) {
      expect(summarizeSorobanAuthPreimage(fallbackTransferNoAmount.data, WALLET_C)).toEqual({
        actionLabel: "Transfer XLM",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }

    const burnWithMultipleNumbers = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: USDC_SAC_TESTNET,
        functionName: "burn_from",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("i128", "10000000"),
          encodeTypedScVal("i128", "35000000"),
          encodeTypedScVal("address", RELAYER_G),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(burnWithMultipleNumbers.ok).toBe(true);
    if (burnWithMultipleNumbers.ok) {
      expect(summarizeSorobanAuthPreimage(burnWithMultipleNumbers.data, WALLET_C)).toEqual({
        actionLabel: "Burn 3.50 USDC",
        balanceImpactLabel: "-3.50 USDC",
        recipientAddress: null,
        tokenSymbol: "USDC",
        additionalActionsCount: 0,
      });
    }

    const burnNoAmount = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: USDC_SAC_TESTNET,
        functionName: "burn",
        args: [encodeTypedScVal("address", WALLET_C)],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(burnNoAmount.ok).toBe(true);
    if (burnNoAmount.ok) {
      expect(summarizeSorobanAuthPreimage(burnNoAmount.data, WALLET_C)).toEqual({
        actionLabel: "Burn USDC",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: "USDC",
        additionalActionsCount: 0,
      });
    }

    const mintWithMultipleNumbers = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "mint",
        args: [
          encodeTypedScVal("address", WALLET_C),
          encodeTypedScVal("i128", "10000000"),
          encodeTypedScVal("i128", "42500000"),
          encodeTypedScVal("i128", "-1000000"),
        ],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(mintWithMultipleNumbers.ok).toBe(true);
    if (mintWithMultipleNumbers.ok) {
      expect(summarizeSorobanAuthPreimage(mintWithMultipleNumbers.data, WALLET_C)).toEqual({
        actionLabel: "Mint 4.25 XLM",
        balanceImpactLabel: "+4.25 XLM",
        recipientAddress: null,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }

    const mintNoAmount = inspectSorobanAuthPreimageXdr(
      makePreimageB64({
        contractId: NATIVE_XLM_SAC_TESTNET,
        functionName: "mint",
        args: [],
      }),
      { walletCAddress: WALLET_C },
    );
    expect(mintNoAmount.ok).toBe(true);
    if (mintNoAmount.ok) {
      expect(summarizeSorobanAuthPreimage(mintNoAmount.data, WALLET_C)).toEqual({
        actionLabel: "Mint XLM",
        balanceImpactLabel: null,
        recipientAddress: null,
        tokenSymbol: "XLM",
        additionalActionsCount: 0,
      });
    }
  });

  describe("focusable InspectableAddress disclosures", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("omits native title attributes and renders focusable aria-expanded buttons with translate='no' across all Soroban address rows", () => {
      const wasmHashHex = "ab".repeat(32);
      const createContractPreimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
          networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)),
          nonce: 888n,
          signatureExpirationLedger: 7_000_000,
          invocation: new xdr.SorobanAuthorizedInvocation({
            function:
              xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
                new xdr.CreateContractArgs({
                  contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
                    new xdr.ContractIdPreimageFromAddress({
                      address: Address.fromString(WALLET_C).toScAddress(),
                      salt: Buffer.alloc(32, 7),
                    }),
                  ),
                  executable: xdr.ContractExecutable.contractExecutableWasm(
                    Buffer.from(wasmHashHex, "hex"),
                  ),
                }),
              ),
            subInvocations: [
              new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
                    functionName: "initialize",
                    args: [],
                  }),
                ),
                subInvocations: [],
              }),
            ],
          }),
        }),
      ).toXDR("base64");

      const parsedCreate = inspectSorobanAuthPreimageXdr(createContractPreimage, {
        walletCAddress: WALLET_C,
      });
      expect(parsedCreate.ok).toBe(true);
      if (!parsedCreate.ok) return;

      const createHtml = renderToStaticMarkup(
        <SorobanAuthReviewRows inspected={parsedCreate.data} walletCAddress={WALLET_C} />,
      );

      expect(createHtml).not.toMatch(/\btitle="/);
      expect(createHtml).toContain(truncateStrKey(WALLET_C, 6, 5));
      expect(createHtml).toContain(truncateStrKey(wasmHashHex, 8, 8));
      expect(createHtml).toContain(truncateStrKey(USDC_SAC_TESTNET, 6, 5));
      const createButtons = [
        ...createHtml.matchAll(/<button\b[^>]*type="button"[^>]*aria-expanded="false"[^>]*>/g),
      ];
      expect(createButtons).toHaveLength(3);
      for (const match of createButtons) {
        expect(match[0]).toContain('translate="no"');
      }

      // Transaction review rows + TxAuthEntryCard with both address and source-account credentials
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
                    nonce: 12n,
                    signatureExpirationLedger: 7_400_000,
                    signature: xdr.ScVal.scvVoid(),
                  }),
                ),
                rootInvocation: new xdr.SorobanAuthorizedInvocation({
                  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                    new xdr.InvokeContractArgs({
                      contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
                      functionName: "transfer",
                      args: [],
                    }),
                  ),
                  subInvocations: [],
                }),
              }),
              new xdr.SorobanAuthorizationEntry({
                credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
                rootInvocation: new xdr.SorobanAuthorizedInvocation({
                  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                    new xdr.InvokeContractArgs({
                      contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
                      functionName: "approve",
                      args: [],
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
      const txB64 = env.toXDR("base64");

      const txEnvelope = inspectSorobanTransactionEnvelopeXdr(txB64, {
        walletCAddress: WALLET_C,
      });
      expect(txEnvelope.ok).toBe(true);
      if (!txEnvelope.ok) return;

      const txRowsHtml = renderToStaticMarkup(
        <SorobanTransactionReviewRows inspected={txEnvelope.data} walletCAddress={WALLET_C} />,
      );
      expect(txRowsHtml).not.toMatch(/\btitle="/);
      expect(txRowsHtml).toContain('aria-expanded="false"');
      expect(txRowsHtml).toContain('translate="no"');

      const txAuth = inspectSorobanTransactionAuthXdr(txB64, {
        walletCAddress: WALLET_C,
      });
      expect(txAuth.ok).toBe(true);
      if (!txAuth.ok) return;

      const txAuthHtml = renderToStaticMarkup(
        <SorobanTxAuthReview inspected={txAuth.data} walletCAddress={WALLET_C} />,
      );
      expect(txAuthHtml).not.toMatch(/\btitle="/);

      // Source Account entry (index 1) must render plain text with no interactive toggle in its header <dd>
      const sourceEntryMatch = txAuthHtml.match(
        /data-testid="approval-auth-entry-1"[^>]*>([\s\S]*?)<\/div>/,
      );
      expect(sourceEntryMatch).not.toBeNull();
      expect(sourceEntryMatch?.[1]).toContain("Source Account");
      expect(sourceEntryMatch?.[1]).not.toContain("<button");
    });

    it("expands to reveal full break-all address, copies via clipboard, and announces status via aria-live='polite'", async () => {
      vi.useFakeTimers();
      const dom = setupFakeDom();
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });

      const parsed = inspectSorobanAuthPreimageXdr(
        makePreimageB64({
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "transfer",
        }),
        { walletCAddress: WALLET_C },
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      let root: Root | null = null;
      try {
        await act(async () => {
          root = createRoot(dom.container as unknown as Element);
          root.render(
            React.createElement(SorobanAuthReviewRows, {
              inspected: parsed.data,
              walletCAddress: WALLET_C,
            }),
          );
        });

        const toggleBtn = findElement(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.getAttribute("aria-expanded") === "false",
        );
        expect(toggleBtn).not.toBeNull();
        expect(toggleBtn!.getAttribute("type")).toBe("button");
        expect(toggleBtn!.getAttribute("translate")).toBe("no");
        expect(toggleBtn!.getAttribute("title")).toBeNull();
        expect(dom.container.textContent).not.toContain(NATIVE_XLM_SAC_TESTNET);

        await act(async () => {
          toggleBtn!.click();
        });

        expect(toggleBtn!.getAttribute("aria-expanded")).toBe("true");
        expect(dom.container.textContent).toContain(NATIVE_XLM_SAC_TESTNET);

        const fullValueNode = findElement(
          dom.container,
          (el) =>
            el.tagName === "SPAN" &&
            el.textContent === NATIVE_XLM_SAC_TESTNET &&
            el.className.includes("break-all"),
        );
        expect(fullValueNode).not.toBeNull();
        expect(fullValueNode!.getAttribute("translate")).toBe("no");

        const copyBtn = findElement(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.getAttribute("data-copy-status") !== null,
        );
        expect(copyBtn).not.toBeNull();
        expect(findElements(copyBtn!, (el) => el.getAttribute("aria-live") !== null)).toHaveLength(
          0,
        );

        const liveRegion = findElement(
          dom.container,
          (el) => el.getAttribute("role") === "status" && el.getAttribute("aria-live") === "polite",
        );
        expect(liveRegion).not.toBeNull();

        await act(async () => {
          copyBtn!.click();
          await Promise.resolve();
        });

        expect(writeText).toHaveBeenCalledWith(NATIVE_XLM_SAC_TESTNET);
        expect(copyBtn!.getAttribute("data-copy-status")).toBe("copied");
        expect(liveRegion!.textContent).toBe("Contract address copied.");

        // Collapsing hides the full address panel again
        await act(async () => {
          toggleBtn!.click();
        });

        expect(toggleBtn!.getAttribute("aria-expanded")).toBe("false");
        expect(dom.container.textContent).not.toContain(NATIVE_XLM_SAC_TESTNET);
      } finally {
        if (root) {
          await act(async () => {
            root?.unmount();
          });
        }
        dom.cleanup();
        vi.clearAllTimers();
      }
    });

    it("surfaces error cue and preserves selectable full address when navigator.clipboard is unavailable", async () => {
      vi.useFakeTimers();
      const dom = setupFakeDom();
      vi.stubGlobal("navigator", {});

      const parsed = inspectSorobanAuthPreimageXdr(
        makePreimageB64({
          contractId: WALLET_C,
          functionName: "rotate_signer",
        }),
        { walletCAddress: WALLET_C },
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      let root: Root | null = null;
      try {
        await act(async () => {
          root = createRoot(dom.container as unknown as Element);
          root.render(
            React.createElement(SorobanAuthReviewRows, {
              inspected: parsed.data,
              walletCAddress: WALLET_C,
            }),
          );
        });

        const toggleBtn = findElement(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.getAttribute("aria-expanded") === "false",
        );
        expect(toggleBtn).not.toBeNull();
        expect(toggleBtn!.className).toContain("text-danger");
        expect(toggleBtn!.textContent).toContain("(Your Smart Account)");

        await act(async () => {
          toggleBtn!.click();
        });

        const copyBtn = findElement(
          dom.container,
          (el) => el.tagName === "BUTTON" && el.getAttribute("data-copy-status") !== null,
        );
        const liveRegion = findElement(
          dom.container,
          (el) => el.getAttribute("role") === "status" && el.getAttribute("aria-live") === "polite",
        );
        expect(copyBtn).not.toBeNull();
        expect(liveRegion).not.toBeNull();

        await act(async () => {
          copyBtn!.click();
          await Promise.resolve();
        });

        expect(copyBtn!.getAttribute("data-copy-status")).toBe("error");
        expect(liveRegion!.textContent).toBe(
          "Could not copy contract address. Select and copy it manually.",
        );
        // Full address remains visible and break-all for manual selection
        expect(dom.container.textContent).toContain(WALLET_C);
      } finally {
        if (root) {
          await act(async () => {
            root?.unmount();
          });
        }
        dom.cleanup();
        vi.clearAllTimers();
      }
    });
  });
});
