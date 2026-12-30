import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Address, hash, xdr } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
  USDC_ISSUER_TESTNET,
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

function makePreimageB64(contractId: string, functionName: string): string {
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
        subInvocations: [],
      }),
    }),
  );
  return preimage.toXDR("base64");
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
});
