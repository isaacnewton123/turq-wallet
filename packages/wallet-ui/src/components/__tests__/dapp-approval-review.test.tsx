import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletClientError } from "@turq/wallet-core/error-catalog";
import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  USDC_ISSUER_TESTNET,
  USDC_SAC_TESTNET,
} from "@turq/wallet-core/stroops-format";
import {
  ApproveDetailView,
  DappApprovalReview,
  PlatformAdapterProvider,
  createDefaultPlatformServices,
  executeDappApproval,
  getDappReviewCopy,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformStellarXdr,
} from "../../index";
import { encodeTypedScVal } from "@turq/wallet-core/stellar-xdr";
import { serializeFakeNode } from "../../testing/dom-shim";
import {
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
  type FakeNode,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import {
  TEST_RELAYER_G,
  TEST_WALLET_C,
  makeSorobanAuthEntry,
  makeSorobanAuthPreimageB64,
  makeSorobanAuthorizedInvocation,
  makeSorobanTxXdr,
} from "../../testing/soroban-fixtures";
import { WalletTestProvider } from "../../testing/wallet-test-provider";

function makePaddedAuthPreimageB64(): string {
  const benignSubs = Array.from({ length: 255 }, () =>
    makeSorobanAuthorizedInvocation({
      contractId: USDC_SAC_TESTNET,
      functionName: "transfer",
    }),
  );
  const hiddenRotate = makeSorobanAuthorizedInvocation({
    contractId: TEST_WALLET_C,
    functionName: "rotate_signer",
  });
  return makeSorobanAuthPreimageB64({
    contractId: NATIVE_XLM_SAC_TESTNET,
    functionName: "transfer",
    subInvocations: [...benignSubs, hiddenRotate],
  });
}

function makePaddedMultiEntryTxB64(): string {
  const authEntries = Array.from({ length: 256 }, (_, idx) =>
    makeSorobanAuthEntry({
      walletCAddress: TEST_WALLET_C,
      nonce: BigInt(idx + 1),
      contractId: USDC_SAC_TESTNET,
      functionName: "transfer",
    }),
  );
  authEntries.push(
    makeSorobanAuthEntry({
      walletCAddress: TEST_WALLET_C,
      nonce: 257n,
      contractId: TEST_WALLET_C,
      functionName: "rotate_signer",
    }),
  );

  return makeSorobanTxXdr({
    outerContractId: NATIVE_XLM_SAC_TESTNET,
    outerMethod: "claim_reward",
    authEntries,
  });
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
    });

    expect(services.stroops.isValidCAddress(NATIVE_XLM_SAC_TESTNET)).toBe(true);
    expect(services.stroops.isValidGAddress(USDC_ISSUER_TESTNET)).toBe(true);
    expect(services.stroops.isValidRecipientAddress("invalid")).toBe(false);
    expect(typeof services.loadStellarXdr).toBe("function");
    expect(typeof services.qr.generateQrMatrix).toBe("function");
    expect(typeof services.toastQueue.enqueueToast).toBe("function");
    expect(typeof services.walletRefresh.createWalletDataRefresher).toBe("function");
    expect(typeof services.walletRefresh.createSseRefreshScheduler).toBe("function");
  });
});

describe("executeDappApproval", () => {
  const identity = {
    c_address: TEST_WALLET_C,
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
      cAddress: TEST_WALLET_C,
      publicKeyHex: "aa".repeat(32),
      network: "stellar:testnet",
    });
  });

  it("forwards resolved signMessageDomain to cryptoWorker.signOffchainMessage", async () => {
    const signed = {
      signatureHex: "bb".repeat(32),
      digestHex: "cc".repeat(32),
      timestamp: 1700000000,
      cAddress: TEST_WALLET_C,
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
    const preimageXdr = makeSorobanAuthPreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
    });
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

    expect(result.cAddress).toBe(TEST_WALLET_C);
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

  it("auto-deploys undeployed wallet accounts from technicalDetail even when summary copy has no missing-account keywords", async () => {
    const unsignedXdr = makeSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "transfer",
      authEntries: [
        makeSorobanAuthEntry({
          walletCAddress: TEST_WALLET_C,
          nonce: 1n,
          contractId: NATIVE_XLM_SAC_TESTNET,
          functionName: "transfer",
        }),
      ],
    });
    const deployAccount = vi.fn(async () => ({ deployed: true }));
    const signAndEnforceEnvelope = vi
      .fn()
      .mockRejectedValueOnce(
        new WalletClientError(
          "RPC_SIMULATION_FAILED",
          undefined,
          "Soroban simulation failed: HostError: Error(Storage, MissingValue)",
        ),
      )
      .mockResolvedValueOnce({
        enforcingTxXdr: "SIGNED_XDR_B64",
        minResourceFeeStroops: "1234",
      });

    const result = await executeDappApproval({
      request: { method: "turq:sign_transaction", unsignedXdr },
      identity,
      cryptoWorker: {
        signOffchainMessage: vi.fn(),
        signSorobanAuth: vi.fn(async () => "dd".repeat(32)),
      },
      deployAccount,
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      formatActionableError: () => "Plain summary with no keywords",
      loadStellarXdr: async () => ({
        ...realStellarXdr,
        resolveExpirationLedger: async () => 50_000,
        signAndEnforceEnvelope,
      }),
    });

    expect(deployAccount).toHaveBeenCalledTimes(1);
    expect(deployAccount).toHaveBeenCalledWith(identity.public_key_hex);
    expect(signAndEnforceEnvelope).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      cAddress: TEST_WALLET_C,
      signedXdr: "SIGNED_XDR_B64",
      minResourceFeeStroops: "1234",
    });
  });
});

describe("DappApprovalReview", () => {
  it("preserves app-specific data-testid attributes and renders message review", () => {
    const adapter = createMockPlatformAdapter({
      navigation: { pathname: "/confirm", fullPath: "/confirm" },
      surface: { surface: "popup", isCompact: true },
    });

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider actions={{ announceNotice: () => {} }}>
          <DappApprovalReview
            request={{
              method: "turq:sign_message",
              appName: "TurqPulse",
              message: "Sign in to TurqPulse",
            }}
            requestingOrigin="https://pulse.turqwallet.xyz"
            walletCAddress={TEST_WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="custom-approve-btn"
            originTestId="custom-origin"
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toContain('data-testid="custom-approve-btn"');
    expect(html).toContain('data-testid="custom-origin"');
    expect(html).toContain("Sign in to TurqPulse");
    expect(html).toContain("https://pulse.turqwallet.xyz");
  });

  it("renders Connecting… when busy for turq:connect and Signing… when busy for signing methods", () => {
    const adapter = createMockPlatformAdapter({
      navigation: { pathname: "/confirm", fullPath: "/confirm" },
      surface: { surface: "popup", isCompact: true },
    });

    const connectHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider actions={{ announceNotice: () => {} }}>
          <DappApprovalReview
            request={{
              method: "turq:connect",
              appName: "TurqPulse",
            }}
            requestingOrigin="https://pulse.turqwallet.xyz"
            walletCAddress={TEST_WALLET_C}
            busy={true}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="connect-approve-btn"
            originTestId="connect-origin"
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(connectHtml).toContain("Connecting…");
    expect(connectHtml).not.toContain("Signing…");

    for (const request of [
      { method: "turq:sign_message" as const, appName: "TurqPulse", message: "Hello" },
      { method: "turq:sign_auth_entry" as const, appName: "TurqPulse", preimageXdr: "AAAA" },
      { method: "turq:sign_transaction" as const, appName: "TurqPulse", unsignedXdr: "AAAA" },
    ]) {
      const signHtml = renderToStaticMarkup(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider actions={{ announceNotice: () => {} }}>
            <DappApprovalReview
              request={request}
              requestingOrigin="https://pulse.turqwallet.xyz"
              walletCAddress={TEST_WALLET_C}
              busy={true}
              onApprove={() => {}}
              onReject={() => {}}
              approveTestId="sign-approve-btn"
              originTestId="sign-origin"
            />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );

      expect(signHtml).toContain("Signing…");
      expect(signHtml).not.toContain("Connecting…");
    }
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function findByTestId(node: FakeNode, testId: string): FakeElement | null {
  return findElement(node, (el) => el.getAttribute("data-testid") === testId);
}

function makeTestAdapter(loadStellarXdr: () => Promise<PlatformStellarXdr>): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: { pathname: "/confirm", fullPath: "/confirm" },
    surface: { surface: "popup", isCompact: true },
    services: { loadStellarXdr },
  });
}

describe("DappApprovalReview lazy Stellar XDR inspection", () => {
  let root: Root | null = null;
  let dom: FakeDomEnv | null = null;
  let container: FakeElement;

  beforeEach(() => {
    dom = setupFakeDom();
    container = dom.container;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom?.cleanup();
    dom = null;
    vi.restoreAllMocks();
  });

  const renderReview = async (
    adapter: PlatformAdapter,
    props: React.ComponentProps<typeof DappApprovalReview>,
  ) => {
    await act(async () => {
      if (!root) {
        root = createRoot(container as unknown as HTMLElement);
      }
      root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider actions={{ announceNotice: () => {} }}>
            <DappApprovalReview {...props} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });
  };

  it("does not invoke services.loadStellarXdr for turq:connect or turq:sign_message", async () => {
    const loadStellarXdr = vi.fn(async () => realStellarXdr);
    const adapter = makeTestAdapter(loadStellarXdr);

    await renderReview(adapter, {
      request: { method: "turq:connect", appName: "TurqPulse" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).not.toHaveBeenCalled();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);

    await renderReview(adapter, {
      request: { method: "turq:sign_message", appName: "TurqPulse", message: "Hi" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).not.toHaveBeenCalled();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
  });

  it("disables confirm while XDR inspection is loading and enables after inspection resolves", async () => {
    const deferred = createDeferred<PlatformStellarXdr>();
    const loadStellarXdr = vi.fn(() => deferred.promise);
    const adapter = makeTestAdapter(loadStellarXdr);
    const preimageXdr = makeSorobanAuthPreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
    });

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(loadStellarXdr).toHaveBeenCalledTimes(1);
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);

    await act(async () => {
      deferred.resolve(realStellarXdr);
      await deferred.promise;
    });

    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
    expect(findByTestId(container, "soroban-auth-payload-hex")?.textContent).toHaveLength(64);
  });

  it("keeps confirm disabled and renders error box when XDR is invalid or loader rejects", async () => {
    const loadStellarXdr = vi.fn(async () => realStellarXdr);
    const adapter = makeTestAdapter(loadStellarXdr);

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: "not-valid-xdr" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    expect(findByTestId(container, "invalid-auth-preimage-alert")).not.toBeNull();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);

    const failingAdapter = makeTestAdapter(
      vi.fn(async () => {
        throw new Error("XDR chunk load failed");
      }),
    );

    await renderReview(failingAdapter, {
      request: { method: "turq:sign_transaction", unsignedXdr: "AAAA" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    const txAlert = findByTestId(container, "invalid-soroban-tx-alert");
    expect(txAlert).not.toBeNull();
    expect(txAlert?.textContent).toContain("Could not read transaction request");
    expect(txAlert?.textContent).not.toContain("XDR chunk load failed");
    expect(findByTestId(container, "dapp-inspection-error-detail")?.textContent).toContain(
      "XDR chunk load failed",
    );
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(true);
  });

  it("cancels stale async inspection results when the request changes before resolution", async () => {
    const firstDeferred = createDeferred<PlatformStellarXdr>();
    const secondDeferred = createDeferred<PlatformStellarXdr>();
    let callCount = 0;
    const loadStellarXdr = vi.fn(() => {
      callCount += 1;
      return callCount === 1 ? firstDeferred.promise : secondDeferred.promise;
    });
    const adapter = makeTestAdapter(loadStellarXdr);
    const validPreimage = makeSorobanAuthPreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
    });

    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: "bad-xdr" },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    // Switch to a valid request before the first inspection finishes.
    await renderReview(adapter, {
      request: { method: "turq:sign_auth_entry", preimageXdr: validPreimage },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-btn",
      originTestId: "origin",
    });

    // Resolve the second (current) request first, then resolve the stale first request.
    await act(async () => {
      secondDeferred.resolve(realStellarXdr);
      await secondDeferred.promise;
    });
    await act(async () => {
      firstDeferred.resolve(realStellarXdr);
      await firstDeferred.promise;
    });

    expect(findByTestId(container, "invalid-auth-preimage-alert")).toBeNull();
    expect(findByTestId(container, "approve-btn")?.disabled).toBe(false);
    expect(findByTestId(container, "soroban-auth-payload-hex")?.textContent).toHaveLength(64);
  });

  it("renders error alert and disables Approve & Sign for truncated turq:sign_auth_entry and turq:sign_transaction", async () => {
    const adapter = makeTestAdapter(vi.fn(async () => realStellarXdr));

    await renderReview(adapter, {
      request: {
        method: "turq:sign_auth_entry",
        appName: "EvilDapp",
        preimageXdr: makePaddedAuthPreimageB64(),
      },
      requestingOrigin: "https://evil.example",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-auth-btn",
      originTestId: "origin-auth",
    });

    const authAlert = findByTestId(container, "invalid-auth-preimage-alert");
    expect(authAlert).not.toBeNull();
    expect(authAlert?.textContent).toContain("Could not read approval request");
    expect(authAlert?.textContent).not.toContain("256-node safety limit");
    expect(findByTestId(container, "dapp-inspection-error-detail")?.textContent).toContain(
      "256-node safety limit",
    );
    expect(findByTestId(container, "approve-auth-btn")?.disabled).toBe(true);

    await renderReview(adapter, {
      request: {
        method: "turq:sign_transaction",
        appName: "EvilDapp",
        unsignedXdr: makePaddedMultiEntryTxB64(),
      },
      requestingOrigin: "https://evil.example",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-tx-btn",
      originTestId: "origin-tx",
    });

    const txAlert = findByTestId(container, "invalid-soroban-tx-alert");
    expect(txAlert).not.toBeNull();
    expect(txAlert?.textContent).toContain("Could not read transaction request");
    expect(txAlert?.textContent).not.toContain("256-node safety limit");
    expect(findByTestId(container, "dapp-inspection-error-detail")?.textContent).toContain(
      "256-node safety limit",
    );
    expect(findByTestId(container, "approve-tx-btn")?.disabled).toBe(true);
  });

  it("keeps plain-language summary above the fold and raw Soroban fields inside TechDetails for auth entries and transactions", async () => {
    const adapter = makeTestAdapter(vi.fn(async () => realStellarXdr));
    const preimage = makeSorobanAuthPreimageB64({
      contractId: NATIVE_XLM_SAC_TESTNET,
      functionName: "transfer",
      nonce: 123n,
      signatureExpirationLedger: 7_500_000,
      args: [
        encodeTypedScVal("address", TEST_WALLET_C),
        encodeTypedScVal("address", TEST_RELAYER_G),
        encodeTypedScVal("i128", "10000000"),
      ],
    });

    await renderReview(adapter, {
      request: {
        method: "turq:sign_auth_entry",
        appName: "TurqPulse",
        preimageXdr: preimage,
        summary: "Tip creator 1 XLM",
      },
      requestingOrigin: "https://pulse.turqwallet.xyz",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-auth-btn",
      originTestId: "origin-auth",
      compact: true,
    });

    const html = container.childNodes.map(serializeFakeNode).join("");
    const [aboveFold, techDetails = ""] = html.split("<details");

    expect(html).toContain('data-compact="true"');
    expect(aboveFold).toContain("Send 1.00 XLM");
    expect(aboveFold).toContain("-1.00 XLM");
    const balanceImpactEl = findByTestId(container, "dapp-review-balance-impact");
    expect(balanceImpactEl?.textContent).toBe("-1.00 XLM");
    expect(balanceImpactEl?.getAttribute("class")).toContain("tabular-nums");
    expect(aboveFold).toContain("Stellar Testnet (Verified)");
    expect(aboveFold).toContain("Free (Sponsored)");
    expect(aboveFold).toContain("App-provided note (unverified)");
    expect(aboveFold).toContain("Tip creator 1 XLM");
    expect(aboveFold).not.toContain(NATIVE_XLM_SAC_TESTNET);
    expect(aboveFold).not.toContain("soroban-auth-function");
    expect(aboveFold).not.toContain("soroban-auth-args");
    expect(aboveFold).not.toContain("soroban-auth-expiration");
    expect(aboveFold).not.toContain("soroban-auth-nonce");
    expect(aboveFold).not.toContain("ML-DSA-65");
    expect(aboveFold).not.toContain("Smart Account");

    expect(techDetails).toContain("soroban-auth-function");
    expect(techDetails).toContain("soroban-auth-args");
    expect(techDetails).toContain("soroban-auth-expiration");
    expect(techDetails).toContain("soroban-auth-nonce");
    expect(techDetails).toContain("CAP-0087, ML-DSA-65");
    expect(techDetails).toContain("soroban-auth-payload-hex");

    // High-risk transaction must keep risk banners and danger CTA above TechDetails.
    const tx = makeSorobanTxXdr({
      outerContractId: NATIVE_XLM_SAC_TESTNET,
      outerMethod: "claim_reward",
      authEntries: [
        makeSorobanAuthEntry({
          walletCAddress: TEST_WALLET_C,
          contractId: TEST_WALLET_C,
          functionName: "rotate_signer",
          nonce: 5n,
          signatureExpirationLedger: 7_500_000,
        }),
      ],
    });

    await renderReview(adapter, {
      request: {
        method: "turq:sign_transaction",
        appName: "EvilDapp",
        unsignedXdr: tx,
        summary: "Claim free reward",
      },
      requestingOrigin: "https://evil.example",
      walletCAddress: TEST_WALLET_C,
      busy: false,
      onApprove: () => {},
      onReject: () => {},
      approveTestId: "approve-tx-btn",
      originTestId: "origin-tx",
      compact: true,
    });

    const txHtml = container.childNodes.map(serializeFakeNode).join("");
    const techDetailsIdx = txHtml.indexOf('data-testid="dapp-tech-details"');
    expect(techDetailsIdx).toBeGreaterThan(-1);
    const txAboveFold = txHtml.slice(0, techDetailsIdx);
    const txTechDetails = txHtml.slice(techDetailsIdx);

    expect(txAboveFold).toContain("soroban-auth-risk-banners");
    expect(txAboveFold).toContain("soroban-auth-risk-self_call_rotate_signer");
    expect(txAboveFold).toContain("approval-bundled-actions");
    expect(txAboveFold).toContain("App-provided note (unverified)");
    expect(txAboveFold).not.toContain("soroban-tx-auth-entries");
    expect(txTechDetails).toContain("soroban-tx-auth-entries");
    expect(txTechDetails).toContain("CAP-0087, ML-DSA-65");
    expect(txHtml).toContain("bg-danger-container text-on-danger-container");
  });
});

describe("Plain-language review copy and locked-state deduplication", () => {
  it("getDappReviewCopy avoids ML-DSA-65, Smart Account, and off-chain jargon across all methods", () => {
    const methods = [
      "turq:connect",
      "turq:sign_message",
      "turq:sign_auth_entry",
      "turq:sign_transaction",
    ] as const;

    for (const method of methods) {
      const copy = getDappReviewCopy(
        { method, appName: "TurqPulse" },
        "https://pulse.turqwallet.xyz",
      );
      const combined = `${copy.title} ${copy.subtitle} ${copy.confirmLabel} ${copy.busyConfirmLabel}`;
      expect(combined).not.toContain("ML-DSA-65");
      expect(combined).not.toContain("Smart Account");
      expect(combined).not.toContain("off-chain");
      expect(copy.title).toContain("TurqPulse");
      expect(copy.busyConfirmLabel).toBe(method === "turq:connect" ? "Connecting…" : "Signing…");
    }

    expect(getDappReviewCopy(null, "https://pulse.turqwallet.xyz").busyConfirmLabel).toBe(
      "Connecting…",
    );

    for (const method of methods) {
      const copyWithoutAppName = getDappReviewCopy({ method }, "https://pulse.turqwallet.xyz");
      expect(copyWithoutAppName.title).toContain("https://pulse.turqwallet.xyz");
    }
  });

  it("renders locked ApproveDetailView with a single BrandLogo and single unlock heading/subtitle", () => {
    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/approve/test-id",
        fullPath: "/approve/test-id",
        params: { approvalId: "test-id" },
      },
      surface: { surface: "web", isCompact: false },
    });

    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider auth={{ status: "locked", identity: null }} data={{ approvals: [] }}>
          <ApproveDetailView />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    const headings = html.match(/<h[1-6]\b[^>]*>/g) ?? [];
    const logoMarks = html.match(/data-testid="brand-logo-img"/g) ?? [];
    const lightLogos = html.match(/data-testid="brand-logo-img-light"/g) ?? [];
    const darkLogos = html.match(/data-testid="brand-logo-img-dark"/g) ?? [];
    expect(headings.length).toBe(1);
    expect(html).toContain(">Unlock your wallet</h1>");
    expect(logoMarks.length).toBe(1);
    expect(lightLogos.length).toBe(1);
    expect(darkLogos.length).toBe(1);
  });
});
