import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatActionableError } from "@turq/wallet-core";
import {
  ALL_SCOPES,
  AgentPairView,
  AgentsView,
  AuditView,
  DappApprovalReview,
  EXPIRATION_OPTIONS,
  ExploreView,
  FullReviewScaffold,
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
  SorobanAuthReviewRows,
  SorobanTransactionReviewRows,
  UnlockScreen,
  toggleAgentScope,
  validateAgentPolicy,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
} from "../../index";
import { NON_PROSE_INPUT_PROPS as PRIMITIVES_NON_PROSE_INPUT_PROPS } from "../../primitives";
import {
  FakeElement,
  FakeEvent,
  findElement,
  findElements,
  setupFakeDom,
  type FakeDomEnv,
  type FakeNode,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function makeAdapter(overrides?: {
  api?: Partial<PlatformApiClient>;
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  extension?: PlatformAdapter["extension"];
  formatActionableError?: PlatformAdapter["services"]["formatActionableError"];
  searchParams?: URLSearchParams;
  params?: Record<string, string | undefined>;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      searchParams: overrides?.searchParams,
      params: overrides?.params,
      push: vi.fn(),
      replace: vi.fn(),
    },
    extension: overrides?.extension,
    services: {
      api: overrides?.api,
      formatActionableError: overrides?.formatActionableError,
      isApiError: (err): err is { message: string; status: number; code?: string } => {
        void err;
        return false;
      },
      cryptoWorker: overrides?.cryptoWorker,
      runtime: {
        getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
        getWebAppUrl: () => "https://app.turqwallet.xyz",
      },
      agentPrompt: {
        buildOneLineAgentPrompt: (origin) => origin,
      },
    },
  });
}

function makeWalletContext(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    surface: "web",
    isCompact: false,
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    autoLockMinutes: 15,
    wasmVersion: "1.0.0",
    health: null,
    endpoints: null,
    factoryContractId: "CFACTORY",
    pulseContractId: "CPULSE",
    relayerGAddress: "GRELAYER",
    onboardingCompletePending: false,
    accountInfo: {
      c_address: WALLET_C,
      deployed: true,
      is_frozen: false,
      balances: [],
      network: "testnet",
      ml_dsa_public_key_hex: "aa".repeat(32),
      max_per_tx_stroops: null,
    },
    approvals: [],
    pendingCount: 0,
    activity: [],
    modalTarget: null,
    freezeModalOpen: false,
    receiveModalOpen: false,
    tourOpen: false,
    announceNotice: vi.fn(),
    refreshHealth: vi.fn(async () => null),
    refreshWalletState: vi.fn(async () => {}),
    refreshEndpoints: vi.fn(async () => null),
    unlock: vi.fn(async () => {}),
    lock: vi.fn(async () => {}),
    wipeVault: vi.fn(async () => {}),
    setAutoLockMinutes: vi.fn(async () => {}),
    createOrRestoreAndDeploy: vi.fn(async () => ({
      c_address: WALLET_C,
      factory_contract_id: "CFACTORY",
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    })),
    finishOnboarding: vi.fn(),
    startTour: vi.fn(),
    closeTour: vi.fn(),
    openReceiveModal: vi.fn(),
    closeReceiveModal: vi.fn(),
    fundFromFaucet: vi.fn(async () => {}),
    deployCurrentAccount: vi.fn(async () => ({
      c_address: WALLET_C,
      factory_contract_id: "CFACTORY",
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    })),
    requestTxApproval: vi.fn(async () => null),
    closeApprovalModal: vi.fn(),
    completeUserApproval: vi.fn(async () => {}),
    openFreezeModal: vi.fn(),
    closeFreezeModal: vi.fn(),
    ...(overrides ?? {}),
  };
}

describe("Wallet form hardening", () => {
  let dom: FakeDomEnv;
  let container: FakeElement;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    container = dom.container;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
  });

  const mount = (node: React.ReactNode) => {
    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(node);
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
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "locked" });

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

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("Enter your password to unlock your wallet.");
    expect(input?.focused).toBe(true);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
  });

  it("ReviewInlineGateCard renders PasswordInput and ReviewTwoButtonFooter supports confirmForm", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "locked" });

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

    const footerWithoutFormHtml = renderToStaticMarkup(
      React.createElement(ReviewTwoButtonFooter, {
        cancelLabel: "Cancel",
        onCancel: () => {},
        confirmLabel: "Confirm",
        onConfirm: () => {},
      }),
    );

    expect(footerWithoutFormHtml).not.toContain('type="submit"');
  });

  it("ReviewCard renders h1 by default and h2 when headingLevel='h2' is passed", () => {
    const adapter = makeAdapter();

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
  });

  it("FullReviewScaffold with nested ReviewInlineGateCard renders one h1 and one h2 in locked and no_vault states", () => {
    const adapter = makeAdapter();

    const lockedWallet = makeWalletContext({ status: "locked", identity: null });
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

    const noVaultWallet = makeWalletContext({ status: "no_vault", identity: null });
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

  it("OnboardingStudio renders persistent 8-char password helper text and wraps Step 3 in a semantic form", async () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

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
    const adapter = makeAdapter({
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
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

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

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("24-word recovery phrase");
    expect(checkbox?.focused).toBe(true);
  });

  it("SettingsView wraps spending limit in a form, uses PasswordInput for reveal, and sets URL hints", () => {
    const requestTxApproval = vi.fn(async () => null);
    const adapter = makeAdapter({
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
    const wallet = makeWalletContext({ requestTxApproval });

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
    expect(maxPerTxInput?.getAttribute("placeholder")).toBeTruthy();

    // Reveal recovery phrase password input
    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    expect(revealInput?.getAttribute("name")).toBe("current-password");
    expect(revealInput?.getAttribute("autocomplete")).toBe("current-password");

    // Endpoint URL inputs
    const apiUrl = findElement(container, (el) => el.id === "settings-api-url");
    const rpcUrl = findElement(container, (el) => el.id === "settings-rpc-url");
    const rotatePkHex = findElement(container, (el) => el.id === "rotate-pk-hex");
    expect(maxPerTxInput?.getAttribute("autocapitalize")).toBe("none");
    expect(maxPerTxInput?.getAttribute("spellcheck")).toBe("false");
    expect(maxPerTxInput?.getAttribute("autocorrect")).toBe("off");
    expect(apiUrl?.getAttribute("name")).toBe("apiUrl");
    expect(apiUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(apiUrl?.getAttribute("spellcheck")).toBe("false");
    expect(apiUrl?.getAttribute("autocorrect")).toBe("off");
    expect(apiUrl?.getAttribute("enterkeyhint")).toBe("next");
    expect(rpcUrl?.getAttribute("name")).toBe("rpcUrl");
    expect(rpcUrl?.getAttribute("autocapitalize")).toBe("none");
    expect(rpcUrl?.getAttribute("spellcheck")).toBe("false");
    expect(rpcUrl?.getAttribute("autocorrect")).toBe("off");
    expect(rpcUrl?.getAttribute("enterkeyhint")).toBe("done");
    expect(rotatePkHex?.getAttribute("autocapitalize")).toBe("none");
    expect(rotatePkHex?.getAttribute("spellcheck")).toBe("false");
    expect(rotatePkHex?.getAttribute("autocorrect")).toBe("off");

    // All four forms have aria-labelledby pointing to visible headings
    const forms = findElements(container, (el) => el.tagName === "FORM");
    expect(forms.length).toBe(4);
    for (const formEl of forms) {
      const labelledBy = formEl.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const heading = findElement(container, (el) => el.id === labelledBy);
      expect(heading?.textContent.trim().length).toBeGreaterThan(0);
    }
  });

  const setInputValue = (input: FakeElement, nextValue: string) => {
    input.value = nextValue;
    const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onChange = (
      input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
    )[reactPropsKey!]?.onChange;
    onChange?.({ target: { value: nextValue } });
  };

  const triggerBlur = (input: FakeElement) => {
    const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onBlur = (input as unknown as Record<string, { onBlur?: () => void }>)[reactPropsKey!]
      ?.onBlur;
    onBlur?.();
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
    const adapter = makeAdapter({ cryptoWorker: { exportMnemonic } });
    const wallet = makeWalletContext({ announceNotice });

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
    const adapter = makeAdapter({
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
    const wallet = makeWalletContext({ refreshHealth });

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

    const adapter = makeAdapter({
      params: { pairingId: "pair_123" },
      api: {
        getPairingSession: vi.fn(async () => pairingSession),
        approvePairing,
      },
    });
    const wallet = makeWalletContext();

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

  it("ExploreView enables empty submit with inline validation and focus routing, plus search input hints", async () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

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

    const input = findElement(container, (el) => el.id === "dapp-search-input");
    const submitBtn = findElement(
      container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("type") === "submit",
    );
    const form = findElement(container, (el) => el.tagName === "FORM");

    expect(input?.getAttribute("name")).toBe("query");
    expect(input?.getAttribute("autocapitalize")).toBe("none");
    expect(input?.getAttribute("spellcheck")).toBe("false");
    expect(input?.getAttribute("autocorrect")).toBe("off");
    expect(input?.getAttribute("enterkeyhint")).toBe("search");
    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain("Enter an app name or website URL");
    expect(input?.focused).toBe(true);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
  });

  it("SendSignView sets name, autoCapitalize, spellCheck, and enterKeyHint on search and address inputs", () => {
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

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

    const adapterWithAsset = makeAdapter({
      searchParams: new URLSearchParams(`asset=${WALLET_C}`),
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
    const adapter = makeAdapter({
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
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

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
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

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
    const adapter = makeAdapter({
      searchParams: new URLSearchParams("tab=new"),
      extension: {},
    });
    const wallet = makeWalletContext();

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
    const adapter = makeAdapter({
      searchParams: new URLSearchParams(`g=${testG}`),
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

    const wallet = makeWalletContext();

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
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("false");
    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "migration-cli-command"),
    ).not.toBeNull();

    // Empty amount shows inline error and hides migration plan
    act(() => {
      setInputValue(migrateInput!, "");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(migrateInput?.getAttribute("aria-describedby")).toBe("migrate-amount-units-error");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("Enter an amount to move.");
    expect(
      findElement(container, (el) => el.getAttribute("data-testid") === "migration-cli-command"),
    ).toBeNull();

    // Unparseable amount shows inline error
    act(() => {
      setInputValue(migrateInput!, "abc");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("decimal number");

    // Zero amount shows inline error
    act(() => {
      setInputValue(migrateInput!, "0");
    });
    expect(migrateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(
      findElement(container, (el) => el.id === "migrate-amount-units-error")?.textContent,
    ).toContain("greater than zero");

    // Over-balance amount shows inline error
    act(() => {
      setInputValue(migrateInput!, "51");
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
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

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
      root?.unmount();
    });
    root = null;

    const adapterWithAsset = makeAdapter({
      searchParams: new URLSearchParams(`asset=${WALLET_C}`),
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

    expect(recipientInput?.getAttribute("name")).toBe("recipient");
    expect(recipientInput?.getAttribute("enterkeyhint")).toBe("next");
    expect(recipientInput?.getAttribute("spellcheck")).toBe("false");
    expect(recipientInput?.getAttribute("autocapitalize")).toBe("none");
    expect(recipientInput?.getAttribute("autocorrect")).toBe("off");

    // Transfer memo note remains a prose field
    expect(memoInput).not.toBeNull();
    expect(memoInput?.getAttribute("spellcheck")).toBeNull();
    expect(memoInput?.getAttribute("autocorrect")).toBeNull();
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

    const pairAdapter = makeAdapter({
      params: { pairingId: "pair_456" },
      api: {
        getPairingSession: vi.fn(async () => pairingSession),
      },
    });
    const wallet = makeWalletContext();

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
      root?.unmount();
    });
    root = null;

    const agentsAdapter = makeAdapter({
      searchParams: new URLSearchParams("tab=new"),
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
    const adapter = makeAdapter();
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

    const adapter = makeAdapter({
      params: { pairingId: "pair_789" },
      api: {
        getPairingSession: vi.fn(async () => pairingSession),
        approvePairing,
      },
    });
    const wallet = makeWalletContext();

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
    const adapter = makeAdapter();
    let setReadyState: (() => void) | null = null;

    function StatefulOnboarding() {
      const [ready, setReady] = React.useState(false);
      setReadyState = () => setReady(true);
      const wallet = makeWalletContext({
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
      checkbox!.checked = true;
      const reactPropsKey = Object.keys(checkbox!).find((key) => key.startsWith("__reactProps$"));
      const onChange = (
        checkbox as unknown as Record<
          string,
          { onChange?: (e: { target: { checked: boolean } }) => void }
        >
      )[reactPropsKey!]?.onChange;
      onChange?.({ target: { checked: true } });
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
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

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
      root?.unmount();
    });
    root = null;
    dom.doc.activeElement = null;

    const hydratedAdapter = makeAdapter({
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
    const adapter = makeAdapter();
    const xlmSac = adapter.services.stroops.NATIVE_XLM_SAC_TESTNET;
    const getActive = (): FakeElement | null => dom.doc.activeElement;
    const wallet = makeWalletContext({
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
      root?.unmount();
    });
    root = null;
    dom.doc.activeElement = null;

    const adapterWithKnownAsset = makeAdapter({
      searchParams: new URLSearchParams(`asset=${xlmSac}`),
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
      root?.unmount();
    });
    root = null;
    dom.doc.activeElement = null;

    const adapterWithCustomAsset = makeAdapter({
      searchParams: new URLSearchParams(`asset=${WALLET_C}`),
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

  it("maps raw vault cryptography failed errors to plain password guidance in UnlockScreen, ReviewInlineGateCard, and SettingsView", async () => {
    const adapter = makeAdapter({
      formatActionableError,
      cryptoWorker: {
        exportMnemonic: vi.fn(async () => {
          throw new Error("vault cryptography failed");
        }),
      },
    });
    const wrongPasswordWallet = makeWalletContext({
      status: "locked",
      unlock: vi.fn(async () => {
        throw new Error("vault cryptography failed");
      }),
    });

    // 1. UnlockScreen
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wrongPasswordWallet },
          React.createElement(UnlockScreen),
        ),
      ),
    );

    const unlockInput = findElement(container, (el) => el.id === "unlock-passphrase");
    const unlockForm = findParentForm(unlockInput);
    act(() => {
      setInputValue(unlockInput!, "wrong-pass");
    });
    await act(async () => {
      unlockForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    const unlockAlert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(unlockAlert?.textContent).toBe("Incorrect password. Try again.");
    expect(unlockInput?.getAttribute("aria-invalid")).toBe("true");
    expect(unlockInput?.focused).toBe(true);

    // 2. ReviewInlineGateCard
    act(() => {
      root?.unmount();
    });
    root = null;
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: wrongPasswordWallet },
          React.createElement(ReviewInlineGateCard, { status: "locked" }),
        ),
      ),
    );

    const gateInput = findElement(container, (el) => el.id === "review-unlock-passphrase");
    const gateForm = findParentForm(gateInput);
    act(() => {
      setInputValue(gateInput!, "wrong-pass");
    });
    await act(async () => {
      gateForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    const gateAlert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(gateAlert?.textContent).toBe("Incorrect password. Try again.");
    expect(gateInput?.getAttribute("aria-invalid")).toBe("true");
    expect(gateInput?.focused).toBe(true);

    // 3. SettingsView recovery phrase export
    act(() => {
      root?.unmount();
    });
    root = null;
    const unlockedWallet = makeWalletContext({ status: "unlocked" });
    mount(
      React.createElement(
        PlatformAdapterProvider,
        { adapter },
        React.createElement(
          WalletTestProvider,
          { value: unlockedWallet },
          React.createElement(SettingsView),
        ),
      ),
    );

    const revealInput = findElement(container, (el) => el.id === "reveal-passphrase");
    const revealForm = findParentForm(revealInput);
    act(() => {
      setInputValue(revealInput!, "wrong-pass");
    });
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    const revealError = findElement(container, (el) => el.id === "reveal-passphrase-error");
    expect(revealError?.textContent).toContain("Incorrect password. Try again.");
    expect(revealInput?.getAttribute("aria-invalid")).toBe("true");
    expect(revealInput?.focused).toBe(true);
  });

  it("maps invalid 24-word BIP-39 mnemonic to plain recovery phrase guidance in OnboardingStudio", async () => {
    const adapter = makeAdapter({
      formatActionableError,
      cryptoWorker: {
        previewIdentity: vi.fn(async () => {
          throw new Error("invalid 24-word BIP-39 mnemonic");
        }),
      },
    });
    const wallet = makeWalletContext({ status: "no_vault", identity: null });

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
    act(() => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const textarea = findElement(container, (el) => el.tagName === "TEXTAREA");
    const form = findParentForm(textarea);
    act(() => {
      setInputValue(textarea!, `${"abandon ".repeat(23)}notaword`);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });

    const alert = findElement(container, (el) => el.getAttribute("role") === "alert");
    expect(alert?.textContent).toContain(
      "Check your 24-word recovery phrase for typos or missing words.",
    );
    expect(alert?.textContent).not.toMatch(/BIP-39|mnemonic/i);
    expect(textarea?.focused).toBe(true);
  });

  it("AgentPairView prefills 1,000+ XLM limits cleanly with formatStroopsExact and submits prefilled, comma-formatted, and leading-decimal limits", async () => {
    const pairingSession: PairingSessionPublic = {
      pairing_id: "pair_high_limit",
      user_code: "HIGH-1000",
      client_name: "Claude Desktop",
      client_type: "mcp",
      c_address: WALLET_C,
      token_id: null,
      rejection_reason: null,
      status: "PENDING",
      requested_scopes: ["read:balances", "propose:transfer"],
      requested_per_tx_limit_stroops: "10000000000",
      requested_daily_limit_stroops: "50000000000",
      requested_ttl_seconds: 86_400,
      expires_at: "2027-01-01T00:00:00Z",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };
    const approvePairing = vi.fn(async (pairingId: string, input: { c_address: string }) => ({
      pairing: { ...pairingSession, status: "APPROVED" as const, c_address: input.c_address },
      token: {
        token_id: "tok_high",
        c_address: input.c_address,
        label: "Claude Desktop",
        scopes: pairingSession.requested_scopes,
        per_tx_limit_stroops: "10000000000",
        daily_limit_stroops: "50000000000",
        daily_spent_or_pending_stroops: "0",
        allowed_recipients: [],
        allowed_contracts: [],
        expires_at: "2027-01-01T00:00:00Z",
        revoked_at: null,
        created_at: "2026-12-30T00:00:00Z",
      },
    }));

    const adapter = makeAdapter({
      formatActionableError,
      params: { pairingId: "pair_high_limit" },
      api: {
        getPairingSession: vi.fn(async () => pairingSession),
        approvePairing,
      },
    });
    const wallet = makeWalletContext();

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
    const form = findElement(
      container,
      (el) => el.tagName === "FORM" && el.id === "agent-pair-form",
    );

    expect(perTxInput?.getAttribute("inputmode")).toBe("decimal");
    expect(dailyInput?.getAttribute("inputmode")).toBe("decimal");
    expect(perTxInput?.value).toBe("1000");
    expect(dailyInput?.value).toBe("5000");

    // Typing malformed comma triggers blur validation and clears on input
    act(() => {
      setInputValue(perTxInput!, "1,23");
    });
    act(() => {
      triggerBlur(perTxInput!);
    });
    expect(perTxInput?.getAttribute("aria-invalid")).toBe("true");
    expect(perTxInput?.getAttribute("aria-describedby")).toBe("pair-pertx-input-error");

    // Leading decimal + comma-formatted daily limit clears error and submits cleanly
    act(() => {
      setInputValue(perTxInput!, ".5");
      setInputValue(dailyInput!, "1,250.50");
    });
    expect(perTxInput?.getAttribute("aria-invalid")).toBe("false");
    expect(perTxInput?.getAttribute("aria-describedby")).toBeNull();

    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(approvePairing).toHaveBeenCalledTimes(1);
    expect(approvePairing).toHaveBeenCalledWith(
      "pair_high_limit",
      expect.objectContaining({
        per_tx_limit_stroops: "5000000",
        daily_limit_stroops: "12505000000",
      }),
      expect.any(Function),
    );
  });

  it("DappApprovalReview and SorobanAuthReviewRows use non-circular truncation notices without View Details loops", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        "dl",
        null,
        React.createElement(SorobanAuthReviewRows, {
          inspected: {
            preimageType: "envelopeTypeSorobanAuthorization",
            networkName: "Stellar Testnet",
            expectedNetworkName: "Stellar Testnet",
            networkMatchesExpected: true,
            networkIdHex: "00".repeat(32),
            payloadHex: "11".repeat(32),
            nonce: "42",
            signatureExpirationLedger: 123456,
            authorizingAddress: WALLET_C,
            totalInvocationCount: 2,
            hasTruncatedValues: true,
            rootInvocation: {
              kind: "contract_fn",
              contractId: WALLET_C,
              functionName: "transfer",
              args: ["100"],
              argsTruncated: false,
              subInvocations: [
                {
                  kind: "contract_fn",
                  contractId: WALLET_C,
                  functionName: "approve",
                  args: [],
                  argsTruncated: false,
                  subInvocations: [],
                  subInvocationsTruncated: true,
                },
              ],
              subInvocationsTruncated: true,
            },
            risks: {
              isHighRisk: false,
              hasSelfCallDanger: false,
              hasNetworkWarning: false,
              warnings: [],
            },
          },
          walletCAddress: WALLET_C,
        }),
        React.createElement(SorobanTransactionReviewRows, {
          inspected: {
            networkPassphrase: "Test SDF Network ; September 2015",
            networkName: "Stellar Testnet",
            expectedNetworkName: "Stellar Testnet",
            networkMatchesExpected: true,
            networkIdHex: "00".repeat(32),
            totalInvocationCount: 2,
            totalAuthEntryCount: 2,
            matchingWalletAuthEntryCount: 1,
            authEntriesTruncated: true,
            hasTruncatedValues: true,
            outerInvocation: {
              kind: "contract_fn",
              contractId: WALLET_C,
              functionName: "transfer",
              args: [],
              argsTruncated: false,
              subInvocations: [],
              subInvocationsTruncated: false,
            },
            authEntries: [
              {
                credentialsType: "address",
                credentialAddress: WALLET_C,
                matchesWallet: true,
                nonce: "1",
                signatureExpirationLedger: 123456,
                rootInvocation: {
                  kind: "contract_fn",
                  contractId: WALLET_C,
                  functionName: "transfer",
                  args: [],
                  argsTruncated: false,
                  subInvocations: [],
                  subInvocationsTruncated: false,
                },
              },
            ],
            risks: {
              isHighRisk: false,
              hasSelfCallDanger: false,
              hasNetworkWarning: false,
              warnings: [],
            },
          },
          walletCAddress: WALLET_C,
        }),
      ),
    );

    expect(html).not.toContain("View Details");
    expect(html).toContain("Review the raw transaction data below.");
    expect(DappApprovalReview).toBeDefined();
  });
});
