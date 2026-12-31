import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  KeyRotationModal,
  OnboardingStudio,
  PlatformAdapterProvider,
  RecoveryPhraseModal,
  SettingsView,
  UnlockScreen,
  createDefaultPlatformServices,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "../../index";
import {
  FakeElement,
  FakeEvent,
  findElement,
  findElements,
  setupFakeDom,
  type FakeNode,
} from "../../testing/dom-shim";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const VALID_24_WORDS =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const REPLACEMENT_24_WORDS =
  "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title";
const NEW_PK_HEX = "ab".repeat(1952);
const NEW_PK_SHA256_HEX = "cd".repeat(32);

const activeCleanups: Array<() => void> = [];
let root: Root | null = null;

function makeAdapter(overrides?: {
  cryptoWorker?: Partial<PlatformCryptoWorker>;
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
    } as unknown as PlatformApiClient,
    formatActionableError: (err) => (err instanceof Error ? err.message : String(err)),
    isApiError: (err): err is { message: string; status: number; code?: string } => {
      void err;
      return false;
    },
    cryptoWorker: {
      generateMnemonic: vi.fn(async () => REPLACEMENT_24_WORDS),
      validateMnemonic: vi.fn(async () => true),
      previewIdentity: vi.fn(async () => ({
        c_address: WALLET_C,
        public_key_hex: NEW_PK_HEX,
        public_key_sha256_hex: NEW_PK_SHA256_HEX,
      })),
      exportMnemonic: vi.fn(async () => VALID_24_WORDS),
      rekeyVault: vi.fn(async () => ({
        status: "unlocked" as const,
        identity: {
          c_address: WALLET_C,
          public_key_hex: NEW_PK_HEX,
          public_key_sha256_hex: NEW_PK_SHA256_HEX,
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
      searchParams: new URLSearchParams(),
      fullPath: "/",
      params: {},
      push: vi.fn(),
      replace: vi.fn(),
      Link,
      approvalHref: (id: string) => `/approve/${id}`,
      pairingHref: (id: string) => `/pair/${id}`,
    },
    assets: {
      resolveAssetUrl: (path: string) => path,
      Image,
    },
    services,
  };
}

const MOCK_TX_RESPONSE = {
  tx_hash: "tx-hash-123",
  status: "SUCCESS",
  ledger: 12345,
  fee_stroops: 100,
  stellar_lab_url: "https://lab.stellar.org/tx/tx-hash-123",
};

const MOCK_REKEY_SNAPSHOT = {
  status: "unlocked" as const,
  identity: {
    c_address: WALLET_C,
    public_key_hex: NEW_PK_HEX,
    public_key_sha256_hex: NEW_PK_SHA256_HEX,
    deploy_salt_hex: "00".repeat(32),
  },
  autoLockMinutes: 15,
  wasmVersion: "0.1.0",
};

function makeWalletContext(overrides?: Partial<WalletTestSlices>): WalletTestSlices {
  return {
    status: "unlocked",
    identity: {
      c_address: WALLET_C,
      public_key_hex: "11".repeat(1952),
      public_key_sha256_hex: "22".repeat(32),
      deploy_salt_hex: "00".repeat(32),
    },
    factoryContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    requestTxApproval: vi.fn(async () => MOCK_TX_RESPONSE),
    rekeyVault: vi.fn(async () => MOCK_REKEY_SNAPSHOT),
    wipeVault: vi.fn(async () => {}),
    refreshHealth: vi.fn(async () => null),
    announceNotice: vi.fn(),
    ...overrides,
  };
}

function setInputValue(input: FakeElement, nextValue: string) {
  input.value = nextValue;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) throw new Error("Missing React props on FakeElement");
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { value: string } }) => void }>
  )[reactPropsKey]?.onChange;
  onChange?.({ target: { value: nextValue } });
}

function setCheckboxChecked(input: FakeElement, checked: boolean) {
  input.checked = checked;
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) throw new Error("Missing React props on FakeElement");
  const onChange = (
    input as unknown as Record<string, { onChange?: (e: { target: { checked: boolean } }) => void }>
  )[reactPropsKey]?.onChange;
  onChange?.({ target: { checked } });
}

function findParentForm(el: FakeNode | null): FakeElement | null {
  let cur: FakeNode | null = el;
  while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
    cur = cur.parentNode;
  }
  return cur instanceof FakeElement ? cur : null;
}

afterEach(async () => {
  vi.useRealTimers();
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
});

describe("Modal safety flows & guided key rotation", () => {
  it("RecoveryPhraseModal renders 24 numbered words, privacy warning, CopyButton, and auto-hides on timeout and visibilitychange", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const onClose = vi.fn();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} autoHideSeconds={10} />,
      );
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain(
      "Make sure nobody is looking at your screen or recording.",
    );

    const wordGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-grid",
    );
    const wordItems = wordGrid ? findElements(wordGrid, (el) => el.tagName === "LI") : [];
    expect(wordItems).toHaveLength(24);
    expect(wordItems[0]?.textContent).toContain("1");
    expect(wordItems[0]?.textContent).toContain("abandon");
    expect(wordItems[23]?.textContent).toContain("24");
    expect(wordItems[23]?.textContent).toContain("art");

    const copyBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy"),
    );
    expect(copyBtn).not.toBeNull();

    // Auto-hide after timeout
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-render and test tab visibilitychange auto-hide
    onClose.mockClear();
    await act(async () => {
      root?.render(
        <RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} autoHideSeconds={60} />,
      );
    });
    dom.doc.visibilityState = "hidden";
    await act(async () => {
      dom.doc.dispatchEvent(new FakeEvent("visibilitychange"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("KeyRotationModal guided flow requires backup confirmation, passes SIGNER_ROTATION, and re-keys local vault", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi.fn(async () => MOCK_REKEY_SNAPSHOT);
    const wallet = makeWalletContext({ requestTxApproval, rekeyVault });
    const onClose = vi.fn();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <KeyRotationModal open={true} onClose={onClose} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Guided rotation is the sole default view with no SegmentedControl tabs
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "rotate-tab-guided"),
    ).toBeNull();
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "rotate-tab-advanced"),
    ).toBeNull();
    expect(findElement(dom.container, (el) => el.getAttribute("role") === "tablist")).toBeNull();

    // Default modal copy outside <details> contains no cryptographic protocol jargon
    const rawHexDetails = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "rotate-raw-hex-details",
    );
    expect(rawHexDetails?.tagName).toBe("DETAILS");
    expect(rawHexDetails?.getAttribute("open")).toBeNull();
    const defaultCopy = dom.container.textContent.replace(rawHexDetails?.textContent ?? "", "");
    expect(defaultCopy).not.toMatch(/ML-DSA-65|Smart Account|on-chain|local vault/i);

    const wordGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "guided-rotation-mnemonic-grid",
    );
    const words = wordGrid ? findElements(wordGrid, (el) => el.tagName === "LI") : [];
    expect(words).toHaveLength(24);
    expect(words[0]?.textContent).toContain("legal");

    // Submitting without backup checkbox should show validation error and NOT call requestTxApproval
    const ackCheckbox = findElement(dom.container, (el) => el.id === "rotate-guided-ack");
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(requestTxApproval).not.toHaveBeenCalled();
    expect(dom.container.textContent).toContain("Confirm that you saved your new");

    // Check backup box and submit
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => {
        expect(rekeyVault).toHaveBeenCalledTimes(1);
      });
    });

    expect(requestTxApproval).toHaveBeenCalledTimes(1);
    expect(requestTxApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "rotate_signer",
        riskFlags: ["SIGNER_ROTATION"],
        args: [expect.objectContaining({ type: "scvBytes" })],
      }),
    );
    expect(rekeyVault).toHaveBeenCalledWith(REPLACEMENT_24_WORDS);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("KeyRotationModal preserves replacement phrase and offers retry when local vault rekey fails after on-chain rotation", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi
      .fn()
      .mockRejectedValueOnce(new Error("IndexedDB quota exceeded"))
      .mockResolvedValueOnce(MOCK_REKEY_SNAPSHOT);
    const wallet = makeWalletContext({ requestTxApproval, rekeyVault });

    const onClose = vi.fn();

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <KeyRotationModal open={true} onClose={onClose} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const ackCheckbox = findElement(dom.container, (el) => el.id === "rotate-guided-ack");
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Partial failure state must keep phrase visible and expose plain-language retry button
    const partialAlert = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "rekey-partial-failure-panel",
    );
    expect(partialAlert).not.toBeNull();
    expect(partialAlert?.textContent).toContain(
      "Signing key updated, but this browser could not save it yet",
    );
    expect(partialAlert?.textContent).not.toMatch(/ML-DSA-65|Smart Account|on-chain|local vault/i);
    const retainedGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "rekey-recovery-mnemonic-grid",
    );
    const retainedWords = retainedGrid
      ? findElements(retainedGrid, (el) => el.tagName === "LI")
      : [];
    expect(retainedWords).toHaveLength(24);
    expect(retainedWords[0]?.textContent).toContain("legal");

    // Retry saving in this browser succeeds without re-running signer rotation
    const retryBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Retry saving in this browser"),
    );
    expect(retryBtn).not.toBeNull();
    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestTxApproval).toHaveBeenCalledTimes(1);
    expect(rekeyVault).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("KeyRotationModal raw hex TechDetails disclosure starts collapsed and warns of local lockout before and after rotation", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const wallet = makeWalletContext({ requestTxApproval });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <KeyRotationModal open={true} onClose={vi.fn()} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const rawHexDetails = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "rotate-raw-hex-details",
    );
    expect(rawHexDetails?.tagName).toBe("DETAILS");
    expect(rawHexDetails?.getAttribute("open")).toBeNull();
    const summary = rawHexDetails
      ? findElement(rawHexDetails, (el) => el.tagName === "SUMMARY")
      : null;
    expect(summary?.textContent).toContain("Advanced: rotate to a raw public key");
    await act(async () => {
      rawHexDetails?.setAttribute("open", "");
      summary?.dispatchEvent(new FakeEvent("click"));
    });

    const preWarning = findElement(
      rawHexDetails!,
      (el) => el.getAttribute("data-testid") === "rotate-raw-hex-warning",
    );
    expect(preWarning).not.toBeNull();
    expect(preWarning?.textContent).toContain("immediately stop signing");
    expect(rawHexDetails?.textContent).toContain("1,952-byte ML-DSA-65 public key hex");

    const hexInput = findElement(rawHexDetails!, (el) => el.id === "rotate-pk-hex");
    const ackInput = findElement(rawHexDetails!, (el) => el.id === "rotate-ack");
    const form = findParentForm(hexInput);
    await act(async () => {
      setInputValue(hexInput!, NEW_PK_HEX);
      setCheckboxChecked(ackInput!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestTxApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "rotate_signer",
        riskFlags: ["SIGNER_ROTATION"],
        args: [expect.objectContaining({ type: "scvBytes" })],
      }),
    );

    const postWarning = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "raw-hex-lockout-notice",
    );
    expect(postWarning).not.toBeNull();
    expect(postWarning?.textContent).toContain("can no longer sign");
    expect(postWarning?.textContent).not.toMatch(/ML-DSA-65|Smart Account|on-chain|local vault/i);
  });

  it("UnlockScreen reset confirmation modal warns of permanent fund loss, focuses Cancel, and requires checkbox before wipeVault", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    const wipeVault = vi.fn(async () => {});
    const wallet = makeWalletContext({ status: "locked", wipeVault });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <UnlockScreen />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const resetTrigger = findElement(
      dom.container,
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent.includes("Forgot password? Reset wallet on this device"),
    );
    await act(async () => {
      resetTrigger?.dispatchEvent(new FakeEvent("click"));
    });

    const modal = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "unlock-reset-modal",
    );
    expect(modal?.tagName).toBe("DIALOG");
    expect(modal?.getAttribute("role")).toBeNull();
    expect(modal?.getAttribute("aria-modal")).toBeNull();
    expect(modal?.textContent).toContain(
      "Without your 24-word recovery phrase, your funds will be permanently lost.",
    );
    // UnlockScreen is locked, so it must NOT render the "View recovery phrase" shortcut
    const viewRecoveryShortcut = findElement(
      modal!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("View recovery phrase"),
    );
    expect(viewRecoveryShortcut).toBeNull();

    const cancelBtn = findElement(
      modal!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    expect(dom.doc.activeElement).toBe(cancelBtn);

    // Submitting without checkbox blocks wipeVault and focuses checkbox
    const ackCheckbox = findElement(modal!, (el) => el.id === "unlock-reset-ack");
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(wipeVault).not.toHaveBeenCalled();
    expect(dom.doc.activeElement).toBe(ackCheckbox);

    // Checking the box and submitting calls wipeVault
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(wipeVault).toHaveBeenCalledTimes(1);
  });

  it("SettingsView Remove wallet opens shared ResetWalletModal, validates checkbox, resets state on close, and locks controls while wiping", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    let resolveWipe: (() => void) | null = null;
    const wipeVault = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWipe = resolve;
        }),
    );
    const wallet = makeWalletContext({ status: "unlocked", wipeVault });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <SettingsView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const removeBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove wallet"),
    );
    expect(removeBtn).not.toBeNull();
    removeBtn?.focus();
    await act(async () => {
      removeBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const modal = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "settings-reset-modal",
    );
    expect(modal?.tagName).toBe("DIALOG");
    expect(modal?.getAttribute("role")).toBeNull();
    expect(modal?.getAttribute("aria-modal")).toBeNull();
    expect(modal?.getAttribute("closedby")).toBe("any");
    expect(modal?.textContent).toContain(
      "Without your 24-word recovery phrase, your funds will be permanently lost.",
    );

    const cancelBtn = findElement(
      modal!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    expect(dom.doc.activeElement).toBe(cancelBtn);

    // Submitting without checkbox blocks wipeVault, renders alert, and focuses checkbox
    const ackCheckbox = findElement(
      modal!,
      (el) => el.tagName === "INPUT" && el.getAttribute("type") === "checkbox",
    );
    expect(ackCheckbox).not.toBeNull();
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
    });
    expect(wipeVault).not.toHaveBeenCalled();
    expect(dom.doc.activeElement).toBe(ackCheckbox);
    const alertBanner = findElement(modal!, (el) => el.getAttribute("role") === "alert");
    expect(alertBanner?.textContent).toContain("24-word recovery phrase");

    // Check box, then close modal via Cancel -> returns focus to Remove wallet
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      cancelBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "settings-reset-modal"),
    ).toBeNull();
    expect(dom.doc.activeElement).toBe(removeBtn);

    // Reopening resets checkbox and error state
    await act(async () => {
      removeBtn?.dispatchEvent(new FakeEvent("click"));
    });
    const reopenedModal = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "settings-reset-modal",
    );
    const reopenedCheckbox = findElement(
      reopenedModal!,
      (el) => el.tagName === "INPUT" && el.getAttribute("type") === "checkbox",
    );
    expect(reopenedCheckbox?.checked).toBe(false);
    const reopenedAlert = findElement(reopenedModal!, (el) => el.getAttribute("role") === "alert");
    expect(reopenedAlert?.textContent.trim()).toBe("");

    // Check box and submit -> controls disabled and cancel blocked while wipeVault is pending
    await act(async () => {
      setCheckboxChecked(reopenedCheckbox!, true);
    });
    const reopenedForm = findParentForm(reopenedCheckbox);
    await act(async () => {
      reopenedForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });
    expect(wipeVault).toHaveBeenCalledTimes(1);
    expect(reopenedModal?.getAttribute("closedby")).toBe("none");

    const busyConfirmBtn = findElement(
      reopenedModal!,
      (el) => el.getAttribute("data-testid") === "confirm-wipe-vault-btn",
    );
    const busyCancelBtn = findElement(
      reopenedModal!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Cancel",
    );
    const busyViewRecoveryBtn = findElement(
      reopenedModal!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("View recovery phrase"),
    );
    const busyCloseBtn = findElement(
      reopenedModal!,
      (el) => el.tagName === "BUTTON" && Boolean(el.getAttribute("aria-label")?.includes("Close")),
    );
    expect(busyConfirmBtn?.hasAttribute("disabled")).toBe(true);
    expect(busyCancelBtn?.hasAttribute("disabled")).toBe(true);
    expect(busyViewRecoveryBtn?.hasAttribute("disabled")).toBe(true);
    expect(busyCloseBtn?.hasAttribute("disabled")).toBe(true);

    // Native cancel event (Esc) is prevented while busy
    const cancelEvent = new FakeEvent("cancel");
    await act(async () => {
      reopenedModal?.dispatchEvent(cancelEvent);
    });
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "settings-reset-modal"),
    ).not.toBeNull();

    // Resolving wipeVault closes the modal
    await act(async () => {
      resolveWipe?.();
      await Promise.resolve();
    });
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "settings-reset-modal"),
    ).toBeNull();
  });

  it("SettingsView ResetWalletModal 'View recovery phrase' shortcut closes modal, scrolls to heading, and focuses password input", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const adapter = makeAdapter();
    const wallet = makeWalletContext({ status: "unlocked" });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <SettingsView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const heading = findElement(
      dom.container,
      (el) => el.id === "settings-recovery-phrase-heading",
    );
    expect(heading).not.toBeNull();
    const scrollIntoView = vi.fn();
    (heading as unknown as { scrollIntoView: typeof scrollIntoView }).scrollIntoView =
      scrollIntoView;

    const removeBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Remove wallet"),
    );
    removeBtn?.focus();
    await act(async () => {
      removeBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const modal = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "settings-reset-modal",
    );
    const viewRecoveryBtn = findElement(
      modal!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("View recovery phrase"),
    );
    expect(viewRecoveryBtn).not.toBeNull();

    await act(async () => {
      viewRecoveryBtn?.dispatchEvent(new FakeEvent("click"));
    });

    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "settings-reset-modal"),
    ).toBeNull();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const revealInput = findElement(dom.container, (el) => el.id === "reveal-passphrase");
    expect(revealInput).not.toBeNull();
    expect(dom.doc.activeElement).toBe(revealInput);
  });

  it("OnboardingStudio validates 24-word phrase via validateMnemonic on step 2 even when factoryContractId is null", async () => {
    const dom = setupFakeDom();
    activeCleanups.push(dom.cleanup);
    const validateMnemonic = vi
      .fn()
      .mockRejectedValueOnce(new Error("Invalid BIP-39 mnemonic checksum"))
      .mockResolvedValueOnce(true);
    const adapter = makeAdapter({ cryptoWorker: { validateMnemonic } });
    const wallet = makeWalletContext({ status: "no_vault", factoryContractId: null });

    root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root?.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <OnboardingStudio />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
    });

    const importBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-import-btn",
    );
    await act(async () => {
      importBtn?.dispatchEvent(new FakeEvent("click"));
    });

    const textarea = findElement(dom.container, (el) => el.id === "restore-mnemonic-input");
    const form = findParentForm(textarea);
    const invalid24 = Array(24).fill("abandon").join(" ");
    await act(async () => {
      setInputValue(textarea!, invalid24);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(validateMnemonic).toHaveBeenCalledWith(invalid24);
    expect(findElement(dom.container, (el) => el.tagName === "H1")?.textContent).toContain(
      "Import your wallet",
    );
    expect(dom.doc.activeElement).toBe(textarea);

    // Valid phrase advances to step 3 even when factoryContractId is null
    await act(async () => {
      setInputValue(textarea!, VALID_24_WORDS);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(validateMnemonic).toHaveBeenCalledWith(VALID_24_WORDS);
    expect(findElement(dom.container, (el) => el.tagName === "H1")?.textContent).toContain(
      "Create a password for this device",
    );
  });
});
