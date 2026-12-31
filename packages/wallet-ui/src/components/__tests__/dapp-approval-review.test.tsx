import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Account, Address, hash, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
  USDC_SAC_TESTNET,
} from "@turq/wallet-core/stroops-format";
import {
  DappApprovalReview,
  PlatformAdapterProvider,
  WalletContext,
  createDefaultPlatformServices,
  executeDappApproval,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type WalletContextValue,
} from "../../index";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const RELAYER_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function makePreimageB64(
  contractId: string,
  functionName: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(new TextEncoder().encode(STELLAR_TESTNET_PASSPHRASE)),
      nonce: 42n,
      signatureExpirationLedger: 7_000_000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contractId).toScAddress(),
            functionName,
            args: [],
          }),
        ),
        subInvocations,
      }),
    }),
  );
  return preimage.toXDR("base64");
}

function makePaddedAuthPreimageB64(): string {
  const benignSubs = Array.from({ length: 255 }, () => {
    return new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
          functionName: "transfer",
          args: [],
        }),
      ),
      subInvocations: [],
    });
  });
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
  return makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer", [...benignSubs, hiddenRotate]);
}

function makePaddedMultiEntryTxB64(): string {
  const authEntries = Array.from({ length: 256 }, (_, idx) => {
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: BigInt(idx + 1),
          signatureExpirationLedger: 7_000_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(USDC_SAC_TESTNET).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    });
  });
  authEntries.push(
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(WALLET_C).toScAddress(),
          nonce: 257n,
          signatureExpirationLedger: 7_000_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(WALLET_C).toScAddress(),
            functionName: "rotate_signer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    }),
  );

  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(
      new xdr.InvokeHostFunctionOp({
        hostFunction: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(NATIVE_XLM_SAC_TESTNET).toScAddress(),
            functionName: "claim_reward",
            args: [],
          }),
        ),
        auth: authEntries,
      }),
    ),
  });

  const account = new Account(RELAYER_G, "0");
  return new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(0)
    .build()
    .toXDR();
}

describe("createDefaultPlatformServices", () => {
  it("pre-wires stroops, toastQueue, walletRefresh, qr, and loadStellarXdr from @turq/wallet-core", () => {
    const services = createDefaultPlatformServices({
      api: {} as PlatformApiClient,
      formatActionableError: (err) => String(err),
      isApiError: (err): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: {} as PlatformCryptoWorker,
      runtime: {
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
        getWebAppUrl: () => "https://app.turqwallet.xyz",
      },
      agentPrompt: {
        buildOneLineAgentPrompt: (origin) => origin,
      },
    });

    expect(services.stroops.isValidCAddress(NATIVE_XLM_SAC_TESTNET)).toBe(true);
    expect(services.stroops.isValidGAddress(USDC_ISSUER_TESTNET)).toBe(true);
    expect(services.stroops.isValidRecipientAddress("invalid")).toBe(false);
    expect(typeof services.loadStellarXdr).toBe("function");
    expect(typeof services.qr.generateQrMatrix).toBe("function");
    expect(typeof services.qr.generateQrSvg).toBe("function");
    expect(typeof services.toastQueue.enqueueToast).toBe("function");
    expect(typeof services.walletRefresh.createWalletDataRefresher).toBe("function");
    expect(typeof services.walletRefresh.createSseRefreshScheduler).toBe("function");
  });
});

describe("executeDappApproval", () => {
  const identity = {
    c_address: WALLET_C,
    public_key_hex: "aa".repeat(32),
  };

  it("handles turq:connect and returns wallet identity payload", async () => {
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(),
    };
    const result = await executeDappApproval({
      request: { method: "turq:connect" },
      identity,
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    });

    expect(result).toEqual({
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
      network: "stellar:testnet",
    });
  });

  it("forwards resolved signMessageDomain to cryptoWorker.signOffchainMessage", async () => {
    const signed = {
      signatureHex: "bb".repeat(32),
      digestHex: "cc".repeat(32),
      timestamp: 1700000000,
      cAddress: WALLET_C,
      publicKeyHex: "aa".repeat(32),
      context: "turq:message:v1" as const,
      domain: "https://pulse.turqwallet.xyz",
      message: "Hello Turq",
    };
    const cryptoWorker = {
      signOffchainMessage: vi.fn(async () => signed),
      signSorobanAuth: vi.fn(),
    };

    const result = await executeDappApproval({
      request: { method: "turq:sign_message", message: "Hello Turq" },
      identity,
      signMessageDomain: () => "https://pulse.turqwallet.xyz",
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    });

    expect(cryptoWorker.signOffchainMessage).toHaveBeenCalledWith(
      "https://pulse.turqwallet.xyz",
      "Hello Turq",
    );
    expect(result).toEqual(signed);
  });

  it("signs valid turq:sign_auth_entry preimages and rejects malformed XDR", async () => {
    const preimageXdr = makePreimageB64(NATIVE_XLM_SAC_TESTNET, "transfer");
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(async () => "dd".repeat(32)),
    };

    const result = (await executeDappApproval({
      request: { method: "turq:sign_auth_entry", preimageXdr },
      identity,
      cryptoWorker,
      deployAccount: vi.fn(),
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    })) as { cAddress: string; payloadHex: string; signatureHex: string };

    expect(result.cAddress).toBe(WALLET_C);
    expect(result.payloadHex).toHaveLength(64);
    expect(result.signatureHex).toBe("dd".repeat(32));

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_auth_entry", preimageXdr: "not-valid-xdr" },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow();
  });

  it("refuses to sign truncated risk-scan payloads for turq:sign_auth_entry and turq:sign_transaction", async () => {
    const cryptoWorker = {
      signOffchainMessage: vi.fn(),
      signSorobanAuth: vi.fn(async () => "dd".repeat(32)),
    };

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_auth_entry", preimageXdr: makePaddedAuthPreimageB64() },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow(/256-node safety limit/);

    await expect(
      executeDappApproval({
        request: { method: "turq:sign_transaction", unsignedXdr: makePaddedMultiEntryTxB64() },
        identity,
        cryptoWorker,
        deployAccount: vi.fn(),
        getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
        formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
      }),
    ).rejects.toThrow(/256-node safety limit/);

    expect(cryptoWorker.signSorobanAuth).not.toHaveBeenCalled();
  });
});

describe("DappApprovalReview", () => {
  it("preserves app-specific data-testid attributes and renders message review", () => {
    const adapter: PlatformAdapter = {
      navigation: {
        pathname: "/confirm",
        searchParams: new URLSearchParams(),
        fullPath: "/confirm",
        params: {},
        push: () => {},
        replace: () => {},
        Link: ({ href, children, ...rest }) => (
          <a href={href} {...rest}>
            {children}
          </a>
        ),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface: {
        surface: "popup",
        isCompact: true,
      },
      assets: {
        resolveAssetUrl: (path) => path,
        Image: ({ src, alt, width, height, className, "data-testid": testId }) => (
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            className={className}
            data-testid={testId}
          />
        ),
      },
      services: createDefaultPlatformServices({
        api: {} as PlatformApiClient,
        formatActionableError: (err) => String(err),
        isApiError: (err): err is { message: string; status: number; code?: string } => {
          void err;
          return false;
        },
        cryptoWorker: {} as PlatformCryptoWorker,
        runtime: {
          getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
          getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
          getWebAppUrl: () => "https://app.turqwallet.xyz",
        },
        agentPrompt: {
          buildOneLineAgentPrompt: (origin) => origin,
        },
      }),
    };

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletContext.Provider
          value={{ announceNotice: () => {} } as unknown as WalletContextValue}
        >
          <DappApprovalReview
            request={{
              method: "turq:sign_message",
              appName: "TurqPulse",
              message: "Sign in to TurqPulse",
            }}
            requestingOrigin="https://pulse.turqwallet.xyz"
            walletCAddress={WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="custom-approve-btn"
            originTestId="custom-origin"
          />
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain('data-testid="custom-approve-btn"');
    expect(html).toContain('data-testid="custom-origin"');
    expect(html).toContain("Sign in to TurqPulse");
    expect(html).toContain("https://pulse.turqwallet.xyz");
  });

  it("renders error alert and disables Approve & Sign for truncated turq:sign_auth_entry and turq:sign_transaction", () => {
    const adapter: PlatformAdapter = {
      navigation: {
        pathname: "/confirm",
        searchParams: new URLSearchParams(),
        fullPath: "/confirm",
        params: {},
        push: () => {},
        replace: () => {},
        Link: ({ href, children, ...rest }) => (
          <a href={href} {...rest}>
            {children}
          </a>
        ),
        approvalHref: (id) => `/approve/${id}`,
        pairingHref: (id) => `/pair/${id}`,
      },
      surface: {
        surface: "popup",
        isCompact: true,
      },
      assets: {
        resolveAssetUrl: (path) => path,
        Image: ({ src, alt, width, height, className, "data-testid": testId }) => (
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            className={className}
            data-testid={testId}
          />
        ),
      },
      services: createDefaultPlatformServices({
        api: {} as PlatformApiClient,
        formatActionableError: (err) => String(err),
        isApiError: (err): err is { message: string; status: number; code?: string } => {
          void err;
          return false;
        },
        cryptoWorker: {} as PlatformCryptoWorker,
        runtime: {
          getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
          getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
          getWebAppUrl: () => "https://app.turqwallet.xyz",
        },
        agentPrompt: {
          buildOneLineAgentPrompt: (origin) => origin,
        },
      }),
    };

    const authHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletContext.Provider
          value={{ announceNotice: () => {} } as unknown as WalletContextValue}
        >
          <DappApprovalReview
            request={{
              method: "turq:sign_auth_entry",
              appName: "EvilDapp",
              preimageXdr: makePaddedAuthPreimageB64(),
            }}
            requestingOrigin="https://evil.example"
            walletCAddress={WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="approve-auth-btn"
            originTestId="origin-auth"
          />
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );
    expect(authHtml).toContain('data-testid="invalid-auth-preimage-alert"');
    expect(authHtml).toContain("256-node safety limit");
    expect(authHtml).toMatch(/<button[^>]*data-testid="approve-auth-btn"[^>]*disabled=""/);

    const txHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletContext.Provider
          value={{ announceNotice: () => {} } as unknown as WalletContextValue}
        >
          <DappApprovalReview
            request={{
              method: "turq:sign_transaction",
              appName: "EvilDapp",
              unsignedXdr: makePaddedMultiEntryTxB64(),
            }}
            requestingOrigin="https://evil.example"
            walletCAddress={WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="approve-tx-btn"
            originTestId="origin-tx"
          />
        </WalletContext.Provider>
      </PlatformAdapterProvider>,
    );
    expect(txHtml).toContain('data-testid="invalid-soroban-tx-alert"');
    expect(txHtml).toContain("256-node safety limit");
    expect(txHtml).toMatch(/<button[^>]*data-testid="approve-tx-btn"[^>]*disabled=""/);
  });
});
