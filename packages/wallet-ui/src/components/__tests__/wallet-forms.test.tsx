import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatActionableError } from "@turq/wallet-core/api-client";
import { WalletCryptoError } from "@turq/wallet-core/crypto/worker-protocol";
import {
  ALL_SCOPES,
  AgentPairView,
  AgentsView,
  AuditView,
  EXPIRATION_OPTIONS,
  ExploreView,
  FullReviewGateScaffold,
  FullReviewScaffold,
  KeyRotationModal,
  NON_PROSE_INPUT_PROPS,
  OnboardingStudio,
  PER_TX_EXCEEDS_DAILY_ERROR,
  PasswordInput,
  PlatformAdapterProvider,
  ReviewCard,
  ReviewInlineGateCard,
  ReviewTwoButtonFooter,
  SendSignView,
  SettingsView,
  UnlockScreen,
  toggleAgentScope,
  validateAgentPolicy,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformStellarXdr,
} from "../../index";
import { AgentSetupCard } from "../agent-setup-card";
import { NON_PROSE_INPUT_PROPS as PRIMITIVES_NON_PROSE_INPUT_PROPS } from "../../primitives";
import {
  FakeElement,
  FakeEvent,
  findElement,
  findElements,
  setCheckboxChecked,
  setInputValue,
  type FakeNode,
} from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("Wallet form hardening", () => {
  let dom: FakeDomMountEnv<Root>;
  let container: FakeElement;

  beforeEach(() => {
    dom = createFakeDomMount({ createRoot, act });
    container = dom.container;
  });

  afterEach(async () => {
    await dom.cleanup();
  });

  const mount = (node: React.ReactNode) => {
    act(() => {
      dom.root.render(node);
    });
  };

  it("PasswordInput renders required attributes and keeps static aria-label while toggling aria-pressed", () => {
    mount(
      React.createElement(PasswordInput, {
        id: "test-pw",
        name: "password",
        autoComplete: "current-password",
        minLength: 8,
        enterKeyHint: "go",
        value: "secret123",
        onChange: () => {},
      }),
    );

    const input = findElement(container, (el) => el.tagName === "INPUT");
    const toggle = findElement(container, (el) => el.tagName === "BUTTON");

    expect(input).not.toBeNull();
    expect(toggle).not.toBeNull();
    expect(input?.getAttribute("type")).toBe("password");
    expect(input?.getAttribute("name")).toBe("password");
    expect(input?.getAttribute("autocomplete")).toBe("current-password");
    expect(input?.getAttribute("minlength")).toBe("8");
    expect(input?.getAttribute("enterkeyhint")).toBe("go");
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("autocorrect")).toBe("off");
    expect(toggle?.getAttribute("type")).toBe("button");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("text");
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("autocorrect")).toBe("off");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("password");
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("autocorrect")).toBe("off");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show password");
  });

  it("PasswordInput keeps a custom showLabel unchanged when toggled", () => {
    mount(
      React.createElement(PasswordInput, {
        id: "test-confirm-pw",
        name: "confirm-password",
        autoComplete: "new-password",
        showLabel: "Show confirm password",
        value: "secret123",
        onChange: () => {},
      }),
    );

    const input = findElement(container, (el) => el.tagName === "INPUT");
    const toggle = findElement(container, (el) => el.tagName === "BUTTON");

    expect(input?.getAttribute("type")).toBe("password");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("text");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");

    act(() => {
      toggle?.dispatchEvent(new FakeEvent("click"));
    });

    expect(input?.getAttribute("type")).toBe("password");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.getAttribute("aria-label")).toBe("Show confirm password");
  });

  it("UnlockScreen uses PasswordInput, keeps empty submit enabled, and shows inline error with focus routing", () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({ status: "locked" });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(UnlockScreen),
        ),
      ),
    );

    const input = findElement(container, (el) => el.id === "unlock-passphrase");
    const submitBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    const form = findElement(container, (el) => el.tagName === "FORM");
    const toggleBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Show password",
    );

    expect(input?.getAttribute("name")).toBe("password");
    expect(input?.getAttribute("autocomplete")).toBe("current-password");
    expect(toggleBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const errorId = input?.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    const inlineError = findElement(container, (el) => el.id === errorId);
    expect(inlineError?.textContent).toContain("Enter your password to unlock your wallet.");
    expect(inlineError?.getAttribute("role")).toBeNull();
    expect(input?.focused).toBe(true);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
  });

  it("ReviewInlineGateCard renders PasswordInput and ReviewTwoButtonFooter supports confirmForm", () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({ status: "locked" });

    const gateHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(ReviewInlineGateCard, { status: "locked" }),
        ),
      ),
    );

    expect(gateHtml).toContain('id="review-unlock-passphrase"');
    expect(gateHtml).toContain('name="password"');
    expect(gateHtml).toContain('autoComplete="current-password"');
    expect(gateHtml).toContain('aria-pressed="false"');
    expect(gateHtml).toContain('aria-label="Show password"');

    const footerWithFormHtml = renderToStaticMarkup(
      React.createElement(ReviewTwoButtonFooter, {
        cancelLabel: "Cancel",
        onCancel: () => {},
        confirmLabel: "Allow",
        confirmForm: "agent-pair-form",
        confirmTestId: "pair-approve-btn",
      }),
    );

    expect(footerWithFormHtml).toContain('type="submit"');
    expect(footerWithFormHtml).toContain('form="agent-pair-form"');
    expect(footerWithFormHtml).toContain("min-w-0 whitespace-normal break-words text-center");
    expect(footerWithFormHtml).not.toContain("truncate");

    const footerWithoutFormHtml = renderToStaticMarkup(
      React.createElement(ReviewTwoButtonFooter, {
        cancelLabel: "Cancel",
        onCancel: () => {},
        confirmLabel: "Pause wallet now",
        onConfirm: () => {},
      }),
    );

    expect(footerWithoutFormHtml).not.toContain('type="submit"');
    expect(footerWithoutFormHtml).toContain("min-w-0 rounded-full border border-hairline");
    expect(footerWithoutFormHtml).toContain("min-w-0 gap-1.5 rounded-full");
    expect(footerWithoutFormHtml).toContain("min-w-0 whitespace-normal break-words text-center");
    expect(footerWithoutFormHtml).not.toContain("truncate");
  });

  it("ReviewCard renders h1 by default and h2 when headingLevel='h2' is passed", () => {
    const adapter = createMockPlatformAdapter();

    const defaultHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <ReviewCard title="Standalone Review">
          <p>Body content</p>
        </ReviewCard>
      </PlatformAdapterProvider>,
    );

    expect(defaultHtml.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(defaultHtml.match(/<h2\b/g) ?? []).toHaveLength(0);
    expect(defaultHtml).toMatch(/<h1\b[^>]*>Standalone Review<\/h1>/);

    const nestedHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <ReviewCard title="Nested Review" headingLevel="h2">
          <p>Body content</p>
        </ReviewCard>
      </PlatformAdapterProvider>,
    );

    expect(nestedHtml.match(/<h1\b/g) ?? []).toHaveLength(0);
    expect(nestedHtml.match(/<h2\b/g) ?? []).toHaveLength(1);
    expect(nestedHtml).toMatch(/<h2\b[^>]*>Nested Review<\/h2>/);

    const standaloneHtml = renderToStaticMarkup(
      <ReviewCard hideHeader>
        <p>Context-free body</p>
      </ReviewCard>,
    );
    expect(standaloneHtml).toContain("Context-free body");
  });

  it("FullReviewScaffold with nested ReviewInlineGateCard renders one h1 and one h2 in locked and no_vault states", () => {
    const adapter = createMockPlatformAdapter();

    const lockedWallet = createWalletTestSlices({ status: "locked", identity: null });
    const lockedHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={lockedWallet}>
          <FullReviewScaffold headerLabel="Wallet Review" title="Unlock to review">
            <ReviewInlineGateCard status="locked" />
          </FullReviewScaffold>
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(lockedHtml.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(lockedHtml.match(/<h2\b/g) ?? []).toHaveLength(1);
    expect(lockedHtml).toMatch(/<h1\b[^>]*>Unlock to review<\/h1>/);
    expect(lockedHtml).toMatch(/<h2\b[^>]*>Unlock your wallet<\/h2>/);

    const noVaultWallet = createWalletTestSlices({ status: "no_vault", identity: null });
    const noVaultHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={noVaultWallet}>
          <FullReviewScaffold headerLabel="Wallet Review" title="Unlock to review">
            <ReviewInlineGateCard status="no_vault" />
          </FullReviewScaffold>
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(noVaultHtml.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(noVaultHtml.match(/<h2\b/g) ?? []).toHaveLength(1);
    expect(noVaultHtml).toMatch(/<h1\b[^>]*>Unlock to review<\/h1>/);
    expect(noVaultHtml).toMatch(/<h2\b[^>]*>Set up your wallet first<\/h2>/);
  });

  it("FullReviewGateScaffold maps status to heading/subtitle, omits subtitle while loading, and forwards custom lockedTitle and compact", () => {
    const adapter = createMockPlatformAdapter();

    const noVaultWallet = createWalletTestSlices({ status: "no_vault", identity: null });
    const noVaultHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={noVaultWallet}>
          <FullReviewGateScaffold
            status="no_vault"
            headerLabel="Wallet Review"
            noVaultSubtitle="Create a wallet before continuing."
            lockedSubtitle="Unlock to review this request."
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(noVaultHtml.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(noVaultHtml.match(/<h2\b/g) ?? []).toHaveLength(0);
    expect(noVaultHtml).toMatch(/<h1\b[^>]*>Set up your wallet first<\/h1>/);
    expect(noVaultHtml).toContain("Create a wallet before continuing.");
    expect(noVaultHtml).not.toContain("Unlock to review this request.");

    const loadingWallet = createWalletTestSlices({ status: "loading", identity: null });
    const loadingHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={loadingWallet}>
          <FullReviewGateScaffold
            status="loading"
            headerLabel="Wallet Review"
            noVaultSubtitle="Create a wallet before continuing."
            lockedSubtitle="Unlock to review this request."
            loadingText="Loading pairing request…"
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(loadingHtml).toMatch(/<h1\b[^>]*>Loading request…<\/h1>/);
    expect(loadingHtml).not.toContain("Create a wallet before continuing.");
    expect(loadingHtml).not.toContain("Unlock to review this request.");
    expect(loadingHtml).toContain("Loading pairing request…");

    const lockedWallet = createWalletTestSlices({ status: "locked", identity: null });
    const lockedHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={lockedWallet}>
          <FullReviewGateScaffold
            status="locked"
            headerLabel="Sign in with Turq"
            lockedTitle="Unlock to connect AI Assistant"
            noVaultSubtitle="Create a wallet before continuing."
            lockedSubtitle="Unlock to review this request."
            compact
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(lockedHtml.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(lockedHtml.match(/<h2\b/g) ?? []).toHaveLength(0);
    expect(lockedHtml).toMatch(/<h1\b[^>]*>Unlock to connect AI Assistant<\/h1>/);
    expect(lockedHtml).toContain("Unlock to review this request.");
    expect(lockedHtml).toContain('data-compact="true"');
    expect(lockedHtml).toContain('id="review-unlock-passphrase"');

    const unlockedWithoutIdentityWallet = createWalletTestSlices({
      status: "unlocked",
      identity: null,
    });
    const unlockedFallbackHtml = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <WalletTestProvider value={unlockedWithoutIdentityWallet}>
          <FullReviewGateScaffold
            status="unlocked"
            headerLabel="Wallet Review"
            noVaultSubtitle="Create a wallet before continuing."
            lockedSubtitle="Unlock to review this request."
          />
        </WalletTestProvider>
      </PlatformAdapterProvider>,
    );

    expect(unlockedFallbackHtml).toMatch(/<h1\b[^>]*>Unlock your wallet<\/h1>/);
    expect(unlockedFallbackHtml).toContain("Unlock to review this request.");
  });

  it("OnboardingStudio renders persistent 8-char password helper text and wraps Step 3 in a semantic form", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    // Step 1 -> Step 2 (Create password)
    const createBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const pwInput = findElement(container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(container, (el) => el.id === "onboard-password-confirm");
    expect(pwInput?.getAttribute("name")).toBe("new-password");
    expect(pwInput?.getAttribute("autocomplete")).toBe("new-password");
    expect(pwInput?.getAttribute("minlength")).toBe("8");
    expect(pwInput?.getAttribute("placeholder")).not.toContain("8 characters");

    const describedBy = pwInput?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const hintEl = findElement(container, (el) => el.id === describedBy);
    expect(hintEl?.textContent).toContain("8 characters");

    expect(confirmInput?.getAttribute("name")).toBe("confirm-password");
    expect(confirmInput?.getAttribute("autocomplete")).toBe("new-password");
    expect(confirmInput?.getAttribute("minlength")).toBe("8");

    const toggles = findElements(
      container,
      (el) =>
        el.tagName === "BUTTON" &&
        el.hasAttribute("aria-pressed") &&
        Boolean(el.getAttribute("aria-label")?.toLowerCase().includes("password")),
    );
    expect(toggles.length).toBe(2);
  });

  it("OnboardingStudio Step 3 submits via form and validates backup checkbox", async () => {
    const adapter = createMockPlatformAdapter({
      extension: {
        onboardingDraft: {
          read: vi.fn(async () => ({
            step: 3 as const,
            flow: "create" as const,
            generatedMnemonic:
              "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
            restorePhrase: "",
            backedUp: false,
          })),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
      },
    });
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = findElement(container, (el) => el.tagName === "FORM");
    const checkbox = findElement(container, (el) => el.id === "confirm-mnemonic-backup");
    const submitBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-final-create-btn",
    );

    expect(form).not.toBeNull();
    expect(checkbox?.hasAttribute("required")).toBe(true);
    expect(submitBtn?.getAttribute("type")).toBe("submit");

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const backupErrorId = checkbox?.getAttribute("aria-describedby");
    expect(backupErrorId).toBeTruthy();
    const inlineError = findElement(container, (el) => el.id === backupErrorId);
    expect(inlineError?.textContent).toContain("24-word recovery phrase");
    expect(inlineError?.getAttribute("role")).toBeNull();
    expect(checkbox?.focused).toBe(true);
  });

  it("SettingsView wraps spending limit in a form, uses PasswordInput for reveal, and sets URL hints", async () => {
    const requestTxApproval = vi.fn(async () => null);
    const adapter = createMockPlatformAdapter({
      extension: {
        endpoints: {
          defaults: {
            prodApiUrl: "https://api.turqwallet.xyz",
            localApiUrl: "http://127.0.0.1:4000",
            testnetRpcUrl: "https://soroban-testnet.stellar.org",
          },
          load: vi.fn(async () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          })),
          getCached: () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          }),
          save: vi.fn(async (v) => ({
            apiUrl: v.apiUrl ?? "https://api.turqwallet.xyz",
            rpcUrl: v.rpcUrl ?? "https://soroban-testnet.stellar.org",
            webAppUrl: v.webAppUrl ?? "https://app.turqwallet.xyz",
          })),
          subscribeChanged: () => () => {},
        },
      },
    });
    const wallet = createWalletTestSlices({ requestTxApproval });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    // Spending limit form
    const maxPerTxInput = findElement(container, (el) => el.id === "max-pertx-input");
    const maxPerTxLabel = findElement(
      container,
      (el) => el.tagName === "LABEL" && el.getAttribute("for") === "max-pertx-input",
    );
    expect(maxPerTxLabel).not.toBeNull();
    expect(maxPerTxLabel?.className).not.toContain("sr-only");
    expect(maxPerTxLabel?.textContent.trim()).toBe("Spending limit in XLM");
    let spendingForm: FakeNode | null = maxPerTxInput;
    while (
      spendingForm &&
      !(spendingForm instanceof FakeElement && spendingForm.tagName === "FORM")
    ) {
      spendingForm = spendingForm.parentNode;
    }
    expect(spendingForm).not.toBeNull();
    const setLimitBtn = findElement(
      spendingForm!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Set limit"),
    );
    const removeLimitBtn = findElement(
      spendingForm!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove limit"),
    );
    expect(setLimitBtn?.getAttribute("type")).toBe("submit");
    expect(removeLimitBtn).toBeNull();
    expect(maxPerTxInput?.value).toBe("");
    const maxPerTxPlaceholder = maxPerTxInput?.getAttribute("placeholder") ?? "";
    expect(maxPerTxPlaceholder).toBe("250");
    expect(adapter.services.stroops.parseUserAmountToStroops(maxPerTxPlaceholder)).toBe(
      2_500_000_000n,
    );

    // Reveal recovery phrase password input
    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    expect(revealInput?.getAttribute("name")).toBe("current-password");
    expect(revealInput?.getAttribute("autocomplete")).toBe("current-password");

    // Endpoint URL inputs
    const apiUrl = findElement(container, (el) => el.id === "settings-api-url");
    const rpcUrl = findElement(container, (el) => el.id === "settings-rpc-url");
    expect(maxPerTxInput?.getAttribute("autocapitalize")).toBe("none");
    expect(maxPerTxInput?.getAttribute("spellcheck")).toBe("false");
    expect(maxPerTxInput?.getAttribute("autocorrect")).toBe("off");
    expect(maxPerTxInput?.hasAttribute("required")).toBe(true);
    expect(maxPerTxInput?.getAttribute("aria-invalid")).toBe("false");
    expect(apiUrl?.getAttribute("name")).toBe("apiUrl");
    expect(apiUrl?.getAttribute("inputmode")).toBe("url");
    expect(apiUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(apiUrl?.getAttribute("spellcheck")).toBe("false");
    expect(apiUrl?.getAttribute("autocorrect")).toBe("off");
    expect(apiUrl?.getAttribute("enterkeyhint")).toBe("next");
    expect(rpcUrl?.getAttribute("name")).toBe("rpcUrl");
    expect(rpcUrl?.getAttribute("inputmode")).toBe("url");
    expect(rpcUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(rpcUrl?.getAttribute("spellcheck")).toBe("false");
    expect(rpcUrl?.getAttribute("autocorrect")).toBe("off");
    expect(rpcUrl?.getAttribute("enterkeyhint")).toBe("done");

    // All three inline SettingsView forms have aria-labelledby pointing to visible headings
    const forms = findElements(container, (el) => el.tagName === "FORM");
    expect(forms.length).toBe(3);
    for (const formEl of forms) {
      const labelledBy = formEl.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const heading = findElement(container, (el) => el.id === labelledBy);
      expect(heading?.textContent.trim().length).toBeGreaterThan(0);
    }

    // Key rotation modal raw hex TechDetails disclosure still enforces non-prose attributes on #rotate-pk-hex
    const openRotateBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "open-key-rotation-btn",
    );
    expect(openRotateBtn).not.toBeNull();
    await act(async () => {
      openRotateBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const rawHexDetails = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "rotate-raw-hex-details",
    );
    expect(rawHexDetails?.tagName).toBe("DETAILS");
    const rotatePkHex = findElement(rawHexDetails!, (el) => el.id === "rotate-pk-hex");
    expect(rotatePkHex?.getAttribute("autocapitalize")).toBe("none");
    expect(rotatePkHex?.getAttribute("spellcheck")).toBe("false");
    expect(rotatePkHex?.getAttribute("autocorrect")).toBe("off");
  });

  it("SettingsView validates spending limit before loading XDR, disables buttons while busy, reports async errors, and uses Pure black dark copy", async () => {
    let resolveApproval: (() => void) | null = null;
    const encodeTypedScVal = vi.fn((type: string, val: string) => ({ type, val }));
    const loadStellarXdr = vi.fn(
      async () =>
        ({
          encodeTypedScVal,
        }) as unknown as PlatformStellarXdr,
    );
    const requestTxApproval = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveApproval = () => resolve(null);
        }),
    );
    const announceNotice = vi.fn();
    const adapter = createMockPlatformAdapter({
      services: { loadStellarXdr },
    });
    const wallet = createWalletTestSlices({
      requestTxApproval,
      announceNotice,
      accountInfo: {
        c_address: WALLET_C,
        network: "testnet",
        deployed: true,
        is_frozen: false,
        ml_dsa_public_key_hex: "aa".repeat(1952),
        max_per_tx_stroops: "2500000000",
        balances: [],
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const maxPerTxInput = findElement(container, (el) => el.id === "max-pertx-input")!;
    const spendingForm = findParentForm(maxPerTxInput)!;
    const getSetLimitBtn = () =>
      findElement(
        spendingForm,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Set limit"),
      )!;
    const getRemoveLimitBtn = () =>
      findElement(
        spendingForm,
        (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove limit"),
      )!;

    // Invalid input fails validation before loading Stellar XDR
    act(() => {
      setInputValue(maxPerTxInput, "250 XLM");
    });
    await act(async () => {
      spendingForm.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(loadStellarXdr).not.toHaveBeenCalled();
    expect(maxPerTxInput.getAttribute("aria-invalid")).toBe("true");
    expect(findElement(container, (el) => el.id === "max-pertx-input-error")).not.toBeNull();
    expect(getSetLimitBtn().hasAttribute("disabled")).toBe(false);
    expect(getRemoveLimitBtn().hasAttribute("disabled")).toBe(false);

    // Remove limit succeeds even while input draft is invalid, and disables both buttons while pending
    await act(async () => {
      getRemoveLimitBtn().dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(loadStellarXdr).toHaveBeenCalledTimes(1);
    expect(requestTxApproval).toHaveBeenCalledTimes(1);
    expect(encodeTypedScVal).toHaveBeenCalledWith("option_i128", "none");
    expect(getSetLimitBtn().hasAttribute("disabled")).toBe(true);
    expect(getRemoveLimitBtn().hasAttribute("disabled")).toBe(true);

    // Duplicate submit while busy is ignored
    await act(async () => {
      spendingForm.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(requestTxApproval).toHaveBeenCalledTimes(1);

    // Completing approval re-enables both buttons
    await act(async () => {
      resolveApproval?.();
      await Promise.resolve();
    });
    expect(getSetLimitBtn().hasAttribute("disabled")).toBe(false);
    expect(getRemoveLimitBtn().hasAttribute("disabled")).toBe(false);

    // Async failure from requestTxApproval sets inline error, announces notice, and resets busy state
    act(() => {
      setInputValue(maxPerTxInput, "100");
    });
    requestTxApproval.mockRejectedValueOnce(new Error("Relayer unavailable."));
    await act(async () => {
      spendingForm.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(maxPerTxInput.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "max-pertx-input-error")?.textContent,
    ).toContain("Relayer unavailable.");
    expect(announceNotice).toHaveBeenCalledWith("error", "Relayer unavailable.");
    expect(getSetLimitBtn().hasAttribute("disabled")).toBe(false);
    expect(getRemoveLimitBtn().hasAttribute("disabled")).toBe(false);

    // Async failure from loadStellarXdr sets inline error, announces notice, and resets busy state
    loadStellarXdr.mockRejectedValueOnce(new Error("XDR module failed."));
    await act(async () => {
      spendingForm.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      findElement(container, (el) => el.id === "max-pertx-input-error")?.textContent,
    ).toContain("XDR module failed.");
    expect(announceNotice).toHaveBeenCalledWith("error", "XDR module failed.");
    expect(getSetLimitBtn().hasAttribute("disabled")).toBe(false);
    expect(getRemoveLimitBtn().hasAttribute("disabled")).toBe(false);
  });

  it("SettingsView describes dark theme preference as Pure black dark", () => {
    const metaListeners = new Map<string, Set<() => void>>();
    let colorSchemeContent = "light dark";
    const metaEl = {
      getAttribute: (name: string) => (name === "content" ? colorSchemeContent : null),
      setAttribute: (name: string, value: string) => {
        if (name === "content") colorSchemeContent = value;
      },
      remove: vi.fn(),
    };
    const origQuerySelectorAll = document.querySelectorAll.bind(document);
    vi.spyOn(document, "querySelectorAll").mockImplementation((selector: string) => {
      if (selector === 'meta[name="color-scheme"]') {
        return [metaEl] as unknown as NodeListOf<Element>;
      }
      return origQuerySelectorAll(selector);
    });
    const win = window as unknown as {
      addEventListener: (type: string, cb: () => void) => void;
      removeEventListener: (type: string, cb: () => void) => void;
      dispatchEvent: (event: Event) => boolean;
    };
    const prevAdd = win.addEventListener;
    const prevRemove = win.removeEventListener;
    const prevDispatch = win.dispatchEvent;
    win.addEventListener = (type, cb) => {
      let set = metaListeners.get(type);
      if (!set) {
        set = new Set();
        metaListeners.set(type, set);
      }
      set.add(cb);
    };
    win.removeEventListener = (type, cb) => {
      metaListeners.get(type)?.delete(cb);
    };
    win.dispatchEvent = (event) => {
      for (const cb of metaListeners.get(event.type) ?? []) cb();
      return true;
    };
    try {
      const adapter = createMockPlatformAdapter();
      const wallet = createWalletTestSlices();
      mount(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: wallet },
            React.createElement(SettingsView),
          ),
        ),
      );
      const darkThemeOption = findElement(
        container,
        (el) => el.getAttribute("data-testid") === "theme-option-dark",
      );
      expect(darkThemeOption).not.toBeNull();
      const darkRadio =
        darkThemeOption!.tagName === "INPUT"
          ? darkThemeOption!
          : findElement(darkThemeOption!, (el) => el.tagName === "INPUT");
      expect(darkRadio).not.toBeNull();
      act(() => {
        setCheckboxChecked(darkRadio!, true);
      });
      expect(container.textContent).toContain("Pure black dark");
      expect(container.textContent).not.toContain("Deep slate dark");
    } finally {
      win.addEventListener = prevAdd;
      win.removeEventListener = prevRemove;
      win.dispatchEvent = prevDispatch;
    }
  });

  const blurInput = (input: FakeElement) => {
    const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onBlur = (
      input as unknown as Record<string, { onBlur?: (e: { target: { value: string } }) => void }>
    )[reactPropsKey!]?.onBlur;
    onBlur?.({ target: { value: input.value } });
  };
  const findParentForm = (el: FakeNode | null): FakeElement | null => {
    let cur = el;
    while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
      cur = cur.parentNode;
    }
    return cur instanceof FakeElement ? cur : null;
  };

  it("SettingsView renders a visible label and inline errors with focus routing for recovery-phrase reveal", async () => {
    const exportMnemonic = vi.fn(async () => {
      throw new Error("Incorrect password.");
    });
    const announceNotice = vi.fn();
    const adapter = createMockPlatformAdapter({
      services: { cryptoWorker: { exportMnemonic } },
    });
    const wallet = createWalletTestSlices({ announceNotice });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    const revealLabel = findElement(
      container,
      (el) => el.tagName === "LABEL" && el.getAttribute("for") === "reveal-passphrase",
    );
    const revealForm = findParentForm(revealInput);

    expect(revealInput).not.toBeNull();
    expect(revealLabel).not.toBeNull();
    expect(revealLabel?.className).not.toContain("sr-only");
    expect(revealLabel?.textContent.trim()).toBe("Wallet password");
    expect(revealForm?.hasAttribute("novalidate")).toBe(true);
    expect(revealInput?.getAttribute("aria-invalid")).toBe("false");

    // Empty submit sets inline error, ARIA attributes, and focus
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(exportMnemonic).not.toHaveBeenCalled();
    expect(revealInput?.getAttribute("aria-invalid")).toBe("true");
    expect(revealInput?.getAttribute("aria-describedby")).toBe("reveal-passphrase-error");
    expect(
      findElement(container, (el) => el.id === "reveal-passphrase-error")?.textContent,
    ).toContain("Enter your password");
    expect(revealInput?.focused).toBe(true);

    // Typing clears the inline error
    revealInput!.focused = false;
    act(() => {
      setInputValue(revealInput!, "wrong-password");
    });

    expect(revealInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).toBeNull();

    // Failed decryption shows inline error and routes focus without toast
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(exportMnemonic).toHaveBeenCalledWith("wrong-password");
    expect(revealInput?.getAttribute("aria-invalid")).toBe("true");
    expect(revealInput?.getAttribute("aria-describedby")).toBe("reveal-passphrase-error");
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")?.textContent).toBe(
      "Incorrect password.",
    );
    expect(revealInput?.focused).toBe(true);
    expect(announceNotice).not.toHaveBeenCalled();
  });

  it("SettingsView validates network endpoints inline, clears on preset, routes RPC errors, and isolates sibling form errors", async () => {
    const saveEndpoints = vi.fn(
      async (v: { apiUrl?: string; rpcUrl?: string; webAppUrl?: string }) => ({
        apiUrl: v.apiUrl ?? "https://api.turqwallet.xyz",
        rpcUrl: v.rpcUrl ?? "https://soroban-testnet.stellar.org",
        webAppUrl: v.webAppUrl ?? "https://app.turqwallet.xyz",
      }),
    );
    const refreshHealth = vi.fn(async () => null);
    const adapter = createMockPlatformAdapter({
      extension: {
        endpoints: {
          defaults: {
            prodApiUrl: "https://api.turqwallet.xyz",
            localApiUrl: "http://127.0.0.1:4000",
            testnetRpcUrl: "https://soroban-testnet.stellar.org",
          },
          load: vi.fn(async () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          })),
          getCached: () => ({
            apiUrl: "https://api.turqwallet.xyz",
            rpcUrl: "https://soroban-testnet.stellar.org",
            webAppUrl: "https://app.turqwallet.xyz",
          }),
          save: saveEndpoints,
          subscribeChanged: () => () => {},
        },
      },
    });
    const wallet = createWalletTestSlices({ refreshHealth });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const apiInput = findElement(container, (el) => el.id === "settings-api-url");
    const rpcInput = findElement(container, (el) => el.id === "settings-rpc-url");
    const endpointsForm = findParentForm(apiInput);
    const revealForm = findParentForm(
      findElement(container, (el) => el.id === "reveal-passphrase"),
    );

    expect(endpointsForm?.hasAttribute("novalidate")).toBe(true);

    // Invalid protocol + empty RPC URL fail client-side validation with focus on first invalid input
    act(() => {
      setInputValue(apiInput!, "ftp://invalid.example");
      setInputValue(rpcInput!, "");
    });
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(saveEndpoints).not.toHaveBeenCalled();
    expect(apiInput?.getAttribute("aria-invalid")).toBe("true");
    expect(apiInput?.getAttribute("aria-describedby")).toBe("settings-api-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-api-url-error")?.textContent,
    ).toContain("http:// or https://");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("true");
    expect(rpcInput?.getAttribute("aria-describedby")).toBe("settings-rpc-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-rpc-url-error")?.textContent,
    ).toContain("Stellar network URL");
    expect(apiInput?.focused).toBe(true);
    expect(rpcInput?.focused).toBe(false);

    // Sibling form validation does not clear endpoint errors
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).not.toBeNull();
    expect(findElement(container, (el) => el.id === "settings-api-url-error")).not.toBeNull();
    expect(findElement(container, (el) => el.id === "settings-rpc-url-error")).not.toBeNull();

    // Clicking a preset button clears endpoint errors without clearing reveal-passphrase error
    const testnetPresetBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("api.turqwallet.xyz"),
    );
    act(() => {
      testnetPresetBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(apiInput?.getAttribute("aria-invalid")).toBe("false");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findElement(container, (el) => el.id === "settings-api-url-error")).toBeNull();
    expect(findElement(container, (el) => el.id === "settings-rpc-url-error")).toBeNull();
    expect(findElement(container, (el) => el.id === "reveal-passphrase-error")).not.toBeNull();

    // RPC-specific save error attaches to rpcUrl and focuses #settings-rpc-url
    apiInput!.focused = false;
    rpcInput!.focused = false;
    saveEndpoints.mockRejectedValueOnce(new Error("Soroban RPC URL is unreachable"));
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(apiInput?.getAttribute("aria-invalid")).toBe("false");
    expect(rpcInput?.getAttribute("aria-invalid")).toBe("true");
    expect(rpcInput?.getAttribute("aria-describedby")).toBe("settings-rpc-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-rpc-url-error")?.textContent,
    ).toContain("Soroban RPC URL is unreachable");
    expect(rpcInput?.focused).toBe(true);

    // General health-check error falls back to apiUrl and focuses #settings-api-url
    apiInput!.focused = false;
    rpcInput!.focused = false;
    refreshHealth.mockRejectedValueOnce(new Error("Connection refused"));
    await act(async () => {
      endpointsForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(rpcInput?.getAttribute("aria-invalid")).toBe("false");
    expect(apiInput?.getAttribute("aria-invalid")).toBe("true");
    expect(apiInput?.getAttribute("aria-describedby")).toBe("settings-api-url-error");
    expect(
      findElement(container, (el) => el.id === "settings-api-url-error")?.textContent,
    ).toContain("Connection refused");
    expect(apiInput?.focused).toBe(true);
  });

  it("AgentPairView wraps pending controls in form#agent-pair-form and connects footer confirmForm", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_123",
      user_code: "ABCD-1234",
      client_name: "Claude Desktop",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };
    const approvePairing = vi.fn(async () => ({
      pairing: { ...pairingSession, status: "APPROVED" as const },
      token: {
        token_id: "tok_1",
        label: "Claude Desktop",
        c_address: WALLET_C,
        scopes: pairingSession.requested_scopes,
        per_tx_limit_stroops: "250000000",
        daily_limit_stroops: "1000000000",
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: [],
        allowed_contracts: [],
        expires_at: "2027-01-01T00:00:00Z",
        created_at: "2026-12-30T00:00:00Z",
        revoked_at: null,
      },
    }));

    const adapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_123" } },
      services: {
        api: {
          getPairingSession: vi.fn(async () => pairingSession),
          approvePairing,
        },
      },
    });
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = findElement(
      container,
      (el) => el.tagName === "FORM" && el.id === "agent-pair-form",
    );
    const approveBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "pair-approve-btn",
    );
    const labelInput = findElement(container, (el) => el.id === "pair-label-input");
    const perTxInput = findElement(container, (el) => el.id === "pair-pertx-input");
    const dailyInput = findElement(container, (el) => el.id === "pair-daily-input");

    expect(form).not.toBeNull();
    expect(approveBtn?.getAttribute("type")).toBe("submit");
    expect(approveBtn?.getAttribute("form")).toBe("agent-pair-form");

    expect(labelInput?.getAttribute("name")).toBe("label");
    expect(labelInput?.getAttribute("autocapitalize")).toBe("none");
    expect(labelInput?.getAttribute("spellcheck")).toBe("false");
    expect(labelInput?.getAttribute("autocorrect")).toBe("off");
    expect(labelInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(perTxInput?.getAttribute("name")).toBe("perTxXlm");
    expect(perTxInput?.getAttribute("autocapitalize")).toBe("none");
    expect(perTxInput?.getAttribute("spellcheck")).toBe("false");
    expect(perTxInput?.getAttribute("autocorrect")).toBe("off");
    expect(perTxInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(dailyInput?.getAttribute("name")).toBe("dailyXlm");
    expect(dailyInput?.getAttribute("autocapitalize")).toBe("none");
    expect(dailyInput?.getAttribute("spellcheck")).toBe("false");
    expect(dailyInput?.getAttribute("autocorrect")).toBe("off");
    expect(dailyInput?.getAttribute("enterkeyhint")).toBe("done");

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(approvePairing).toHaveBeenCalledTimes(1);
  });

  it("ExploreView separates pure directory search from custom URL disclosure validation and includes TurqPulse in search", async () => {
    const openSpy = vi.fn();
    const originalWindowOpen = window.open;
    (window as unknown as { open: typeof openSpy }).open = openSpy;

    try {
      const adapter = createMockPlatformAdapter({
        services: {
          api: {
            listDapps: vi.fn(async () => [
              {
                id: "turq-pulse",
                name: "TurqPulse",
                category: "defi" as const,
                tagline: "Save XLM and USDC in a quantum-resistant savings vault.",
                technical_details:
                  "SEP-41 savings vault smart contract on Stellar Protocol 30 (CAP-0087).",
                network: "stellar:testnet",
                contract_id: "CPULSE",
                live_on_testnet: true,
                verified: true,
                explorer_url: "https://stellar.expert/explorer/testnet/contract/CPULSE",
                app_url: "https://pulse.turqwallet.xyz",
                methods: [],
              },
              {
                id: "soroswap",
                name: "Soroswap",
                category: "defi" as const,
                tagline: "Swap tokens and provide liquidity on Stellar.",
                technical_details: "Automated market maker (AMM) on Soroban.",
                network: "stellar:testnet",
                contract_id: null,
                live_on_testnet: false,
                verified: true,
                explorer_url: "https://soroswap.finance",
                app_url: "https://soroswap.finance",
                methods: [],
              },
            ]),
          },
        },
      });
      const wallet = createWalletTestSlices();

      mount(
        React.createElement(
          PlatformAdapterProvider,
          { adapter },
          React.createElement(
            WalletTestProvider,
            { value: wallet },
            React.createElement(ExploreView),
          ),
        ),
      );

      await act(async () => {
        await Promise.resolve();
      });

      const searchLandmark = findElement(container, (el) => el.tagName === "SEARCH");
      const searchForm = searchLandmark
        ? findElement(searchLandmark, (el) => el.tagName === "FORM")
        : null;
      const searchInput = findElement(container, (el) => el.id === "dapp-search-input");
      const searchSubmitBtn = searchLandmark
        ? findElement(
            searchLandmark,
            (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
          )
        : null;

      expect(searchInput?.getAttribute("name")).toBe("query");
      expect(searchInput?.getAttribute("type")).toBe("search");
      expect(searchInput?.getAttribute("autocapitalize")).toBe("none");
      expect(searchInput?.getAttribute("spellcheck")).toBe("false");
      expect(searchInput?.getAttribute("autocorrect")).toBe("off");
      expect(searchInput?.getAttribute("enterkeyhint")).toBe("search");
      expect(searchSubmitBtn).toBeNull();

      // Typing a plain word and pressing Enter (submitting search form) never calls window.open()
      act(() => {
        setInputValue(searchInput, "TurqPulse");
      });
      act(() => {
        searchForm?.dispatchEvent(new FakeEvent("submit"));
      });
      expect(openSpy).not.toHaveBeenCalled();
      expect(findElement(container, (el) => el.getAttribute("role") === "alert")).toBeNull();

      // Searching "TurqPulse" keeps featured card visible and does not show empty-state message
      const featuredCard = findElement(
        container,
        (el) => el.getAttribute("data-testid") === "turq-pulse-featured-card",
      );
      expect(featuredCard).not.toBeNull();
      expect(featuredCard?.textContent).toContain(
        "Save XLM and USDC in a quantum-resistant savings vault.",
      );
      const pulseTechDetails = findElement(
        featuredCard!,
        (el) => el.getAttribute("data-testid") === "turq-pulse-tech-details",
      );
      expect(pulseTechDetails?.tagName).toBe("DETAILS");
      expect(pulseTechDetails?.getAttribute("open")).toBeNull();
      expect(pulseTechDetails?.textContent).toContain("Stellar Protocol 30");

      const statusLive = findElement(container, (el) => el.getAttribute("role") === "status");
      expect(statusLive?.textContent ?? "").not.toContain("No apps matched your search.");

      // Custom URL disclosure is collapsed by default and validates strictly on submit
      const disclosure = findElement(
        container,
        (el) => el.getAttribute("data-testid") === "custom-app-url-disclosure",
      );
      expect(disclosure?.tagName).toBe("DETAILS");
      expect(disclosure?.getAttribute("open")).toBeNull();
      expect(disclosure?.textContent).toContain("Open a custom app URL");

      const customUrlForm = findElement(disclosure!, (el) => el.tagName === "FORM");
      const customUrlInput = findElement(disclosure!, (el) => el.id === "custom-app-url-input");
      const customUrlSubmitBtn = findElement(
        disclosure!,
        (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
      );

      expect(customUrlInput?.getAttribute("type")).toBe("url");
      expect(customUrlInput?.getAttribute("autocapitalize")).toBe("none");
      expect(customUrlInput?.getAttribute("spellcheck")).toBe("false");
      expect(customUrlInput?.getAttribute("autocorrect")).toBe("off");
      expect(customUrlSubmitBtn?.disabled).toBe(false);
      expect(customUrlSubmitBtn?.textContent).toContain("Open site");

      const getCustomUrlInlineError = () => {
        const describedBy = (customUrlInput?.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .filter(Boolean);
        const errorId = describedBy[1];
        return errorId ? findElement(disclosure!, (el) => el.id === errorId) : null;
      };

      // Empty submit shows inline error via aria-describedby (no conditional role="alert"), aria-invalid="true", and focuses input
      act(() => {
        customUrlForm?.dispatchEvent(new FakeEvent("submit"));
      });
      let inlineError = getCustomUrlInlineError();
      expect(inlineError).not.toBeNull();
      expect(inlineError?.getAttribute("role")).toBeNull();
      expect(customUrlInput?.focused).toBe(true);
      expect(customUrlInput?.getAttribute("aria-invalid")).toBe("true");
      expect(openSpy).not.toHaveBeenCalled();

      // Typing clears the error
      act(() => {
        setInputValue(customUrlInput, "https://savings");
      });
      expect(getCustomUrlInlineError()).toBeNull();
      expect(customUrlInput?.getAttribute("aria-invalid")).toBe("false");

      // Single-label non-localhost host is rejected
      act(() => {
        customUrlForm?.dispatchEvent(new FakeEvent("submit"));
      });
      inlineError = getCustomUrlInlineError();
      expect(inlineError).not.toBeNull();
      expect(inlineError?.getAttribute("role")).toBeNull();
      expect(customUrlInput?.getAttribute("aria-invalid")).toBe("true");
      expect(openSpy).not.toHaveBeenCalled();

      // Non-HTTP(S) protocol is rejected
      act(() => {
        setInputValue(customUrlInput, "javascript:alert(1)");
      });
      act(() => {
        customUrlForm?.dispatchEvent(new FakeEvent("submit"));
      });
      inlineError = getCustomUrlInlineError();
      expect(inlineError?.textContent).toContain("Only http:// or https://");
      expect(inlineError?.getAttribute("role")).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      // Valid HTTPS URL opens in a new tab with noopener,noreferrer
      act(() => {
        setInputValue(customUrlInput, "https://pulse.turqwallet.xyz");
      });
      act(() => {
        customUrlForm?.dispatchEvent(new FakeEvent("submit"));
      });
      expect(getCustomUrlInlineError()).toBeNull();
      expect(openSpy).toHaveBeenCalledWith(
        "https://pulse.turqwallet.xyz/",
        "_blank",
        "noopener,noreferrer",
      );

      // Valid localhost URL is also accepted
      act(() => {
        setInputValue(customUrlInput, "http://localhost:3000");
      });
      act(() => {
        customUrlForm?.dispatchEvent(new FakeEvent("submit"));
      });
      expect(openSpy).toHaveBeenCalledWith(
        "http://localhost:3000/",
        "_blank",
        "noopener,noreferrer",
      );
    } finally {
      (window as unknown as { open: typeof originalWindowOpen }).open = originalWindowOpen;
    }
  });

  it("SendSignView sets name, autoCapitalize, spellCheck, and enterKeyHint on search and address inputs", () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices();

    const selectHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    expect(selectHtml).toContain('id="send-token-search"');
    expect(selectHtml).toContain('name="tokenSearch"');
    expect(selectHtml).toContain('autoCapitalize="none"');
    expect(selectHtml).toContain('autoCorrect="off"');
    expect(selectHtml).toContain('enterKeyHint="search"');

    const adapterWithAsset = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`asset=${WALLET_C}`) },
    });
    const formHtml = renderToStaticMarkup(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: adapterWithAsset },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    expect(formHtml).toContain('id="custom-sac-input"');
    expect(formHtml).toContain('name="customAssetSac"');
    expect(formHtml).toContain('id="transfer-recipient"');
    expect(formHtml).toContain('name="recipient"');
    expect(formHtml).toContain('autoCapitalize="none"');
    expect(formHtml).toContain('autoCorrect="off"');
    expect(formHtml).toContain('enterKeyHint="next"');
    expect(formHtml).toContain('id="transfer-memo"');
    expect(formHtml).toContain('enterKeyHint="done"');
  });

  it("exports NON_PROSE_INPUT_PROPS from index and primitives with non-prose defaults", () => {
    expect(NON_PROSE_INPUT_PROPS).toEqual({
      spellCheck: false,
      autoCapitalize: "none",
      autoCorrect: "off",
    });
    expect(PRIMITIVES_NON_PROSE_INPUT_PROPS).toBe(NON_PROSE_INPUT_PROPS);
  });

  it("OnboardingStudio restore textarea applies non-prose defaults, autoComplete=off, and name", async () => {
    const adapter = createMockPlatformAdapter({
      extension: {
        onboardingDraft: {
          read: vi.fn(async () => ({
            step: 2 as const,
            flow: "import" as const,
            generatedMnemonic:
              "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
            restorePhrase: "",
            backedUp: false,
          })),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
      },
    });
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = findElement(container, (el) => el.id === "restore-mnemonic-input");
    expect(textarea).not.toBeNull();
    expect(textarea?.getAttribute("name")).toBe("recoveryPhrase");
    expect(textarea?.getAttribute("autocomplete")).toBe("off");
    expect(textarea?.getAttribute("spellcheck")).toBe("false");
    expect(textarea?.getAttribute("autocapitalize")).toBe("none");
    expect(textarea?.getAttribute("autocorrect")).toBe("off");
  });

  it("AuditView applies non-prose defaults, name, enterKeyHint=search, and required while preserving FormField errors", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AuditView)),
      ),
    );

    const input = findElement(container, (el) => el.id === "audit-g-input");
    const form = findParentForm(input);

    expect(input).not.toBeNull();
    expect(form?.hasAttribute("novalidate")).toBe(true);
    expect(input?.getAttribute("name")).toBe("gAddress");
    expect(input?.getAttribute("enterkeyhint")).toBe("search");
    expect(input?.hasAttribute("required")).toBe(true);
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("autocorrect")).toBe("off");

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.getAttribute("aria-describedby")).toBe("audit-g-input-error");
    expect(findElement(container, (el) => el.id === "audit-g-input-error")?.textContent).toContain(
      "Enter a classic Stellar address starting with G.",
    );
    expect(input?.focused).toBe(true);
  });

  it("AgentsView applies non-prose defaults, name, and enterKeyHint to pairing, budget, and restriction inputs while keeping assistant name prose", async () => {
    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=new") },
      extension: {},
    });
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AgentsView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
    });

    const pairingInput = findElement(container, (el) => el.id === "pairing-link-input");
    const labelInput = findElement(container, (el) => el.id === "agent-label");
    const perTxInput = findElement(container, (el) => el.id === "agent-pertx");
    const dailyInput = findElement(container, (el) => el.id === "agent-daily");
    const recipientsInput = findElement(container, (el) => el.id === "agent-recipients");
    const contractsInput = findElement(container, (el) => el.id === "agent-contracts");

    expect(pairingInput?.getAttribute("name")).toBe("pairingInput");
    expect(pairingInput?.getAttribute("enterkeyhint")).toBe("go");
    expect(pairingInput?.getAttribute("spellcheck")).toBe("false");
    expect(pairingInput?.getAttribute("autocapitalize")).toBe("none");
    expect(pairingInput?.getAttribute("autocorrect")).toBe("off");

    expect(perTxInput?.getAttribute("name")).toBe("perTxXlm");
    expect(perTxInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(perTxInput?.getAttribute("spellcheck")).toBe("false");
    expect(perTxInput?.getAttribute("autocapitalize")).toBe("none");
    expect(perTxInput?.getAttribute("autocorrect")).toBe("off");

    expect(dailyInput?.getAttribute("name")).toBe("dailyXlm");
    expect(dailyInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(dailyInput?.getAttribute("spellcheck")).toBe("false");
    expect(dailyInput?.getAttribute("autocapitalize")).toBe("none");
    expect(dailyInput?.getAttribute("autocorrect")).toBe("off");

    expect(recipientsInput?.getAttribute("name")).toBe("allowedRecipients");
    expect(recipientsInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(recipientsInput?.getAttribute("spellcheck")).toBe("false");
    expect(recipientsInput?.getAttribute("autocapitalize")).toBe("none");
    expect(recipientsInput?.getAttribute("autocorrect")).toBe("off");

    expect(contractsInput?.getAttribute("name")).toBe("allowedContracts");
    expect(contractsInput?.getAttribute("enterkeyhint")).toBe("done");
    expect(contractsInput?.getAttribute("spellcheck")).toBe("false");
    expect(contractsInput?.getAttribute("autocapitalize")).toBe("none");
    expect(contractsInput?.getAttribute("autocorrect")).toBe("off");

    // Assistant display name remains a prose field wrapped in FormField
    expect(labelInput).not.toBeNull();
    expect(labelInput?.getAttribute("name")).toBe("label");
    expect(labelInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(labelInput?.hasAttribute("required")).toBe(true);
    expect(labelInput?.getAttribute("aria-invalid")).toBe("false");
    expect(labelInput?.getAttribute("spellcheck")).toBeNull();
    expect(labelInput?.getAttribute("autocorrect")).toBeNull();

    // Both forms have aria-labelledby pointing to visible headings
    const forms = findElements(container, (el) => el.tagName === "FORM");
    expect(forms.length).toBe(2);
    for (const formEl of forms) {
      const labelledBy = formEl.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const heading = findElement(container, (el) => el.id === labelledBy);
      expect(heading?.textContent.trim().length).toBeGreaterThan(0);
    }

    // Empty assistant name fails submit validation with inline error and focus routing
    const manualForm = findParentForm(labelInput);
    act(() => {
      setInputValue(labelInput!, "   ");
    });
    await act(async () => {
      manualForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(labelInput?.getAttribute("aria-invalid")).toBe("true");
    expect(labelInput?.getAttribute("aria-describedby")).toBe("agent-label-error");
    expect(findElement(container, (el) => el.id === "agent-label-error")?.textContent).toContain(
      "Enter a name for this assistant.",
    );
    expect(labelInput?.focused).toBe(true);
  });

  it("AuditView validates #migrate-amount-units inline for empty, unparseable, zero, and over-balance amounts", async () => {
    const testG = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const adapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`g=${testG}`) },
      services: {
        api: {
          auditClassicAccount: vi.fn(async () => ({
            g_address: testG,
            network: "testnet",
            exposure_tier: "EXPOSED_ACTIVE_ED25519" as const,
            quantum_vulnerable: true,
            master_key_weight: 1,
            thresholds: { low: 0, med: 0, high: 0 },
            ed25519_signers_count: 1,
            outbound_tx_count_sampled: 3,
            xlm_balance_stroops: "600000000",
            xlm_reserve_stroops: "100000000",
            xlm_migratable_stroops: "500000000",
            assets: [],
            recommended_action: "Migrate to Turq.",
          })),
        },
      },
    });
    adapter.services.loadStellarXdr = vi.fn(async () => ({
      buildClassicMigrationXdrAndCli: () => ({
        unsignedXdrB64: "AAAA",
        cliCommand: "stellar tx ...",
        amountStroops: "500000000",
      }),
      decodeAuthEntrySummary: () => ({
        contractId: WALLET_C,
        functionName: "transfer",
        args: [],
        subInvocationCount: 0,
      }),
    })) as unknown as PlatformAdapter["services"]["loadStellarXdr"];

    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AuditView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const migrateInput = findElement(container, (el) => el.id === "migrate-amount-units");
    expect(migrateInput).not.toBeNull();
    expect(migrateInput?.getAttribute("name")).toBe("migrationAmount");
    expect(migrateInput?.getAttribute("enterkeyhint")).toBe("done");
    expect(migrateInput?.getAttribute("spellcheck")).toBe("false");
    expect(migrateInput?.getAttribute("autocapitalize")).toBe("none");
    expect(migrateInput?.getAttribute("autocorrect")).toBe("off");
    expect(migrateInput?.hasAttribute("required")).toBe(true);
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("false");
    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "migration-cli-command"),
    ).not.toBeNull();

    // Empty amount hides migration plan and shows inline error after blur (not prematurely while typing)
    act(() => {
      setInputValue(migrateInput!, "");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("false");
    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "migration-cli-command"),
    ).toBeNull();
    act(() => {
      blurInput(migrateInput!);
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(migrateInput?.getAttribute("aria-describedby")).toBe("migrate-amount-units-error");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter an amount to move.");

    // Unparseable non-empty amount shows inline error immediately while typing and stays invalid on blur
    act(() => {
      setInputValue(migrateInput!, "abc");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter a valid number");
    act(() => {
      blurInput(migrateInput!);
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter a valid number");

    // Zero amount shows inline error on blur
    act(() => {
      setInputValue(migrateInput!, "0");
    });
    act(() => {
      blurInput(migrateInput!);
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter an amount greater than 0.");

    // Over-balance amount shows inline error on blur
    act(() => {
      setInputValue(migrateInput!, "51");
    });
    act(() => {
      blurInput(migrateInput!);
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("exceeds the migratable balance");

    // Valid amount clears inline error and restores migration plan
    act(() => {
      setInputValue(migrateInput!, "25");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findElement(container, (el) => el.id === "migrate-amount-units-error")).toBeNull();
    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "migration-cli-command"),
    ).not.toBeNull();
  });

  it("SendSignView mounts non-prose attributes on token search, custom contract, and recipient while keeping memo prose", () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    const searchInput = findElement(container, (el) => el.id === "send-token-search");
    expect(searchInput?.getAttribute("name")).toBe("tokenSearch");
    expect(searchInput?.getAttribute("enterkeyhint")).toBe("search");
    expect(searchInput?.getAttribute("spellcheck")).toBe("false");
    expect(searchInput?.getAttribute("autocapitalize")).toBe("none");
    expect(searchInput?.getAttribute("autocorrect")).toBe("off");

    act(() => {
      dom.root.render(null);
    });

    const adapterWithAsset = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`asset=${WALLET_C}`) },
    });
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: adapterWithAsset },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );

    const customSacInput = findElement(container, (el) => el.id === "custom-sac-input");
    const recipientInput = findElement(container, (el) => el.id === "transfer-recipient");
    const memoInput = findElement(container, (el) => el.id === "transfer-memo");

    expect(customSacInput?.getAttribute("name")).toBe("customAssetSac");
    expect(customSacInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(customSacInput?.getAttribute("spellcheck")).toBe("false");
    expect(customSacInput?.getAttribute("autocapitalize")).toBe("none");
    expect(customSacInput?.getAttribute("autocorrect")).toBe("off");
    expect(customSacInput?.hasAttribute("required")).toBe(true);
    expect(customSacInput?.getAttribute("aria-invalid")).toBe("false");

    expect(recipientInput?.getAttribute("name")).toBe("recipient");
    expect(recipientInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(recipientInput?.getAttribute("spellcheck")).toBe("false");
    expect(recipientInput?.getAttribute("autocapitalize")).toBe("none");
    expect(recipientInput?.getAttribute("autocorrect")).toBe("off");

    // Transfer memo note remains a prose, optional field
    expect(memoInput).not.toBeNull();
    expect(memoInput?.getAttribute("spellcheck")).toBeNull();
    expect(memoInput?.getAttribute("autocorrect")).toBeNull();
    expect(memoInput?.hasAttribute("required")).toBe(false);
  });

  it('base.css defines [aria-invalid="true"] danger borders, theme-matched :autofill rules, and coarse-pointer 1rem input font floor', () => {
    const css = readFileSync(new URL("../../styles/base.css", import.meta.url), "utf8");

    expect(css).toContain('input[aria-invalid="true"]');
    expect(css).toContain('textarea[aria-invalid="true"]');
    expect(css).toContain('select[aria-invalid="true"]');
    expect(css).toContain("border-color: var(--error)");
    expect(css).not.toContain(":user-invalid");
    expect(css).not.toMatch(/:invalid\b/);
    expect(css).toContain("input:is(:autofill, :-webkit-autofill)");
    expect(css).toContain("var(--surface-well)");
    expect(css).toContain("-webkit-text-fill-color: var(--on-surface)");
    expect(css).toContain("-webkit-text-fill-color: FieldText");
    expect(css).toContain("@media (pointer: coarse)");
    expect(css).toContain("font-size: max(1rem, 1em)");
  });

  it("AgentPairView applies NON_PROSE_INPUT_PROPS to XLM inputs and matches AgentsView scope labels and checkbox id/htmlFor pairs", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_456",
      user_code: "WXYZ-5678",
      client_name: "Cursor",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "250000000",
      requested_daily_limit_stroops: "1000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };

    const pairAdapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_456" } },
      services: {
        api: {
          getPairingSession: vi.fn(async () => pairingSession),
        },
      },
    });
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: pairAdapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const pairPerTx = findElement(container, (el) => el.id === "pair-pertx-input");
    const pairDaily = findElement(container, (el) => el.id === "pair-daily-input");

    for (const input of [pairPerTx, pairDaily]) {
      expect(input?.getAttribute("spellcheck")).toBe("false");
      expect(input?.getAttribute("autocapitalize")).toBe("none");
      expect(input?.getAttribute("autocorrect")).toBe("off");
      expect(input?.hasAttribute("required")).toBe(true);
      expect(input?.getAttribute("aria-invalid")).toBe("false");
    }

    const pairCheckboxes = findElements(
      container,
      (el) => el.tagName === "INPUT" && el.getAttribute("type") === "checkbox",
    );
    expect(pairCheckboxes.length).toBe(ALL_SCOPES.length);

    const pairScopeIds = new Set<string>();
    const pairScopeLabels = pairCheckboxes.map((checkbox) => {
      const id = checkbox.id;
      expect(id).toMatch(/^pair-scope-/);
      pairScopeIds.add(id);
      const labelEl = findElement(
        container,
        (el) => el.tagName === "LABEL" && el.getAttribute("for") === id,
      );
      expect(labelEl).not.toBeNull();
      return labelEl?.textContent?.trim() ?? "";
    });
    expect(pairScopeIds.size).toBe(ALL_SCOPES.length);

    act(() => {
      dom.root.render(null);
    });

    const agentsAdapter = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams("tab=new") },
      extension: {},
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: agentsAdapter },
        React.createElement(WalletTestProvider, { value: wallet }, React.createElement(AgentsView)),
      ),
    );

    await act(async () => {
      await Promise.resolve();
    });

    const agentCheckboxes = findElements(
      container,
      (el) => el.tagName === "INPUT" && el.getAttribute("type") === "checkbox",
    );
    expect(agentCheckboxes.length).toBe(ALL_SCOPES.length);

    const agentScopeIds = new Set<string>();
    const agentScopeLabels = agentCheckboxes.map((checkbox) => {
      const id = checkbox.id;
      expect(id).toMatch(/^scope-/);
      agentScopeIds.add(id);
      const labelEl = findElement(
        container,
        (el) => el.tagName === "LABEL" && el.getAttribute("for") === id,
      );
      expect(labelEl).not.toBeNull();
      return labelEl?.textContent?.trim() ?? "";
    });
    expect(agentScopeIds.size).toBe(ALL_SCOPES.length);

    const expectedLabels = ALL_SCOPES.map((item) => item.label);
    expect(pairScopeLabels).toEqual(expectedLabels);
    expect(agentScopeLabels).toEqual(expectedLabels);
    expect(expectedLabels).toContain("Propose transfers");
    expect(expectedLabels).toContain("Propose app actions");
    expect(EXPIRATION_OPTIONS.map((opt) => opt.seconds)).toEqual([
      3600, 86_400, 604_800, 2_592_000,
    ]);
  });

  it("toggleAgentScope and validateAgentPolicy handle budget and scope edge cases consistently", () => {
    const adapter = createMockPlatformAdapter();
    const { parseUnits7ToStroops } = adapter.services.stroops;
    const formatError = adapter.services.formatActionableError;

    const initial: Array<(typeof ALL_SCOPES)[number]["scope"]> = ["read:balances"];
    const added = toggleAgentScope(initial, "propose:transfer");
    expect(added).toEqual(["read:balances", "propose:transfer"]);
    expect(initial).toEqual(["read:balances"]);
    expect(toggleAgentScope(added, "read:balances")).toEqual(["propose:transfer"]);

    // Valid equal per-tx and daily limits
    const equalResult = validateAgentPolicy({
      perTxXlm: "25",
      dailyXlm: "25",
      scopes: ["read:balances"],
      parseUnits7ToStroops,
      formatError,
    });
    expect(equalResult.ok).toBe(true);
    if (equalResult.ok) {
      expect(equalResult.perTxStroops).toBe(250_000_000n);
      expect(equalResult.dailyStroops).toBe(250_000_000n);
      expect(equalResult.errors).toEqual({});
    }

    // perTx > daily returns exact error message
    const exceedsResult = validateAgentPolicy({
      perTxXlm: "50",
      dailyXlm: "25",
      scopes: ["read:balances"],
      parseUnits7ToStroops,
      formatError,
    });
    expect(exceedsResult.ok).toBe(false);
    expect(exceedsResult.errors).toEqual({
      perTx: PER_TX_EXCEEDS_DAILY_ERROR,
    });

    // Invalid parse errors + empty scopes with custom message
    const invalidResult = validateAgentPolicy({
      perTxXlm: "abc",
      dailyXlm: "-5",
      scopes: [],
      parseUnits7ToStroops,
      formatError,
      emptyScopesError: "Select at least one permission before connecting.",
    });
    expect(invalidResult.ok).toBe(false);
    expect(invalidResult.perTxStroops).toBeNull();
    expect(invalidResult.dailyStroops).toBeNull();
    expect(invalidResult.errors.perTx).toBeTruthy();
    expect(invalidResult.errors.daily).toBeTruthy();
    expect(invalidResult.errors.scopes).toBe("Select at least one permission before connecting.");
  });

  it("AgentPairView opens details and focuses #pair-pertx-input when per-request limit exceeds daily limit", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_789",
      user_code: "TEST-9999",
      client_name: "Claude Desktop",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances"],
      requested_per_tx_limit_stroops: "500000000",
      requested_daily_limit_stroops: "100000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };
    const approvePairing = vi.fn();

    const adapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_789" } },
      services: {
        api: {
          getPairingSession: vi.fn(async () => pairingSession),
          approvePairing,
        },
      },
    });
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = findElement(
      container,
      (el) => el.tagName === "FORM" && el.id === "agent-pair-form",
    );
    const perTxInput = findElement(container, (el) => el.id === "pair-pertx-input");

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    expect(approvePairing).not.toHaveBeenCalled();
    expect(perTxInput?.getAttribute("aria-invalid")).toBe("true");
    expect(perTxInput?.focused).toBe(true);
    expect(
      findElement(container, (el) => el.id === "pair-pertx-input-error")?.textContent,
    ).toContain(PER_TX_EXCEEDS_DAILY_ERROR);
  });

  it("OnboardingStudio renders semantic progress bar, skips mount focus, and moves focus across create flow steps", async () => {
    const adapter = createMockPlatformAdapter();
    let setReadyState: (() => void) | null = null;

    function StatefulOnboarding() {
      const [ready, setReady] = React.useState(false);
      setReadyState = () => setReady(true);
      const wallet = createWalletTestSlices({
        status: ready ? "unlocked" : "no_vault",
        identity: ready
          ? {
              c_address: WALLET_C,
              public_key_hex: "aa".repeat(32),
              public_key_sha256_hex: "bb".repeat(32),
              deploy_salt_hex: "cc".repeat(32),
            }
          : null,
        onboardingCompletePending: ready,
        createOrRestoreAndDeploy: vi.fn(async () => {
          setReadyState?.();
          return {
            c_address: WALLET_C,
            factory_contract_id: "CFACTORY",
            deployed: true,
            tx_hash: null,
            already_deployed: false,
          };
        }),
      });
      return React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      );
    }

    mount(React.createElement(StatefulOnboarding));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial mount must not steal focus
    expect(dom.doc.activeElement).toBeNull();

    const getProgressAndLabel = () => {
      const progress = findElement(container, (el) => el.tagName === "PROGRESS");
      const labelledBy = progress?.getAttribute("aria-labelledby") ?? "";
      const labelEl = labelledBy ? findElement(container, (el) => el.id === labelledBy) : null;
      return { progress, labelEl };
    };

    const step1 = getProgressAndLabel();
    expect(step1.progress).not.toBeNull();
    expect(step1.progress?.getAttribute("value")).toBe("1");
    expect(step1.progress?.getAttribute("max")).toBe("4");
    expect(step1.progress?.className).toContain("turq-progress");
    expect(step1.labelEl?.textContent.trim()).toBe("Step 1 of 4");

    // Step 1 -> Step 2 (Create password)
    const createBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const step2Heading = findElement(container, (el) => el.tagName === "H1");
    expect(step2Heading?.textContent.trim()).toBe("Create a password");
    expect(step2Heading?.getAttribute("tabindex")).toBe("-1");
    expect(dom.doc.activeElement).toBe(step2Heading);
    const step2 = getProgressAndLabel();
    expect(step2.progress?.getAttribute("value")).toBe("2");
    expect(step2.labelEl?.textContent.trim()).toBe("Step 2 of 4");

    // Validation error focus still routes to invalid field
    const pwForm = findElement(container, (el) => el.tagName === "FORM");
    act(() => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(dom.doc.activeElement?.id).toBe("onboard-password");

    // Step 2 -> Step 3 (Save recovery phrase)
    const pwInput = findElement(container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(container, (el) => el.id === "onboard-password-confirm");
    act(() => {
      setInputValue(pwInput!, "strongpass123");
      setInputValue(confirmInput!, "strongpass123");
    });
    await act(async () => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    const step3Heading = findElement(container, (el) => el.tagName === "H1");
    expect(step3Heading?.textContent.trim()).toBe("Save your recovery phrase");
    expect(step3Heading?.getAttribute("tabindex")).toBe("-1");
    expect(dom.doc.activeElement).toBe(step3Heading);
    const step3 = getProgressAndLabel();
    expect(step3.progress?.getAttribute("value")).toBe("3");
    expect(step3.labelEl?.textContent.trim()).toBe("Step 3 of 4");

    // Step 3 -> Back -> Step 2
    const backBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Back",
    );
    await act(async () => {
      backBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const backStep2Heading = findElement(container, (el) => el.tagName === "H1");
    expect(backStep2Heading?.textContent.trim()).toBe("Create a password");
    expect(dom.doc.activeElement).toBe(backStep2Heading);

    // Step 2 -> Step 3 -> Step 4 (Final deploy)
    const pwFormAgain = findElement(container, (el) => el.tagName === "FORM");
    await act(async () => {
      pwFormAgain?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    const checkbox = findElement(container, (el) => el.id === "confirm-mnemonic-backup");
    expect(checkbox).not.toBeNull();
    act(() => {
      setCheckboxChecked(checkbox, true);
    });

    const step3Form = findElement(container, (el) => el.tagName === "FORM");
    await act(async () => {
      step3Form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const step4Heading = findElement(container, (el) => el.tagName === "H1");
    expect(step4Heading?.textContent.trim()).toBe("Your wallet is ready");
    expect(step4Heading?.getAttribute("tabindex")).toBe("-1");
    expect(dom.doc.activeElement).toBe(step4Heading);
    const step4 = getProgressAndLabel();
    expect(step4.progress?.getAttribute("value")).toBe("4");
    expect(step4.labelEl?.textContent.trim()).toBe("Step 4 of 4");
  });

  it("OnboardingStudio moves focus across import flow steps and skips focus during initial draft hydration", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    // Step 1 -> Import Step 2
    const importBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-import-btn",
    );
    await act(async () => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const importStep2Heading = findElement(container, (el) => el.tagName === "H1");
    expect(importStep2Heading?.textContent.trim()).toBe("Import your wallet");
    expect(dom.doc.activeElement).toBe(importStep2Heading);

    // Fill 24 words and continue to Step 3
    const textarea = findElement(container, (el) => el.id === "restore-mnemonic-input");
    const phrase24 =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
    act(() => {
      setInputValue(textarea!, phrase24);
    });
    const importForm = findElement(container, (el) => el.tagName === "FORM");
    await act(async () => {
      importForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    const importStep3Heading = findElement(container, (el) => el.tagName === "H1");
    expect(importStep3Heading?.textContent.trim()).toBe("Create a password for this device");
    expect(dom.doc.activeElement).toBe(importStep3Heading);

    // Back -> Step 2 -> Back -> Step 1
    const backToStep2 = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Back",
    );
    await act(async () => {
      backToStep2?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(dom.doc.activeElement?.tagName).toBe("H1");
    expect(dom.doc.activeElement?.textContent.trim()).toBe("Import your wallet");

    const backToStep1 = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Back",
    );
    await act(async () => {
      backToStep1?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    expect(dom.doc.activeElement?.tagName).toBe("H1");
    expect(dom.doc.activeElement?.textContent.trim()).toBe("Your quantum-safe Stellar wallet");

    // Unmount and verify initial draft hydration does NOT steal focus
    act(() => {
      dom.root.render(null);
    });
    dom.doc.activeElement = null;

    const hydratedAdapter = createMockPlatformAdapter({
      extension: {
        onboardingDraft: {
          read: vi.fn(async () => ({
            step: 3 as const,
            flow: "create" as const,
            generatedMnemonic: phrase24,
            restorePhrase: "",
            backedUp: false,
          })),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
      },
    });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: hydratedAdapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const hydratedHeading = findElement(container, (el) => el.tagName === "H1");
    expect(hydratedHeading?.textContent.trim()).toBe("Save your recovery phrase");
    expect(dom.doc.activeElement).toBeNull();

    // Subsequent user-initiated Back DOES move focus
    const hydratedBack = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Back",
    );
    await act(async () => {
      hydratedBack?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    const activeAfterBack = (): FakeElement | null => dom.doc.activeElement;
    expect(activeAfterBack()?.tagName).toBe("H1");
    expect(activeAfterBack()?.textContent.trim()).toBe("Create a password");
  });

  it("SendSignView moves focus across token picker and transfer form transitions without stealing mount focus", async () => {
    const adapter = createMockPlatformAdapter();
    const xlmSac = adapter.services.stroops.NATIVE_XLM_SAC_TESTNET;
    const getActive = (): FakeElement | null => dom.doc.activeElement;
    const wallet = createWalletTestSlices({
      accountInfo: {
        c_address: WALLET_C,
        deployed: true,
        is_frozen: false,
        balances: [
          {
            asset: "XLM",
            sac_address: xlmSac,
            amount_stroops: "100000000",
            display: "10 XLM",
          },
        ],
        network: "testnet",
        ml_dsa_public_key_hex: "aa".repeat(32),
        max_per_tx_stroops: null,
      },
    });

    // Initial mount without ?asset= does not steal focus
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );
    expect(getActive()).toBeNull();

    // Select known token -> focuses #transfer-recipient
    const knownTokenBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === `select-token-${xlmSac}`,
    );
    expect(knownTokenBtn).not.toBeNull();
    act(() => {
      knownTokenBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(getActive()?.id).toBe("transfer-recipient");

    // Validation error focus handling still works on invalid submit
    const transferForm = findElement(container, (el) => el.tagName === "FORM");
    dom.doc.activeElement = null;
    await act(async () => {
      transferForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(getActive()?.id).toBe("transfer-recipient");

    // Click "Choose another token" -> focuses #send-token-search
    const backToTokensBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "send-back-to-tokens",
    );
    act(() => {
      backToTokensBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(getActive()?.id).toBe("send-token-search");

    // Select custom token -> focuses #custom-sac-input
    const customTokenBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "select-token-custom",
    );
    act(() => {
      customTokenBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(getActive()?.id).toBe("custom-sac-input");

    // Click "Change" -> focuses #send-token-search
    const changeBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Change",
    );
    expect(changeBtn).not.toBeNull();
    act(() => {
      changeBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(getActive()?.id).toBe("send-token-search");

    // Initial mount WITH ?asset=<known> does not steal focus
    act(() => {
      dom.root.render(null);
    });
    dom.doc.activeElement = null;

    const adapterWithKnownAsset = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`asset=${xlmSac}`) },
    });
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: adapterWithKnownAsset },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );
    expect(findElement(container, (el) => el.id === "transfer-recipient")).not.toBeNull();
    expect(dom.doc.activeElement).toBeNull();

    // Initial mount WITH ?asset=<custom> does not steal focus
    act(() => {
      dom.root.render(null);
    });
    dom.doc.activeElement = null;

    const adapterWithCustomAsset = createMockPlatformAdapter({
      navigation: { searchParams: new URLSearchParams(`asset=${WALLET_C}`) },
    });
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter: adapterWithCustomAsset },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(SendSignView),
        ),
      ),
    );
    expect(findElement(container, (el) => el.id === "custom-sac-input")).not.toBeNull();
    expect(dom.doc.activeElement).toBeNull();
  });

  it("AgentPairView prefills >= 1,000 XLM limits without commas and accepts .5 and 1,000.00 inputs", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_1000",
      user_code: "PAIR-1000",
      client_name: "High-Limit Bot",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "10000000000", // 1,000 XLM
      requested_daily_limit_stroops: "25005000000", // 2,500.5 XLM
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };
    const getPairingSession = vi.fn(async (): Promise<PairingSessionPublic> => pairingSession);
    const approvePairing = vi.fn(async () => ({
      pairing: { ...pairingSession, status: "APPROVED" as const },
      token: {
        token_id: "tok_1",
        label: "High-Limit Bot",
        c_address: WALLET_C,
        scopes: pairingSession.requested_scopes,
        per_tx_limit_stroops: "5000000",
        daily_limit_stroops: "10000000000",
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: [],
        allowed_contracts: [],
        expires_at: "2027-01-01T00:00:00Z",
        created_at: "2026-12-30T00:00:00Z",
        revoked_at: null,
      },
    }));
    const adapter = createMockPlatformAdapter({
      navigation: { params: { pairingId: "pair_1000" } },
      services: {
        api: { getPairingSession, approvePairing },
        cryptoWorker: {
          signAdminProof: vi.fn(async () => ({
            address: WALLET_C,
            timestamp: 1_760_000_000,
            nonce: "n1",
            signatureHex: "ab".repeat(32),
          })),
        },
      },
    });
    const wallet = createWalletTestSlices();

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(AgentPairView),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const perTxInput = findElement(container, (el) => el.id === "pair-pertx-input");
    const dailyInput = findElement(container, (el) => el.id === "pair-daily-input");
    expect(perTxInput?.value).toBe("1000");
    expect(dailyInput?.value).toBe("2500.5");

    // Leading decimal and grouped thousands comma are accepted
    act(() => {
      setInputValue(perTxInput!, ".5");
      setInputValue(dailyInput!, "1,000.00");
    });

    const form = findParentForm(perTxInput);
    expect(form).not.toBeNull();
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit", { cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(approvePairing).toHaveBeenCalledTimes(1);
    const approveCall = approvePairing.mock.calls[0] as unknown as [
      string,
      { per_tx_limit_stroops: string; daily_limit_stroops: string },
    ];
    expect(approveCall[1].per_tx_limit_stroops).toBe("5000000");
    expect(approveCall[1].daily_limit_stroops).toBe("10000000000");
  });

  it("UnlockScreen shows plain-language copy for WalletCryptoError and validates on blur", async () => {
    const unlock = vi.fn(async () => {
      throw new WalletCryptoError("VAULT_CRYPTO_FAILED", "vault encryption/decryption failed");
    });
    const adapter = createMockPlatformAdapter({
      services: { formatActionableError },
    });
    const wallet = createWalletTestSlices({ status: "locked", unlock });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(UnlockScreen),
        ),
      ),
    );

    const passwordInput = findElement(container, (el) => el.id === "unlock-passphrase");
    expect(passwordInput).not.toBeNull();
    expect(passwordInput?.getAttribute("aria-invalid")).toBe("false");

    // Blurring an untouched input does not prematurely show an error
    act(() => {
      blurInput(passwordInput!);
    });
    expect(passwordInput?.getAttribute("aria-invalid")).toBe("false");

    // Typing then clearing and blurring shows inline validation error; typing clears it
    act(() => {
      setInputValue(passwordInput!, "a");
      setInputValue(passwordInput!, "");
    });
    act(() => {
      blurInput(passwordInput!);
    });
    expect(passwordInput?.getAttribute("aria-invalid")).toBe("true");
    const blurErrorId = passwordInput?.getAttribute("aria-describedby");
    expect(blurErrorId).toBeTruthy();
    expect(findElement(container, (el) => el.id === blurErrorId)?.textContent).toContain(
      "Enter your password to unlock your wallet.",
    );

    act(() => {
      setInputValue(passwordInput!, "wrong-password");
    });
    expect(passwordInput?.getAttribute("aria-invalid")).toBe("false");

    const form = findParentForm(passwordInput);
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit", { cancelable: true }));
      await Promise.resolve();
    });

    const submitErrorId = passwordInput?.getAttribute("aria-describedby");
    expect(submitErrorId).toBeTruthy();
    const errText = findElement(container, (el) => el.id === submitErrorId)?.textContent ?? "";
    expect(errText).toContain("Incorrect password");
    expect(errText).not.toContain("vault encryption/decryption failed");
  });

  it("OnboardingStudio renders recoveryPhrase through FormField with required, trailing word counter, and error focus", async () => {
    const adapter = createMockPlatformAdapter();
    const wallet = createWalletTestSlices({ status: "no_vault", identity: null });

    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(OnboardingStudio),
        ),
      ),
    );

    const importBtn = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "onboard-import-btn",
    );
    await act(async () => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    const textarea = findElement(container, (el) => el.id === "restore-mnemonic-input");
    const label = findElement(
      container,
      (el) => el.tagName === "LABEL" && el.getAttribute("for") === "restore-mnemonic-input",
    );
    expect(textarea).not.toBeNull();
    expect(textarea?.hasAttribute("required")).toBe(true);
    expect(textarea?.getAttribute("aria-invalid")).toBe("false");
    expect(label?.textContent).toBe("24-word recovery phrase");
    expect(label?.parentNode?.textContent).toContain("0 / 24 words");

    const form = findParentForm(textarea);
    expect(form?.hasAttribute("novalidate")).toBe(true);

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit", { cancelable: true }));
      await Promise.resolve();
    });

    expect(textarea?.getAttribute("aria-invalid")).toBe("true");
    expect(textarea?.getAttribute("aria-describedby")).toBe("restore-mnemonic-input-error");
    expect(
      findElement(container, (el) => el.id === "restore-mnemonic-input-error")?.textContent,
    ).toContain("Enter your 24-word recovery phrase to continue.");
    expect(textarea?.focused).toBe(true);
  });

  it("AgentSetupCard, UnlockScreen reset modal, and KeyRotationModal expose native required with pristine aria-invalid=false", async () => {
    const adapter = createMockPlatformAdapter({
      services: {
        cryptoWorker: {
          generateMnemonic: vi.fn(async () => Array(24).fill("abandon").join(" ")),
        },
      },
    });
    const wallet = createWalletTestSlices({ status: "locked" });

    // 1. AgentSetupCard pairingInput
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(AgentSetupCard, {
            promptText: "Connect to Turq Wallet",
          }),
        ),
      ),
    );

    const pairingInput = findElement(
      container,
      (el) => el.tagName === "INPUT" && el.getAttribute("name") === "pairingInput",
    );
    expect(pairingInput).not.toBeNull();
    expect(pairingInput?.hasAttribute("required")).toBe(true);
    expect(pairingInput?.getAttribute("aria-invalid")).toBe("false");
    expect(findParentForm(pairingInput)?.hasAttribute("novalidate")).toBe(true);

    await dom.cleanup();
    dom = createFakeDomMount({ createRoot, act });
    container = dom.container;

    // 2. UnlockScreen resetAck checkbox
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wallet },
          React.createElement(UnlockScreen),
        ),
      ),
    );

    const openResetBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Reset wallet"),
    );
    act(() => {
      openResetBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const resetAck = findElement(container, (el) => el.id === "unlock-reset-ack");
    expect(resetAck).not.toBeNull();
    expect(resetAck?.hasAttribute("required")).toBe(true);
    expect(resetAck?.getAttribute("aria-invalid")).toBe("false");
    expect(findParentForm(resetAck)?.hasAttribute("novalidate")).toBe(true);

    await dom.cleanup();
    dom = createFakeDomMount({ createRoot, act });
    container = dom.container;

    // 3. KeyRotationModal guidedAck, rotatePkHex, and rotateAck
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: createWalletTestSlices() },
          React.createElement(KeyRotationModal, {
            open: true,
            onClose: vi.fn(),
          }),
        ),
      ),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const guidedAck = findElement(container, (el) => el.id === "rotate-guided-ack");
    expect(guidedAck).not.toBeNull();
    expect(guidedAck?.hasAttribute("required")).toBe(true);
    expect(guidedAck?.getAttribute("aria-invalid")).toBe("false");
    expect(findParentForm(guidedAck)?.hasAttribute("novalidate")).toBe(true);

    const rawHexDetails = findElement(
      container,
      (el) => el.getAttribute("data-testid") === "rotate-raw-hex-details",
    );
    expect(rawHexDetails).not.toBeNull();

    const rotatePkHex = findElement(container, (el) => el.id === "rotate-pk-hex");
    const rotateAck = findElement(container, (el) => el.id === "rotate-ack");
    expect(rotatePkHex).not.toBeNull();
    expect(rotatePkHex?.hasAttribute("required")).toBe(true);
    expect(rotatePkHex?.getAttribute("aria-invalid")).toBe("false");
    expect(rotateAck).not.toBeNull();
    expect(rotateAck?.hasAttribute("required")).toBe(true);
    expect(rotateAck?.getAttribute("aria-invalid")).toBe("false");
    expect(findParentForm(rotatePkHex)?.hasAttribute("novalidate")).toBe(true);
  });
});
