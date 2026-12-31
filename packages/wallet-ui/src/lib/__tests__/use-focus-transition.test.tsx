import React, { StrictMode, act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  OnboardingStudio,
  PlatformAdapterProvider,
  SendSignView,
  SettingsView,
  UnlockScreen,
  createDefaultPlatformServices,
  useFocusTransition,
  type ConnectedSiteRecord,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
  type ScopedTokenSummary,
} from "../../index";
import { useFocusTransition as useFocusTransitionFromPrimitives } from "../../primitives";
import {
  FakeElement,
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeNode,
} from "../../testing/dom-shim";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const VALID_24_WORDS =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

const activeCleanups: Array<() => void> = [];

function createFocusDomHarness() {
  const domRef: { current: FakeDomEnv | null } = { current: null };
  const dom = setupFakeDom({
    querySelectorAll: (selector: string) => {
      const body = domRef.current?.doc.body;
      if (!body) return [];
      let found: FakeElement | null = null;
      if (selector === "main h1") {
        const main = findElement(body, (el) => el.tagName === "MAIN");
        found = main ? findElement(main, (el) => el.tagName === "H1") : null;
      } else if (selector === "h1") {
        found = findElement(body, (el) => el.tagName === "H1");
      } else if (selector === "main") {
        found = findElement(body, (el) => el.tagName === "MAIN");
      }
      return found ? [found] : [];
    },
  });
  domRef.current = dom;
  dom.doc.activeElement = dom.doc.body;
  activeCleanups.push(dom.cleanup);
  return dom;
}

function makeAdapter(overrides?: {
  api?: Partial<PlatformApiClient>;
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  extension?: PlatformAdapter["extension"];
  searchParams?: URLSearchParams;
  replace?: (href: string) => void;
}): PlatformAdapter {
  const services = createDefaultPlatformServices({
    api: {
      listDapps: vi.fn(async () => []),
      listTokens: vi.fn(async () => []),
      revokeToken: vi.fn(async (tokenId: string) => ({
        token_id: tokenId,
        revoked: true,
        cancelled_approvals: 0,
      })),
      getPairingSession: vi.fn(),
      approvePairing: vi.fn(),
      rejectPairing: vi.fn(),
      ...(overrides?.api ?? {}),
    } as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {
      generateMnemonic: vi.fn(async () => VALID_24_WORDS),
      validateMnemonic: vi.fn(async () => true),
      previewIdentity: vi.fn(async () => ({
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
        public_key_sha256_hex: "bb".repeat(32),
      })),
      exportMnemonic: vi.fn(async () => VALID_24_WORDS),
      rekeyVault: vi.fn(async () => ({
        status: "unlocked" as const,
        identity: {
          c_address: WALLET_C,
          public_key_hex: "dd".repeat(32),
          public_key_sha256_hex: "ee".repeat(32),
        },
      })),
      signAdminProof: vi.fn(async () => ({
        signatureHex: "cc".repeat(32),
        timestamp: 1700000000,
      })),
      ...(overrides?.cryptoWorker ?? {}),
    } as unknown as PlatformCryptoWorker,
    runtime: {
      getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
      getTurqApiBaseUrl: () => "https://api.turqwallet.xyz",
      getWebAppUrl: () => "https://app.turqwallet.xyz",
    },
    agentPrompt: {
      buildOneLineAgentPrompt: (origin) => origin,
    },
  });

  const Link = ({ href, children, ...rest }: PlatformLinkProps) =>
    React.createElement("a", { href, ...rest }, children);
  const Image = ({ src, alt, preload, ...rest }: PlatformImageProps) => {
    void preload;
    return React.createElement("img", { src, alt, ...rest });
  };

  return {
    surface: { surface: "web", isCompact: false },
    navigation: {
      pathname: "/",
      searchParams: overrides?.searchParams ?? new URLSearchParams(),
      fullPath: "/",
      params: {},
      push: vi.fn(),
      replace: overrides?.replace ?? vi.fn(),
      Link,
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    assets: {
      Image,
      resolveAssetUrl: (path: string) => path,
    },
    extension: overrides?.extension,
    services,
  };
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
      balances: [
        {
          asset: "XLM",
          sac_address: XLM_SAC,
          amount_stroops: "1000000000",
          display: "100",
        },
      ],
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

function setInputValue(input: FakeElement, nextValue: string) {
  input.value = nextValue;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  expect(reactPropsKey).toBeTruthy();
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
  )[reactPropsKey!]?.onChange;
  onChange?.({ target: { value: nextValue } });
}

function setCheckboxChecked(input: FakeElement, checked: boolean) {
  input.checked = checked;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  expect(reactPropsKey).toBeTruthy();
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { checked: boolean } }) => void }>
  )[reactPropsKey!]?.onChange;
  onChange?.({ target: { checked } });
}

function findParentForm(el: FakeNode | null): FakeElement | null {
  let cur = el;
  while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
    cur = cur.parentNode;
  }
  return cur instanceof FakeElement ? cur : null;
}

describe("useFocusTransition", () => {
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it("is exported from both @turq/wallet-ui and @turq/wallet-ui/primitives", () => {
    expect(useFocusTransition).toBe(useFocusTransitionFromPrimitives);
  });

  it("skips initial mount under StrictMode, moves focus on armed transitions, and sets tabindex=-1 only on non-interactive targets", async () => {
    const dom = createFocusDomHarness();
    const outsideBtn = dom.doc.createElement("button");
    dom.doc.body.appendChild(outsideBtn);
    outsideBtn.focus();

    let triggerStep: ((next: "heading" | "input" | "disabled", armFirst?: boolean) => void) | null =
      null;

    function Demo() {
      const [mode, setMode] = useState<"initial" | "heading" | "input" | "disabled">("initial");
      const headingRef = useRef<HTMLHeadingElement>(null);
      const inputRef = useRef<HTMLInputElement>(null);
      const disabledBtnRef = useRef<HTMLButtonElement>(null);

      const { arm } = useFocusTransition({
        transitionKey: mode,
        requireArmed: true,
        resolveTarget: (key) => {
          if (key === "heading") return headingRef;
          if (key === "input") return inputRef;
          if (key === "disabled") return disabledBtnRef;
          return null;
        },
      });

      triggerStep = (next, armFirst = true) => {
        if (armFirst) arm();
        setMode(next);
      };

      return (
        <main>
          <h1 data-testid="fallback-h1">Fallback heading</h1>
          {mode === "heading" && (
            <h2 ref={headingRef} data-testid="step-heading">
              Step heading
            </h2>
          )}
          {mode === "input" && <input ref={inputRef} data-testid="step-input" />}
          {mode === "disabled" && (
            <button ref={disabledBtnRef} type="button" disabled data-testid="disabled-btn">
              Disabled
            </button>
          )}
        </main>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Demo />
        </StrictMode>,
      );
    });

    // Initial mount (even under StrictMode double-effect) must not steal focus.
    expect(dom.doc.activeElement).toBe(outsideBtn);

    // Unarmed transition with requireArmed=true must not steal focus.
    await act(async () => {
      triggerStep?.("heading", false);
    });
    expect(dom.doc.activeElement).toBe(outsideBtn);

    // Armed transition to interactive input focuses input without adding tabindex="-1".
    await act(async () => {
      triggerStep?.("input", true);
    });
    const inputEl = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "step-input",
    );
    expect(dom.doc.activeElement).toBe(inputEl);
    expect(inputEl?.hasAttribute("tabindex")).toBe(false);

    // Armed transition to non-interactive heading sets tabindex="-1" and focuses it.
    await act(async () => {
      triggerStep?.("heading", true);
    });
    const headingEl = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "step-heading",
    );
    expect(dom.doc.activeElement).toBe(headingEl);
    expect(headingEl?.getAttribute("tabindex")).toBe("-1");

    // Armed transition to disabled target falls back to main h1 via restoreFocus.
    await act(async () => {
      triggerStep?.("disabled", true);
    });
    const fallbackH1 = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "fallback-h1",
    );
    expect(dom.doc.activeElement).toBe(fallbackH1);
    expect(fallbackH1?.getAttribute("tabindex")).toBe("-1");
  });

  it("prevents background updates from stealing focus unless focus was lost or armed, and supports disarm", async () => {
    const dom = createFocusDomHarness();
    let setStepFn: ((next: number, mode?: "arm" | "disarm" | "none") => void) | null = null;

    function Demo() {
      const [step, setStep] = useState(1);
      const targetRef = useRef<HTMLButtonElement>(null);
      const otherInputRef = useRef<HTMLInputElement>(null);
      const { arm, disarm } = useFocusTransition({
        transitionKey: step,
        resolveTarget: () => targetRef.current,
      });

      setStepFn = (next, mode = "none") => {
        if (mode === "arm") arm();
        if (mode === "disarm") {
          arm();
          disarm();
        }
        setStep(next);
      };

      return (
        <div>
          <input ref={otherInputRef} data-testid="other-input" />
          <button ref={targetRef} type="button" data-testid="target-btn">
            Step {step}
          </button>
        </div>
      );
    }

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <Demo />
        </StrictMode>,
      );
    });

    const otherInput = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "other-input",
    );
    const targetBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "target-btn",
    );
    otherInput?.focus();
    expect(dom.doc.activeElement).toBe(otherInput);

    // Background update while focus is on a connected input must NOT steal focus.
    await act(async () => {
      setStepFn?.(2, "none");
    });
    expect(dom.doc.activeElement).toBe(otherInput);

    // Disarmed transition also must NOT steal focus from connected input.
    await act(async () => {
      setStepFn?.(3, "disarm");
    });
    expect(dom.doc.activeElement).toBe(otherInput);

    // When focus was lost to document.body, key change moves focus to target.
    dom.doc.activeElement = dom.doc.body;
    await act(async () => {
      setStepFn?.(4, "none");
    });
    expect(dom.doc.activeElement).toBe(targetBtn);
  });

  it("OnboardingStudio moves focus across create, import, back, and deploy steps under StrictMode without stealing focus on async draft hydration", async () => {
    const dom = createFocusDomHarness();
    const outsideBtn = dom.doc.createElement("button");
    dom.doc.body.appendChild(outsideBtn);
    outsideBtn.focus();

    let resolveDraft: ((value: unknown) => void) | null = null;
    const draftPromise = new Promise((resolve) => {
      resolveDraft = resolve;
    });

    const adapter = makeAdapter({
      extension: {
        onboardingDraft: {
          read: vi.fn(() => draftPromise as Promise<null>),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
      },
    });
    const wallet = makeWalletContext();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <OnboardingStudio />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    expect(dom.doc.activeElement).toBe(outsideBtn);

    // Async onboardingDraft.read() hydration jumping to step 2 must NOT steal focus.
    await act(async () => {
      resolveDraft?.({
        step: 2,
        flow: "create",
        generatedMnemonic: VALID_24_WORDS,
        restorePhrase: "",
        backedUp: false,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(outsideBtn);

    // Clicking Back returns to Step 1 and moves focus to Step 1 heading.
    const backToStep1Btn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Back"),
    );
    expect(backToStep1Btn).not.toBeNull();
    backToStep1Btn?.focus();
    await act(async () => {
      backToStep1Btn?.dispatchEvent(new FakeEvent("click"));
    });
    const step1H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(step1H1?.textContent).toContain("Your quantum-safe Stellar wallet");
    expect(dom.doc.activeElement).toBe(step1H1);
    expect(step1H1?.getAttribute("tabindex")).toBe("-1");

    // Step 1 -> Create Step 2 (Create a password)
    const createBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    createBtn?.focus();
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const step2H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(step2H1?.textContent).toContain("Create a password");
    expect(dom.doc.activeElement).toBe(step2H1);
    expect(step2H1?.getAttribute("tabindex")).toBe("-1");

    // Fill password and continue to Step 3 (Save your recovery phrase)
    const pwInput = findElement(dom.container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(dom.container, (el) => el.id === "onboard-password-confirm");
    const pwForm = findParentForm(pwInput);
    await act(async () => {
      setInputValue(pwInput!, "strongpass123");
      setInputValue(confirmInput!, "strongpass123");
    });
    await act(async () => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
    });
    const step3H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(step3H1?.textContent).toContain("Save your recovery phrase");
    expect(dom.doc.activeElement).toBe(step3H1);

    // Confirm backup and deploy -> Step 4 (Your wallet is ready)
    const backupCheckbox = findElement(dom.container, (el) => el.id === "confirm-mnemonic-backup");
    const step3Form = findParentForm(backupCheckbox);
    await act(async () => {
      setCheckboxChecked(backupCheckbox!, true);
    });
    await act(async () => {
      step3Form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const step4H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(step4H1?.textContent).toContain("Your wallet is ready");
    expect(dom.doc.activeElement).toBe(step4H1);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("OnboardingStudio moves focus across import flow steps under StrictMode", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <OnboardingStudio />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    // Step 1 -> Import Step 2 ("Import your wallet")
    const importBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-import-btn",
    );
    importBtn?.focus();
    await act(async () => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const importStep2H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(importStep2H1?.textContent).toContain("Import your wallet");
    expect(dom.doc.activeElement).toBe(importStep2H1);
    expect(importStep2H1?.getAttribute("tabindex")).toBe("-1");

    // Enter 24 words and continue -> Import Step 3 ("Create a password for this device")
    const restoreTextarea = findElement(dom.container, (el) => el.id === "restore-mnemonic-input");
    const importForm = findParentForm(restoreTextarea);
    await act(async () => {
      setInputValue(restoreTextarea!, VALID_24_WORDS);
    });
    await act(async () => {
      importForm?.dispatchEvent(new FakeEvent("submit"));
    });
    const importStep3H1 = findElement(dom.container, (el) => el.tagName === "H1");
    expect(importStep3H1?.textContent).toContain("Create a password for this device");
    expect(dom.doc.activeElement).toBe(importStep3H1);
  });

  it("SendSignView moves focus between token list and form inputs under StrictMode and skips initial deep-link focus", async () => {
    const dom = createFocusDomHarness();
    const outsideBtn = dom.doc.createElement("button");
    dom.doc.body.appendChild(outsideBtn);
    outsideBtn.focus();

    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SendSignView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    // Initial mount does not steal focus.
    expect(dom.doc.activeElement).toBe(outsideBtn);

    // Selecting known token moves focus to #transfer-recipient.
    const xlmBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === `select-token-${XLM_SAC}`,
    );
    expect(xlmBtn).not.toBeNull();
    xlmBtn?.focus();
    await act(async () => {
      xlmBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const recipientInput = findElement(dom.container, (el) => el.id === "transfer-recipient");
    expect(dom.doc.activeElement).toBe(recipientInput);

    // Clicking "Choose another token" returns focus to #send-token-search.
    const backBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "send-back-to-tokens",
    );
    backBtn?.focus();
    await act(async () => {
      backBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const searchInput = findElement(dom.container, (el) => el.id === "send-token-search");
    expect(dom.doc.activeElement).toBe(searchInput);

    // Selecting custom token moves focus to #custom-sac-input.
    const customBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "select-token-custom",
    );
    customBtn?.focus();
    await act(async () => {
      customBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const customSacInput = findElement(dom.container, (el) => el.id === "custom-sac-input");
    expect(dom.doc.activeElement).toBe(customSacInput);

    // Clicking "Change" also returns focus to #send-token-search.
    const changeBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Change",
    );
    changeBtn?.focus();
    await act(async () => {
      changeBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const searchInputAfterChange = findElement(
      dom.container,
      (el) => el.id === "send-token-search",
    );
    expect(dom.doc.activeElement).toBe(searchInputAfterChange);

    // Initial /send?asset=... deep link must NOT steal focus on mount.
    await act(async () => {
      root?.unmount();
    });
    outsideBtn.focus();
    const deepLinkAdapter = makeAdapter({
      searchParams: new URLSearchParams(`asset=${XLM_SAC}`),
    });
    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={deepLinkAdapter}>
            <WalletTestProvider value={wallet}>
              <SendSignView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });
    expect(findElement(dom.container, (el) => el.id === "transfer-recipient")).not.toBeNull();
    expect(dom.doc.activeElement).toBe(outsideBtn);
  });

  it("SettingsView manages focus for recovery phrase reveal/hide and wipe confirmation/cancel under StrictMode", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SettingsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    // 1. Reveal recovery phrase -> focuses "Hide recovery phrase"
    const passphraseInput = findElement(dom.container, (el) => el.id === "reveal-passphrase");
    const revealForm = findParentForm(passphraseInput);
    await act(async () => {
      setInputValue(passphraseInput!, "my-vault-password");
    });
    await act(async () => {
      revealForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const hideBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Hide recovery phrase"),
    );
    expect(hideBtn).not.toBeNull();
    expect(dom.doc.activeElement).toBe(hideBtn);

    // 2. Hide recovery phrase -> returns focus to revealPassphraseRef (#reveal-passphrase)
    await act(async () => {
      hideBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const passphraseInputAfterHide = findElement(
      dom.container,
      (el) => el.id === "reveal-passphrase",
    );
    expect(dom.doc.activeElement).toBe(passphraseInputAfterHide);

    // 3. Remove wallet -> focuses non-destructive "Cancel" (NOT "Confirm removal")
    const removeWalletBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove wallet"),
    );
    expect(removeWalletBtn).not.toBeNull();
    removeWalletBtn?.focus();
    await act(async () => {
      removeWalletBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const cancelBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    const confirmRemovalBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "confirm-wipe-vault-btn",
    );
    expect(cancelBtn).not.toBeNull();
    expect(confirmRemovalBtn).not.toBeNull();
    expect(dom.doc.activeElement).toBe(cancelBtn);
    expect(dom.doc.activeElement).not.toBe(confirmRemovalBtn);

    // 4. Cancel -> returns focus to "Remove wallet"
    await act(async () => {
      cancelBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const removeWalletBtnAfterCancel = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove wallet"),
    );
    expect(dom.doc.activeElement).toBe(removeWalletBtnAfterCancel);
  });

  it("UnlockScreen moves focus to Cancel on reset confirmation and returns focus to reset trigger on Cancel under StrictMode", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "locked" });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <UnlockScreen />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    const resetTrigger = findElement(
      dom.container,
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Forgot password? Reset wallet on this device"),
    );
    expect(resetTrigger).not.toBeNull();
    resetTrigger?.focus();

    await act(async () => {
      resetTrigger?.dispatchEvent(new FakeEvent("click"));
    });

    const cancelBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    const confirmResetBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Confirm reset"),
    );
    expect(cancelBtn).not.toBeNull();
    expect(confirmResetBtn).not.toBeNull();
    expect(dom.doc.activeElement).toBe(cancelBtn);
    expect(dom.doc.activeElement).not.toBe(confirmResetBtn);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);

    await act(async () => {
      cancelBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const resetTriggerAfterCancel = findElement(
      dom.container,
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Forgot password? Reset wallet on this device"),
    );
    expect(resetTriggerAfterCancel).not.toBeNull();
    expect(dom.doc.activeElement).toBe(resetTriggerAfterCancel);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("SendSignView focuses #send-token-search when activating Clear token search under StrictMode", async () => {
    const dom = createFocusDomHarness();
    const adapter = makeAdapter();
    const wallet = makeWalletContext();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SendSignView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    const searchInput = findElement(dom.container, (el) => el.id === "send-token-search");
    expect(searchInput).not.toBeNull();
    await act(async () => {
      setInputValue(searchInput!, "xlm");
    });

    const clearBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Clear token search",
    );
    expect(clearBtn).not.toBeNull();
    clearBtn?.focus();
    expect(dom.doc.activeElement).toBe(clearBtn);

    await act(async () => {
      clearBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(searchInput?.value).toBe("");
    expect(dom.doc.activeElement).toBe(searchInput);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);
  });

  it("AgentsView empty-state Connect an assistant buttons switch to the new tab and focus inside the new tab panel", async () => {
    const dom = createFocusDomHarness();
    const wallet = makeWalletContext();

    function AgentsHarness({ initialTab }: { initialTab: "requests" | "connected" }) {
      const [search, setSearch] = useState(
        initialTab === "requests"
          ? new URLSearchParams()
          : new URLSearchParams(`tab=${initialTab}`),
      );
      const adapter = makeAdapter({
        searchParams: search,
        replace: (href: string) => {
          const query = href.split("?")[1] ?? "";
          setSearch(new URLSearchParams(query));
        },
      });
      return (
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <AgentsView />
          </WalletTestProvider>
        </PlatformAdapterProvider>
      );
    }

    // 1. From requests empty state
    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <AgentsHarness initialTab="requests" />
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const requestsPanel = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-requests"),
    );
    const connectFromRequestsBtn = requestsPanel
      ? findElement(
          requestsPanel,
          (el) => el.tagName === "BUTTON" && el.textContent.includes("Connect an AI Assistant"),
        )
      : null;
    expect(connectFromRequestsBtn).not.toBeNull();
    connectFromRequestsBtn?.focus();

    await act(async () => {
      connectFromRequestsBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const newPanelFromRequests = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-new"),
    );
    const setupHeadingFromRequests = findElement(
      dom.container,
      (el) => el.id === "agents-one-line-setup-heading",
    );
    expect(newPanelFromRequests?.hasAttribute("hidden")).toBe(false);
    expect(setupHeadingFromRequests?.getAttribute("tabindex")).toBe("-1");
    expect(dom.doc.activeElement).toBe(setupHeadingFromRequests);
    expect(newPanelFromRequests?.contains(dom.doc.activeElement as FakeNode)).toBe(true);

    // 2. From connected empty state
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <AgentsHarness initialTab="connected" />
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const connectedPanel = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-connected"),
    );
    const connectFromConnectedBtn = connectedPanel
      ? findElement(
          connectedPanel,
          (el) => el.tagName === "BUTTON" && el.textContent.includes("Connect an AI Assistant"),
        )
      : null;
    expect(connectFromConnectedBtn).not.toBeNull();
    connectFromConnectedBtn?.focus();

    await act(async () => {
      connectFromConnectedBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const newPanelFromConnected = findElement(
      dom.container,
      (el) => el.getAttribute("role") === "tabpanel" && el.id.endsWith("-panel-new"),
    );
    const setupHeadingFromConnected = findElement(
      dom.container,
      (el) => el.id === "agents-one-line-setup-heading",
    );
    expect(newPanelFromConnected?.hasAttribute("hidden")).toBe(false);
    expect(dom.doc.activeElement).toBe(setupHeadingFromConnected);
    expect(newPanelFromConnected?.contains(dom.doc.activeElement as FakeNode)).toBe(true);
  });

  it("AgentsView moves focus to next active Manage, previous active Manage, or Refresh on revoke and respects async focus safety", async () => {
    const dom = createFocusDomHarness();
    const wallet = makeWalletContext();

    const makeToken = (
      id: string,
      label: string,
      revokedAt: string | null = null,
    ): ScopedTokenSummary => ({
      token_id: id,
      c_address: WALLET_C,
      label,
      scopes: ["read:balances"],
      per_tx_limit_stroops: "250000000",
      daily_limit_stroops: "1000000000",
      daily_spent_or_pending_stroops: "0",
      allowed_recipients: [],
      allowed_contracts: [],
      expires_at: "2027-01-01T00:00:00Z",
      revoked_at: revokedAt,
      created_at: "2026-01-01T00:00:00Z",
    });

    let serverTokens: ScopedTokenSummary[] = [
      makeToken("tok_1", "Alpha"),
      makeToken("tok_2", "Beta"),
      makeToken("tok_3", "Gamma"),
    ];
    let pendingRevokeResolver: (() => void) | null = null;
    let deferNextRevoke = false;

    const adapter = makeAdapter({
      searchParams: new URLSearchParams("tab=connected"),
      api: {
        listTokens: vi.fn(async () => serverTokens.map((t) => ({ ...t }))),
        revokeToken: vi.fn(async (tokenId: string) => {
          if (deferNextRevoke) {
            deferNextRevoke = false;
            await new Promise<void>((resolve) => {
              pendingRevokeResolver = resolve;
            });
          }
          serverTokens = serverTokens.map((t) =>
            t.token_id === tokenId ? { ...t, revoked_at: "2026-12-31T00:00:00Z" } : t,
          );
          return { token_id: tokenId, revoked: true, cancelled_approvals: 0 };
        }),
      },
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <AgentsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const getManageBtn = (tokenId: string) => {
      const row = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === `token-row-${tokenId}`,
      );
      return row
        ? findElement(row, (el) => el.tagName === "BUTTON" && el.textContent.includes("Manage"))
        : null;
    };

    const revokeThroughInspector = async (tokenId: string) => {
      const manageBtn = getManageBtn(tokenId);
      expect(manageBtn).not.toBeNull();
      manageBtn?.focus();
      await act(async () => {
        manageBtn?.dispatchEvent(new FakeEvent("click"));
      });
      const disconnectBtn = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "inspector-disconnect-btn",
      );
      expect(disconnectBtn).not.toBeNull();
      await act(async () => {
        disconnectBtn?.dispatchEvent(new FakeEvent("click"));
      });
      const confirmBtn = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "inspector-confirm-disconnect-btn",
      );
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        confirmBtn?.dispatchEvent(new FakeEvent("click"));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // 1. Revoke first active token (tok_1) -> moves focus to next active Manage (tok_2)
    await revokeThroughInspector("tok_1");
    expect(dom.doc.activeElement).toBe(getManageBtn("tok_2"));

    // 2. Revoke last active token (tok_3) -> moves focus to previous active Manage (tok_2)
    await revokeThroughInspector("tok_3");
    expect(dom.doc.activeElement).toBe(getManageBtn("tok_2"));

    // 3. Revoke sole remaining active token (tok_2) -> moves focus to Refresh button
    await revokeThroughInspector("tok_2");
    const refreshBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Refresh"),
    );
    expect(refreshBtn).not.toBeNull();
    expect(dom.doc.activeElement).toBe(refreshBtn);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);

    // 4. Async race safety: moving focus elsewhere while revoke is in flight does not steal focus
    serverTokens = [makeToken("tok_4", "Delta"), makeToken("tok_5", "Epsilon")];
    await act(async () => {
      refreshBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const tok4Btn = getManageBtn("tok_4");
    const pauseBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Pause wallet"),
    );
    expect(tok4Btn).not.toBeNull();
    expect(pauseBtn).not.toBeNull();

    deferNextRevoke = true;
    await revokeThroughInspector("tok_4");
    // User moves focus to Pause wallet while revoke is still in flight
    pauseBtn?.focus();
    expect(dom.doc.activeElement).toBe(pauseBtn);

    await act(async () => {
      pendingRevokeResolver?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(pauseBtn);
  });

  it("SettingsView moves focus on Disconnect and Disconnect all in Connected websites and respects async focus safety", async () => {
    const dom = createFocusDomHarness();
    const wallet = makeWalletContext();

    let connectedSites: ConnectedSiteRecord[] = [
      {
        origin: "https://alpha.example",
        appName: "Alpha",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
      {
        origin: "https://beta.example",
        appName: "Beta",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
      {
        origin: "https://gamma.example",
        appName: "Gamma",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
    ];
    let pendingDisconnectResolver: (() => void) | null = null;
    let deferNextDisconnect = false;

    const adapter = makeAdapter({
      extension: {
        connectedSites: {
          list: vi.fn(async () => [...connectedSites]),
          disconnect: vi.fn(async (origin: string) => {
            if (deferNextDisconnect) {
              deferNextDisconnect = false;
              await new Promise<void>((resolve) => {
                pendingDisconnectResolver = resolve;
              });
            }
            connectedSites = connectedSites.filter((s) => s.origin !== origin);
            return [...connectedSites];
          }),
          disconnectAll: vi.fn(async () => {
            connectedSites = [];
          }),
        },
      },
    });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SettingsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const getSitesSection = () => findElement(dom.container, (el) => el.id === "connected-sites");
    const getSiteDisconnectBtn = (origin: string) => {
      const section = getSitesSection();
      if (!section) return null;
      const originNode = findElement(
        section,
        (el) => el.tagName === "P" && el.textContent.trim() === origin,
      );
      const row = originNode?.parentNode?.parentNode;
      if (!(row instanceof FakeElement)) return null;
      return findElement(
        row,
        (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Disconnect",
      );
    };
    const getSitesHeading = () => {
      const section = getSitesSection();
      return section
        ? findElement(
            section,
            (el) => el.tagName === "H2" && el.textContent.includes("Connected websites"),
          )
        : null;
    };

    // 1. Disconnect first site (alpha) -> moves focus to next site's Disconnect (beta)
    const alphaBtn = getSiteDisconnectBtn("https://alpha.example");
    expect(alphaBtn).not.toBeNull();
    alphaBtn?.focus();
    await act(async () => {
      alphaBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(getSiteDisconnectBtn("https://beta.example"));

    // 2. Disconnect last site (gamma) -> moves focus to previous site's Disconnect (beta)
    const gammaBtn = getSiteDisconnectBtn("https://gamma.example");
    expect(gammaBtn).not.toBeNull();
    gammaBtn?.focus();
    await act(async () => {
      gammaBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(getSiteDisconnectBtn("https://beta.example"));

    // 3. Disconnect sole remaining site (beta) -> moves focus to Connected websites heading
    const betaBtn = getSiteDisconnectBtn("https://beta.example");
    expect(betaBtn).not.toBeNull();
    betaBtn?.focus();
    await act(async () => {
      betaBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const sitesHeading = getSitesHeading();
    expect(sitesHeading).not.toBeNull();
    expect(sitesHeading?.getAttribute("tabindex")).toBe("-1");
    expect(dom.doc.activeElement).toBe(sitesHeading);
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);

    // 4. Disconnect all -> moves focus to Connected websites heading
    connectedSites = [
      {
        origin: "https://one.example",
        appName: "One",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
      {
        origin: "https://two.example",
        appName: "Two",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
    ];
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SettingsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const disconnectAllBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Disconnect all",
    );
    expect(disconnectAllBtn).not.toBeNull();
    disconnectAllBtn?.focus();
    await act(async () => {
      disconnectAllBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(getSitesHeading());
    expect(dom.doc.activeElement).not.toBe(dom.doc.body);

    // 5. Async race safety: moving focus elsewhere while disconnect is in flight does not steal focus
    connectedSites = [
      {
        origin: "https://race.example",
        appName: "Race",
        cAddress: WALLET_C,
        connectedAt: "2026-01-01T00:00:00Z",
      },
    ];
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <SettingsView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const raceBtn = getSiteDisconnectBtn("https://race.example");
    const lockBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Lock",
    );
    expect(raceBtn).not.toBeNull();
    expect(lockBtn).not.toBeNull();

    deferNextDisconnect = true;
    raceBtn?.focus();
    await act(async () => {
      raceBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });
    lockBtn?.focus();
    expect(dom.doc.activeElement).toBe(lockBtn);

    await act(async () => {
      pendingDisconnectResolver?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.doc.activeElement).toBe(lockBtn);
  });
});
