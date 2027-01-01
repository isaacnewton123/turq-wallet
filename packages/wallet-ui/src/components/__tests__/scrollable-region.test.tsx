import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  InspectedSorobanAuthPreimage,
  InspectedSorobanTransaction,
  InspectedSorobanTxAuth,
} from "@turq/wallet-core/stellar-xdr";
import {
  DappApprovalReview,
  PlatformAdapterProvider,
  ReviewErrorBox,
  ScrollableRegion as IndexScrollableRegion,
  SorobanAuthReviewRows,
  SorobanTransactionReviewRows,
  SorobanTxAuthReview,
} from "../../index";
import { ScrollableRegion as PrimitivesScrollableRegion } from "../../primitives";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider } from "../../testing/wallet-test-provider";
import { ScrollableRegion } from "../scrollable-region";

const currentDir = import.meta.dirname;
const walletUiRoot = resolve(currentDir, "../../..");
const a11yCss = readFileSync(resolve(currentDir, "../../styles/a11y.css"), "utf8");
const packageJson = JSON.parse(readFileSync(resolve(walletUiRoot, "package.json"), "utf8")) as {
  exports: Record<string, string>;
};

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const CONTRACT_C = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2Q7W";

describe("ScrollableRegion primitive", () => {
  it("is exported from index.ts, primitives.ts, and package.json ./scrollable-region", () => {
    expect(IndexScrollableRegion).toBe(ScrollableRegion);
    expect(PrimitivesScrollableRegion).toBe(ScrollableRegion);
    expect(packageJson.exports["./scrollable-region"]).toBe(
      "./src/components/scrollable-region.tsx",
    );
  });

  it("renders a focusable div region with aria-label by default", () => {
    const html = renderToStaticMarkup(
      <ScrollableRegion label="Contract arguments" className="max-h-36 overflow-auto">
        <ol>
          <li>arg-1</li>
          <li>arg-2</li>
        </ol>
      </ScrollableRegion>,
    );

    expect(html).toMatch(
      /^<div role="region" tabindex="0" aria-label="Contract arguments" class="[^"]*turq-scrollable-region[^"]*max-h-36 overflow-auto">/,
    );
    expect(html).not.toContain("aria-labelledby=");
    expect(html).toContain("<ol><li>arg-1</li><li>arg-2</li></ol></div>");
  });

  it("renders a focusable pre region with aria-labelledby and preserves id and data-testid", () => {
    const html = renderToStaticMarkup(
      <ScrollableRegion
        as="pre"
        labelledBy="payload-heading"
        id="full-public-key-hex"
        data-testid="migration-unsigned-xdr"
        className="max-h-32 overflow-auto"
      >
        AAAA_SAMPLE_XDR
      </ScrollableRegion>,
    );

    expect(html).toMatch(/^<pre /);
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-labelledby="payload-heading"');
    expect(html).not.toContain("aria-label=");
    expect(html).toContain('id="full-public-key-hex"');
    expect(html).toContain('data-testid="migration-unsigned-xdr"');
    expect(html).toContain(">AAAA_SAMPLE_XDR</pre>");
    expect(html).not.toContain("<code");
  });

  it('wraps children in <code translate="no"> when as="pre" and code is enabled', () => {
    const html = renderToStaticMarkup(
      <ScrollableRegion
        as="pre"
        code
        label="Unsigned transaction XDR"
        data-testid="code-region"
        className="max-h-32 overflow-auto"
      >
        AAAA_SAMPLE_XDR
      </ScrollableRegion>,
    );

    expect(html).toMatch(/^<pre /);
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Unsigned transaction XDR"');
    expect(html).not.toContain(" code=");
    expect(html).toContain('><code translate="no">AAAA_SAMPLE_XDR</code></pre>');
  });

  it("defines inset :focus-visible outline styles in a11y.css for default and forced-colors modes", () => {
    expect(a11yCss).toMatch(
      /\.turq-scrollable-region:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary\);[^}]*outline-offset:\s*-2px;/s,
    );

    const forcedColorsMatch = a11yCss.match(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*)$/,
    );
    expect(forcedColorsMatch).not.toBeNull();
    const forcedColorsBlock = forcedColorsMatch?.[1] ?? "";
    expect(forcedColorsBlock).toMatch(
      /\.turq-scrollable-region:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight;[^}]*outline-offset:\s*-2px;/s,
    );
  });
});

const EMPTY_RISKS = {
  isHighRisk: false,
  hasSelfCallDanger: false,
  hasNetworkWarning: false,
  warnings: [],
};

describe("ScrollableRegion adoption in review components", () => {
  it("wraps SorobanAuthReviewRows <ol> arguments in ScrollableRegion while preserving native list semantics", () => {
    const inspected: InspectedSorobanAuthPreimage = {
      preimageType: "envelopeTypeSorobanAuthorization",
      networkIdHex: "aa".repeat(32),
      networkName: "Stellar Testnet",
      expectedNetworkName: "Stellar Testnet",
      networkMatchesExpected: true,
      payloadHex: "bb".repeat(32),
      nonce: "12345",
      signatureExpirationLedger: 7_000_000,
      authorizingAddress: WALLET_C,
      rootInvocation: {
        kind: "contract_fn",
        contractId: CONTRACT_C,
        functionName: "transfer",
        args: ["C...FROM", "C...TO", "10000000"],
        argsTruncated: false,
        subInvocations: [],
        subInvocationsTruncated: false,
      },
      totalInvocationCount: 1,
      hasTruncatedValues: false,
      risks: EMPTY_RISKS,
    };

    const html = renderToStaticMarkup(
      <SorobanAuthReviewRows inspected={inspected} walletCAddress={WALLET_C} />,
    );

    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Contract arguments"');
    expect(html).toMatch(/<div[^>]*role="region"[^>]*tabindex="0"[^>]*><ol class="/);
    expect(html).not.toMatch(/<ol[^>]*role="region"/);
    expect(html).not.toMatch(/<ol[^>]*tabindex=/);
  });

  it("wraps SorobanTransactionReviewRows <ol> arguments in ScrollableRegion without overriding <ol> role", () => {
    const inspected: InspectedSorobanTransaction = {
      networkIdHex: "aa".repeat(32),
      networkPassphrase: "Test SDF Network ; September 2015",
      networkName: "Stellar Testnet",
      expectedNetworkName: "Stellar Testnet",
      networkMatchesExpected: true,
      outerInvocation: {
        kind: "contract_fn",
        contractId: CONTRACT_C,
        functionName: "deposit",
        args: ["10000000", "XLM"],
        argsTruncated: false,
        subInvocations: [],
        subInvocationsTruncated: false,
      },
      authEntries: [],
      totalAuthEntryCount: 0,
      matchingWalletAuthEntryCount: 0,
      authEntriesTruncated: false,
      totalInvocationCount: 1,
      hasTruncatedValues: false,
      risks: EMPTY_RISKS,
    };

    const html = renderToStaticMarkup(
      <SorobanTransactionReviewRows inspected={inspected} walletCAddress={WALLET_C} />,
    );

    expect(html).toContain('aria-label="Transaction arguments"');
    expect(html).toMatch(/<div[^>]*role="region"[^>]*tabindex="0"[^>]*><ol class="/);
    expect(html).not.toMatch(/<ol[^>]*role="region"/);
  });

  it("wraps SorobanTxAuthReview <ol> arguments with unique labels per authorization entry", () => {
    const inspected: InspectedSorobanTxAuth = {
      operationType: "invokeHostFunction",
      contractId: CONTRACT_C,
      method: "transfer",
      argCount: 1,
      networkIdHex: "aa".repeat(32),
      networkName: "Stellar Testnet",
      expectedNetworkName: "Stellar Testnet",
      networkMatchesExpected: true,
      walletAuthCount: 2,
      hasNestedSubInvocations: false,
      hasTruncatedValues: false,
      entries: [
        {
          index: 0,
          credentialType: "sorobanCredentialsAddress",
          authorizingAddress: WALLET_C,
          matchesWallet: true,
          usesDelegates: false,
          nonce: "1",
          signatureExpirationLedger: 7_000_000,
          rootInvocation: {
            kind: "contract_fn",
            contractId: CONTRACT_C,
            functionName: "transfer",
            args: ["arg-a"],
            argsTruncated: false,
            subInvocations: [],
            subInvocationsTruncated: false,
          },
          totalInvocationCount: 1,
          hasSubInvocations: false,
          hasTruncatedValues: false,
          risks: EMPTY_RISKS,
        },
        {
          index: 1,
          credentialType: "sorobanCredentialsAddress",
          authorizingAddress: WALLET_C,
          matchesWallet: true,
          usesDelegates: false,
          nonce: "2",
          signatureExpirationLedger: 7_000_000,
          rootInvocation: {
            kind: "contract_fn",
            contractId: CONTRACT_C,
            functionName: "approve",
            args: ["arg-b"],
            argsTruncated: false,
            subInvocations: [],
            subInvocationsTruncated: false,
          },
          totalInvocationCount: 1,
          hasSubInvocations: false,
          hasTruncatedValues: false,
          risks: EMPTY_RISKS,
        },
      ],
      risks: EMPTY_RISKS,
    };

    const html = renderToStaticMarkup(
      <SorobanTxAuthReview inspected={inspected} walletCAddress={WALLET_C} />,
    );

    expect(html).toContain('aria-label="Authorization #1 arguments"');
    expect(html).toContain('aria-label="Authorization #2 arguments"');
    expect(html).not.toMatch(/<ol[^>]*role="region"/);
  });

  it("renders ScrollableRegion for message, preimage XDR, and unsigned XDR in DappApprovalReview", () => {
    const adapter = createMockPlatformAdapter({
      navigation: { pathname: "/confirm", fullPath: "/confirm" },
    });
    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider actions={{ announceNotice: () => {} }}>
          <DappApprovalReview
            request={{
              method: "turq:sign_message",
              appName: "TurqPulse",
              message: "Verify this signing message",
              preimageXdr: "PREIMAGE_XDR_SAMPLE",
              unsignedXdr: "UNSIGNED_XDR_SAMPLE",
            }}
            requestingOrigin="https://pulse.turqwallet.xyz"
            walletCAddress={WALLET_C}
            busy={false}
            onApprove={() => {}}
            onReject={() => {}}
            approveTestId="approve-btn"
            originTestId="origin-label"
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(html).toMatch(
      /<pre role="region" tabindex="0" aria-label="Message to sign"[^>]*>Verify this signing message<\/pre>/,
    );
    expect(html).not.toMatch(
      /<pre role="region" tabindex="0" aria-label="Message to sign"[^>]*><code/,
    );
    expect(html).toMatch(
      /<pre[^>]*data-testid="soroban-auth-raw-xdr"[^>]*role="region" tabindex="0" aria-label="Preimage XDR"[^>]*><code translate="no">PREIMAGE_XDR_SAMPLE<\/code><\/pre>/,
    );
    expect(html).toMatch(
      /<pre role="region" tabindex="0" aria-label="Unsigned transaction XDR"[^>]*><code translate="no">UNSIGNED_XDR_SAMPLE<\/code><\/pre>/,
    );
  });

  it('renders ReviewErrorBox diagnostic output in ScrollableRegion with role="region", tabindex="0", accessible name, and <code translate="no">', () => {
    const html = renderToStaticMarkup(
      <ReviewErrorBox
        title="Transaction check failed"
        technicalDetail="Soroban simulation failed: HostError: Error(Contract, #7)"
        testId="sim-error-box"
      >
        This transaction could not be checked right now.
      </ReviewErrorBox>,
    );

    const labelMatch = html.match(/<span id="([^"]+)"[^>]*>Diagnostic output<\/span>/);
    expect(labelMatch).not.toBeNull();
    const diagnosticLabelId = labelMatch?.[1];

    expect(html).toContain('data-testid="sim-error-box-tech-detail-text"');
    expect(html).toMatch(
      new RegExp(
        `<pre[^>]*data-testid="sim-error-box-tech-detail-text"[^>]*role="region" tabindex="0" aria-labelledby="${diagnosticLabelId}"[^>]*class="[^"]*turq-scrollable-region[^"]*"[^>]*><code translate="no">Soroban simulation failed: HostError: Error\\(Contract, #7\\)<\\/code><\\/pre>`,
      ),
    );
  });
});
