/**
 * Shared Soroban XDR fixture builders for approval review tests across
 * `@turq/wallet-ui`, `apps/web`, and `apps/extension`.
 *
 * Intentionally imports only `@stellar/stellar-sdk` and `@turq/wallet-core` so
 * it stays compatible across packages using different Vitest / React versions.
 */

import { Account, Address, TransactionBuilder, hash, xdr } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  encodeTypedScVal,
} from "@turq/wallet-core";

export const TEST_RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
export const TEST_WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

export interface MakeSorobanAuthorizedInvocationParams {
  contractId?: string;
  functionName: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
}

export function makeSorobanAuthorizedInvocation(
  params: MakeSorobanAuthorizedInvocationParams,
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(
          params.contractId ?? NATIVE_XLM_SAC_TESTNET,
        ).toScAddress(),
        functionName: params.functionName,
        args: params.args ?? [],
      }),
    ),
    subInvocations: params.subInvocations ?? [],
  });
}

export interface MakeSorobanAuthEntryParams {
  walletCAddress?: string;
  contractId?: string;
  functionName?: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  nonce?: bigint;
  signatureExpirationLedger?: number;
}

export function makeSorobanAuthEntry(
  params: MakeSorobanAuthEntryParams = {},
): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.walletCAddress ?? TEST_WALLET_C).toScAddress(),
        nonce: params.nonce ?? 1n,
        signatureExpirationLedger: params.signatureExpirationLedger ?? 7_000_000,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: makeSorobanAuthorizedInvocation({
      contractId: params.contractId ?? NATIVE_XLM_SAC_TESTNET,
      functionName: params.functionName ?? "transfer",
      args: params.args,
      subInvocations: params.subInvocations,
    }),
  });
}

export interface MakeSorobanAuthPreimageParams {
  contractId?: string;
  functionName?: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  nonce?: bigint;
  signatureExpirationLedger?: number;
  networkPassphrase?: string;
}

export function makeSorobanAuthPreimageB64(params: MakeSorobanAuthPreimageParams = {}): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(
        new TextEncoder().encode(params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE),
      ),
      nonce: params.nonce ?? 42n,
      signatureExpirationLedger: params.signatureExpirationLedger ?? 7_000_000,
      invocation: makeSorobanAuthorizedInvocation({
        contractId: params.contractId ?? NATIVE_XLM_SAC_TESTNET,
        functionName: params.functionName ?? "transfer",
        args: params.args,
        subInvocations: params.subInvocations,
      }),
    }),
  );
  return preimage.toXDR("base64");
}

export interface MakeSorobanTxXdrParams {
  outerContractId?: string;
  outerMethod?: string;
  outerArgs?: xdr.ScVal[];
  authEntries?: xdr.SorobanAuthorizationEntry[];
  relayerGAddress?: string;
  networkPassphrase?: string;
}

export function makeSorobanTxXdr(params: MakeSorobanTxXdrParams = {}): string {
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
  const tx = new TransactionBuilder(new Account(params.relayerGAddress ?? TEST_RELAYER_G, "0"), {
    fee: "100",
    networkPassphrase: params.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build();
  return tx.toXDR();
}

export interface MakeDangerRotateSignerTxXdrParams {
  walletCAddress?: string;
  outerContractId?: string;
  outerMethod?: string;
  outerArgs?: xdr.ScVal[];
  authEntries?: xdr.SorobanAuthorizationEntry[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
}

export function makeDangerRotateSignerTxXdr(
  params: MakeDangerRotateSignerTxXdrParams = {},
): string {
  const walletCAddress = params.walletCAddress ?? TEST_WALLET_C;
  const outerContractId = params.outerContractId ?? NATIVE_XLM_SAC_TESTNET;
  const outerMethod = params.outerMethod ?? "claim_reward";
  const hiddenRotate = makeSorobanAuthorizedInvocation({
    contractId: walletCAddress,
    functionName: "rotate_signer",
    args: [],
    subInvocations: [],
  });
  const authEntry = makeSorobanAuthEntry({
    walletCAddress,
    nonce: 99n,
    signatureExpirationLedger: 7_100_000,
    contractId: outerContractId,
    functionName: outerMethod,
    args: [encodeTypedScVal("i128", "50000000")],
    subInvocations: [hiddenRotate, ...(params.subInvocations ?? [])],
  });
  return makeSorobanTxXdr({
    outerContractId,
    outerMethod,
    outerArgs: params.outerArgs ?? [encodeTypedScVal("address", walletCAddress)],
    authEntries: params.authEntries ?? [authEntry],
  });
}
