import React, { StrictMode, act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OnboardingStudio,
  PlatformAdapterProvider,
  SendSignView,
  SettingsView,
  createDefaultPlatformServices,
  useFocusTransition,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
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
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  extension?: PlatformAdapter["extension"];
  searchParams?: URLSearchParams;
}): PlatformAdapter {
  const services = createDefaultPlatformServices({
    api: {
      listDapps: vi.fn(async () => []),
      listTokens: vi.fn(async () => []),
      getPairingSession: vi.fn(),
      approvePairing: vi.fn(),
      rejectPairing: vi.fn(),
    } as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {
      generateMnemonic: vi.fn(async () => VALID_24_WORDS),
      previewIdentity: vi.fn(async () => ({
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
        public_key_sha256_hex: "bb".repeat(32),
      })),
      exportMnemonic: vi.fn(async () => VALID_24_WORDS),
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
      replace: vi.fn(),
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
});
