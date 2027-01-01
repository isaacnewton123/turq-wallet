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
  type PlatformCryptoWorker,
} from "../../index";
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
import { createMockPlatformAdapter, makeIdentity } from "../../testing/platform-adapter";
import {
  WalletTestProvider,
  createWalletTestSlices,
  type WalletTestSlices,
} from "../../testing/wallet-test-provider";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const VALID_24_WORDS =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const REPLACEMENT_24_WORDS =
  "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title";
const NEW_PK_HEX = "ab".repeat(1952);
const NEW_PK_SHA256_HEX = "cd".repeat(32);

let env: FakeDomMountEnv<Root> | null = null;

function mountDom(): FakeDomMountEnv<Root> {
  env = createFakeDomMount({ createRoot, act });
  return env;
}

function createModalAdapter(cryptoWorkerOverrides?: Partial<PlatformCryptoWorker>) {
  return createMockPlatformAdapter({
    services: {
      cryptoWorker: {
        generateMnemonic: vi.fn(async () => REPLACEMENT_24_WORDS),
        validateMnemonic: vi.fn(async () => true),
        previewIdentity: vi.fn(async () =>
          makeIdentity(WALLET_C, {
            public_key_hex: NEW_PK_HEX,
            public_key_sha256_hex: NEW_PK_SHA256_HEX,
            deploy_salt_hex: "00".repeat(32),
          }),
        ),
        exportMnemonic: vi.fn(async () => VALID_24_WORDS),
        ...cryptoWorkerOverrides,
      },
    },
  });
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

const BASE_WALLET_OVERRIDES: WalletTestSlices = {
  identity: makeIdentity(WALLET_C, {
    public_key_hex: "11".repeat(1952),
    public_key_sha256_hex: "22".repeat(32),
    deploy_salt_hex: "00".repeat(32),
  }),
  factoryContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
};

function findParentForm(el: FakeNode | null): FakeElement | null {
  let cur: FakeNode | null = el;
  while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
    cur = cur.parentNode;
  }
  return cur instanceof FakeElement ? cur : null;
}

afterEach(async () => {
  vi.useRealTimers();
  if (env) {
    await env.cleanup();
    env = null;
  }
});

describe("Modal safety flows & guided key rotation", () => {
  it("RecoveryPhraseModal renders 24 numbered words, privacy warning, CopyButton, and auto-hides on timeout and visibilitychange", async () => {
    vi.useFakeTimers();
    const dom = mountDom();
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(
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
      dom.root.render(
        <RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} autoHideSeconds={60} />,
      );
    });
    dom.doc.visibilityState = "hidden";
    await act(async () => {
      dom.doc.dispatchEvent(new FakeEvent("visibilitychange"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("RecoveryPhraseModal announces 20-second pre-expiry warning once inside dialog without moving focus", async () => {
    vi.useFakeTimers();
    const dom = mountDom();
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(<RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} />);
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    const countdown = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
    );
    const statusRegion = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-timer-status",
    );

    expect(countdown).not.toBeNull();
    expect(countdown?.getAttribute("aria-live")).toBeNull();
    expect(countdown?.getAttribute("data-warning")).toBe("false");
    expect(countdown?.textContent).toContain("Auto-hides in 60s");

    expect(statusRegion).not.toBeNull();
    expect(statusRegion?.getAttribute("role")).toBe("status");
    expect(statusRegion?.getAttribute("aria-live")).toBe("polite");
    expect(statusRegion?.textContent).toBe("");

    const initialFocused = dom.doc.activeElement;

    // 39s elapsed -> 21s remaining: no warning yet
    await act(async () => {
      vi.advanceTimersByTime(39_000);
    });
    expect(countdown?.textContent).toContain("Auto-hides in 21s");
    expect(countdown?.getAttribute("data-warning")).toBe("false");
    expect(statusRegion?.textContent).toBe("");

    // 40s elapsed -> 20s remaining: warning highlights and announces once without moving focus
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(countdown?.textContent).toContain("Auto-hides in 20s");
    expect(countdown?.getAttribute("data-warning")).toBe("true");
    expect(statusRegion?.textContent).toContain("20 seconds");
    expect(dom.doc.activeElement).toBe(initialFocused);

    // Subsequent ticks (19s..15s) do not re-announce per second
    const warningTextAt20s = statusRegion?.textContent;
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(countdown?.textContent).toContain("Auto-hides in 15s");
    expect(countdown?.getAttribute("data-warning")).toBe("true");
    expect(statusRegion?.textContent).toBe(warningTextAt20s);
    expect(onClose).not.toHaveBeenCalled();

    // Short duration uses Math.min(20, Math.floor(autoHideSeconds / 2)) -> 5s for 10s timer
    await act(async () => {
      dom.root.render(
        <RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} autoHideSeconds={10} />,
      );
    });
    expect(statusRegion?.textContent).toBe("");
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(countdown?.textContent).toContain("Auto-hides in 5s");
    expect(countdown?.getAttribute("data-warning")).toBe("true");
    expect(statusRegion?.textContent).toContain("5 seconds");
  });

  it("RecoveryPhraseModal supports 10 consecutive +60s extensions and resets the 20s warning threshold", async () => {
    vi.useFakeTimers();
    const dom = mountDom();
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(<RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} />);
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    const countdown = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
    );
    const extendBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-extend-btn",
    );
    const statusRegion = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-timer-status",
    );
    expect(extendBtn).not.toBeNull();
    expect(extendBtn?.textContent).toContain("Extend +60s");

    // Advance to 20s warning first
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    expect(countdown?.getAttribute("data-warning")).toBe("true");
    expect(statusRegion?.textContent).toContain("20 seconds");

    // Click Extend +60s 10 times consecutively (20 + 600 = 620s)
    extendBtn?.focus();
    for (let i = 1; i <= 10; i += 1) {
      await act(async () => {
        extendBtn?.dispatchEvent(new FakeEvent("click"));
      });
      const expectedSeconds = 20 + i * 60;
      expect(countdown?.textContent).toContain(`Auto-hides in ${expectedSeconds}s`);
      expect(countdown?.getAttribute("data-warning")).toBe("false");
      expect(statusRegion?.textContent).toContain(`${expectedSeconds} seconds remaining`);
      expect(dom.doc.activeElement).toBe(extendBtn);
    }

    // Counting back down to 20s triggers the warning again (600s elapsed -> 20s left)
    await act(async () => {
      vi.advanceTimersByTime(600_000);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(countdown?.textContent).toContain("Auto-hides in 20s");
    expect(countdown?.getAttribute("data-warning")).toBe("true");
    expect(statusRegion?.textContent).toContain("20 seconds");
  });

  it("RecoveryPhraseModal pauses and resumes the countdown and still closes on visibilitychange while paused", async () => {
    vi.useFakeTimers();
    const dom = mountDom();
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(<RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} />);
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    const countdown = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
    );
    const pauseBtn = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-pause-btn",
    );
    const statusRegion = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-timer-status",
    );
    expect(pauseBtn).not.toBeNull();
    expect(pauseBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(pauseBtn?.textContent).toContain("Pause timer");

    // Advance 15s -> 45s left, then pause
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    pauseBtn?.focus();
    await act(async () => {
      pauseBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(pauseBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(pauseBtn?.textContent).toContain("Pause timer");
    expect(countdown?.textContent).toContain("Auto-hide paused (45s left)");
    expect(statusRegion?.textContent).toContain("paused with 45 seconds remaining");
    expect(dom.doc.activeElement).toBe(pauseBtn);

    // Advance well past original 60s timeout while paused -> still open at 45s
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(countdown?.textContent).toContain("Auto-hide paused (45s left)");

    // Resume timer -> continues from 45s
    await act(async () => {
      pauseBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(pauseBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(pauseBtn?.textContent).toContain("Pause timer");
    expect(countdown?.textContent).toContain("Auto-hides in 45s");
    expect(statusRegion?.textContent).toContain("resumed with 45 seconds remaining");

    // Pause again and verify tab visibilitychange still closes immediately
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(countdown?.textContent).toContain("Auto-hides in 40s");
    await act(async () => {
      pauseBtn?.dispatchEvent(new FakeEvent("click"));
    });
    expect(pauseBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(pauseBtn?.textContent).toContain("Pause timer");

    dom.doc.visibilityState = "hidden";
    await act(async () => {
      dom.doc.dispatchEvent(new FakeEvent("visibilitychange"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("RecoveryPhraseModal treats autoHideSeconds={0} as timer disabled while keeping visibilitychange auto-hide", async () => {
    vi.useFakeTimers();
    const dom = mountDom();
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(
        <RecoveryPhraseModal mnemonic={VALID_24_WORDS} onClose={onClose} autoHideSeconds={0} />,
      );
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    const countdown = findElement(
      dialog!,
      (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(countdown?.textContent).toContain("Auto-hide off");
    expect(
      findElement(dialog!, (el) => el.getAttribute("data-testid") === "recovery-phrase-extend-btn"),
    ).toBeNull();
    expect(
      findElement(dialog!, (el) => el.getAttribute("data-testid") === "recovery-phrase-pause-btn"),
    ).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(300_000);
    });
    expect(onClose).not.toHaveBeenCalled();

    dom.doc.visibilityState = "hidden";
    await act(async () => {
      dom.doc.dispatchEvent(new FakeEvent("visibilitychange"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("KeyRotationModal guided flow requires backup confirmation, passes SIGNER_ROTATION, and re-keys local vault", async () => {
    const dom = mountDom();
    const adapter = createModalAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi.fn(async () => MOCK_REKEY_SNAPSHOT);
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      requestTxApproval,
      rekeyVault,
    });
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(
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
    const dom = mountDom();
    const adapter = createModalAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi
      .fn()
      .mockRejectedValueOnce(new Error("IndexedDB quota exceeded"))
      .mockResolvedValueOnce(MOCK_REKEY_SNAPSHOT);
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      requestTxApproval,
      rekeyVault,
    });

    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(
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
    const dom = mountDom();
    const adapter = createModalAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const wallet = createWalletTestSlices({ ...BASE_WALLET_OVERRIDES, requestTxApproval });

    await act(async () => {
      dom.root.render(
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

    const dialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "key-rotation-modal",
    );
    expect(dialog?.getAttribute("closedby")).toBe("any");
    const doneBtn = findElement(
      postWarning!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Done",
    );
    expect(dom.doc.activeElement).toBe(doneBtn);
  });

  it("KeyRotationModal locks dismissal during submission and rekeyError, requires confirmation before closing partial failure, and resets ack on retry", async () => {
    const dom = mountDom();
    let resolvePreview: ((identity: ReturnType<typeof makeIdentity>) => void) | null = null;
    const previewIdentity = vi.fn(
      () =>
        new Promise<ReturnType<typeof makeIdentity>>((resolve) => {
          resolvePreview = resolve;
        }),
    );
    const adapter = createModalAdapter({ previewIdentity });
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi
      .fn()
      .mockRejectedValueOnce(new Error("IndexedDB quota exceeded"))
      .mockRejectedValueOnce(new Error("Browser storage still full"));
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      requestTxApproval,
      rekeyVault,
    });
    const onClose = vi.fn();

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <KeyRotationModal open={true} onClose={onClose} />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const dialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "key-rotation-modal",
    );
    expect(dialog?.getAttribute("closedby")).toBe("any");

    const ackCheckbox = findElement(dom.container, (el) => el.id === "rotate-guided-ack");
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
    });

    // While submitting, native dismissal is blocked (closedby="none" and cancel is prevented)
    expect(dialog?.getAttribute("closedby")).toBe("none");
    const submittingCancel = new FakeEvent("cancel");
    await act(async () => {
      dialog?.dispatchEvent(submittingCancel);
    });
    expect(submittingCancel.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Finish preview -> approval -> first rekeyVault failure -> rekeyError panel
    await act(async () => {
      resolvePreview?.(
        makeIdentity(WALLET_C, {
          public_key_hex: NEW_PK_HEX,
          public_key_sha256_hex: NEW_PK_SHA256_HEX,
          deploy_salt_hex: "00".repeat(32),
        }),
      );
      await vi.waitFor(() => {
        expect(rekeyVault).toHaveBeenCalledTimes(1);
      });
      await Promise.resolve();
    });

    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "rekey-partial-failure-panel",
      ),
    ).not.toBeNull();

    const rekeyDialog = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "key-rotation-modal",
    );
    expect(rekeyDialog?.getAttribute("closedby")).toBe("none");
    expect(dom.doc.activeElement).toBe(rekeyDialog);

    const rekeyCancel = new FakeEvent("cancel");
    await act(async () => {
      rekeyDialog?.dispatchEvent(rekeyCancel);
    });
    expect(rekeyCancel.defaultPrevented).toBe(true);

    // Header close button and panel Close button are both disabled until rekeyCloseAck is checked
    const headerCloseBtn = findElement(
      rekeyDialog!,
      (el) => el.getAttribute("aria-label") === "Close key rotation modal",
    );
    const panelCloseBtn = findElement(
      rekeyDialog!,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Close",
    );
    const rekeyAckCheckbox = findElement(rekeyDialog!, (el) => el.id === "rotate-rekey-close-ack");
    expect(headerCloseBtn?.hasAttribute("disabled")).toBe(true);
    expect(panelCloseBtn?.hasAttribute("disabled")).toBe(true);
    expect(rekeyAckCheckbox).not.toBeNull();
    expect(rekeyAckCheckbox?.checked).toBe(false);

    // Checking the box enables closing, but retrying and failing again resets the checkbox
    await act(async () => {
      setCheckboxChecked(rekeyAckCheckbox!, true);
    });
    expect(headerCloseBtn?.hasAttribute("disabled")).toBe(false);
    expect(panelCloseBtn?.hasAttribute("disabled")).toBe(false);

    const retryBtn = findElement(
      rekeyDialog!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Retry saving in this browser"),
    );
    await act(async () => {
      retryBtn?.dispatchEvent(new FakeEvent("click"));
      await vi.waitFor(() => {
        expect(rekeyVault).toHaveBeenCalledTimes(2);
      });
    });

    const rekeyAckAfterRetry = findElement(
      dom.container,
      (el) => el.id === "rotate-rekey-close-ack",
    );
    const panelCloseAfterRetry = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.trim() === "Close",
    );
    const headerCloseAfterRetry = findElement(
      dom.container,
      (el) => el.getAttribute("aria-label") === "Close key rotation modal",
    );
    expect(rekeyAckAfterRetry?.checked).toBe(false);
    expect(panelCloseAfterRetry?.hasAttribute("disabled")).toBe(true);
    expect(headerCloseAfterRetry?.hasAttribute("disabled")).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Confirming backup now enables Close and closes the modal
    await act(async () => {
      setCheckboxChecked(rekeyAckAfterRetry!, true);
    });
    expect(panelCloseAfterRetry?.hasAttribute("disabled")).toBe(false);
    expect(headerCloseAfterRetry?.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      panelCloseAfterRetry?.dispatchEvent(new FakeEvent("click"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("KeyRotationModal catches advanced raw-hex rotation errors and displays them in an alert banner", async () => {
    const dom = mountDom();
    const adapter = createModalAdapter();
    const requestTxApproval = vi
      .fn()
      .mockRejectedValueOnce(new Error("Relayer simulation failed"))
      .mockResolvedValueOnce(MOCK_TX_RESPONSE);
    const wallet = createWalletTestSlices({ ...BASE_WALLET_OVERRIDES, requestTxApproval });

    await act(async () => {
      dom.root.render(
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
    const hexInput = findElement(rawHexDetails!, (el) => el.id === "rotate-pk-hex");
    const ackInput = findElement(rawHexDetails!, (el) => el.id === "rotate-ack");
    const form = findParentForm(hexInput);

    await act(async () => {
      setInputValue(hexInput!, NEW_PK_HEX);
      setCheckboxChecked(ackInput!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => {
        expect(requestTxApproval).toHaveBeenCalledTimes(1);
      });
    });

    const alertBanners = findElements(rawHexDetails!, (el) => el.getAttribute("role") === "alert");
    expect(
      alertBanners.some((banner) => banner.textContent.includes("Relayer simulation failed")),
    ).toBe(true);
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "raw-hex-lockout-notice",
      ),
    ).toBeNull();

    // Resubmitting clears the previous error and completes rotation
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => {
        expect(requestTxApproval).toHaveBeenCalledTimes(2);
      });
    });
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "raw-hex-lockout-notice",
      ),
    ).not.toBeNull();
  });

  it("UnlockScreen reset confirmation modal warns of permanent fund loss, focuses Cancel, and requires checkbox before wipeVault", async () => {
    const dom = mountDom();
    const adapter = createModalAdapter();
    const wipeVault = vi.fn(async () => {});
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      status: "locked",
      wipeVault,
    });

    await act(async () => {
      dom.root.render(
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
    const dom = mountDom();
    const adapter = createModalAdapter();
    let resolveWipe: (() => void) | null = null;
    const wipeVault = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWipe = resolve;
        }),
    );
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      status: "unlocked",
      wipeVault,
    });

    await act(async () => {
      dom.root.render(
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
    const dom = mountDom();
    const adapter = createModalAdapter();
    const wallet = createWalletTestSlices({ ...BASE_WALLET_OVERRIDES, status: "unlocked" });

    await act(async () => {
      dom.root.render(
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
    const dom = mountDom();
    const validateMnemonic = vi
      .fn()
      .mockRejectedValueOnce(new Error("Invalid BIP-39 mnemonic checksum"))
      .mockResolvedValueOnce(true);
    const adapter = createModalAdapter({ validateMnemonic });
    const wallet = createWalletTestSlices({
      ...BASE_WALLET_OVERRIDES,
      status: "no_vault",
      factoryContractId: null,
    });

    await act(async () => {
      dom.root.render(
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
