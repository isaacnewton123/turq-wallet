import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KeyRotationModal,
  OnboardingStudio,
  PlatformAdapterProvider,
  RecoveryPhraseGrid,
  RecoveryPhraseModal,
  type PlatformAdapter,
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
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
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
const PADDED_24_WORDS = `  \n  ${VALID_24_WORDS.replaceAll(" ", "   ")}\t\n  `;
const NEW_PK_HEX = "ab".repeat(1952);
const NEW_PK_SHA256_HEX = "cd".repeat(32);

const COPY_ERROR_MESSAGE =
  "Could not copy recovery phrase. Write down or select the words manually.";

const MOCK_TX_RESPONSE = {
  tx_hash: "tx-hash-123",
  status: "SUCCESS",
  ledger: 12345,
  fee_stroops: 100,
  stellar_lab_url: "https://lab.stellar.org/tx/tx-hash-123",
};

function makeAdapter(cryptoWorkerOverrides?: Partial<PlatformCryptoWorker>): PlatformAdapter {
  return createMockPlatformAdapter({
    services: {
      cryptoWorker: {
        generateMnemonic: vi.fn(async () => REPLACEMENT_24_WORDS),
        validateMnemonic: vi.fn(async () => true),
        previewIdentity: vi.fn(async () => ({
          c_address: WALLET_C,
          public_key_hex: NEW_PK_HEX,
          public_key_sha256_hex: NEW_PK_SHA256_HEX,
          deploy_salt_hex: "00".repeat(32),
        })),
        exportMnemonic: vi.fn(async () => VALID_24_WORDS),
        ...cryptoWorkerOverrides,
      },
    },
  });
}

function findParentForm(el: FakeNode | null): FakeElement | null {
  let cur: FakeNode | null = el;
  while (cur && !(cur instanceof FakeElement && cur.tagName === "FORM")) {
    cur = cur.parentNode;
  }
  return cur instanceof FakeElement ? cur : null;
}

function findCopyStatusRegion(rootEl: FakeElement): FakeElement | null {
  return findElement(
    rootEl,
    (el) =>
      el.tagName === "SPAN" &&
      el.getAttribute("role") === "status" &&
      el.getAttribute("aria-live") === "polite" &&
      el.getAttribute("aria-atomic") === "true",
  );
}

describe("RecoveryPhraseGrid and unified backup copy wiring", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    dom = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await dom.cleanup();
    vi.unstubAllGlobals();
  });

  async function assertCopySuccessAndFailure(params: {
    buttonLabel: string;
    expectedCopiedNotice: string;
    expectedCopiedText: string;
    announceNotice: ReturnType<typeof vi.fn>;
    writeText: ReturnType<typeof vi.fn>;
  }) {
    const copyButton = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes(params.buttonLabel),
    );
    expect(copyButton).not.toBeNull();

    const liveStatus = findCopyStatusRegion(dom.container);
    expect(liveStatus).not.toBeNull();
    expect(liveStatus?.textContent).toBe("");

    // First click succeeds
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });

    expect(params.writeText).toHaveBeenCalledWith(params.expectedCopiedText);
    expect(copyButton!.getAttribute("data-copy-status")).toBe("copied");
    expect(copyButton!.textContent).toContain("Copied");
    expect(liveStatus!.textContent.trim()).toBe(params.expectedCopiedNotice);
    expect(params.announceNotice).toHaveBeenCalledWith("success", params.expectedCopiedNotice, {
      durationMs: 2400,
    });

    // Second click fails
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });

    expect(copyButton!.getAttribute("data-copy-status")).toBe("error");
    expect(copyButton!.textContent).toContain("Copy failed");
    expect(copyButton!.className).toContain("text-danger");
    expect(liveStatus!.textContent.trim()).toBe(COPY_ERROR_MESSAGE);
    expect(params.announceNotice).toHaveBeenLastCalledWith("error", COPY_ERROR_MESSAGE);
  }

  it("normalizes whitespace, supports viewport and container responsive modes, and handles loading state", async () => {
    await act(async () => {
      dom.root.render(
        <RecoveryPhraseGrid
          mnemonic={PADDED_24_WORDS}
          testId="custom-grid"
          responsiveMode="container"
        />,
      );
    });

    const containerGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "custom-grid",
    );
    expect(containerGrid?.tagName).toBe("OL");
    expect(containerGrid?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]",
    );
    expect(containerGrid?.className).not.toContain("@md/wallet:grid-cols-4");

    const items = findElements(containerGrid!, (el) => el.tagName === "LI");
    expect(items.length).toBe(24);
    expect(items[0]?.getAttribute("translate")).toBe("no");
    expect(items[0]?.className).toContain("@sm/wallet:px-2.5");
    expect(items[0]?.textContent).toContain("1.");
    expect(items[0]?.textContent).toContain("abandon");
    expect(items[23]?.textContent).toContain("24.");
    expect(items[23]?.textContent).toContain("art");

    const itemSpans = findElements(items[0]!, (el) => el.tagName === "SPAN");
    const indexSpan = itemSpans[0];
    const wordSpan = itemSpans[1];
    expect(indexSpan?.getAttribute("aria-hidden")).toBe("true");
    expect(indexSpan?.className).toContain("@sm/wallet:text-caption");
    expect(wordSpan?.className).toContain("min-w-0");
    expect(wordSpan?.className).toContain("whitespace-normal");
    expect(wordSpan?.className).toContain("break-words");
    expect(wordSpan?.className).toContain("font-medium");
    expect(wordSpan?.className).toContain("text-ink");
    expect(wordSpan?.className).not.toContain("truncate");

    // Empty / whitespace-only mnemonic renders 0 items and disables CopyButton
    await act(async () => {
      dom.root.render(
        <RecoveryPhraseGrid mnemonic={"   \n\t  "} testId="empty-grid" responsiveMode="viewport" />,
      );
    });
    const viewportGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "empty-grid",
    );
    expect(viewportGrid?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]",
    );
    expect(viewportGrid?.className).not.toContain("md:grid-cols-4");
    expect(findElements(viewportGrid!, (el) => el.tagName === "LI").length).toBe(0);
    const emptyCopyBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy phrase"),
    );
    expect(emptyCopyBtn?.hasAttribute("disabled")).toBe(true);
    expect(emptyCopyBtn?.className).toContain("disabled:opacity-50");

    // Dialog responsive mode keeps @sm/dialog item classes while using the intrinsic auto-fit grid
    await act(async () => {
      dom.root.render(
        <RecoveryPhraseGrid
          mnemonic={PADDED_24_WORDS}
          testId="dialog-grid"
          responsiveMode="dialog"
        />,
      );
    });
    const dialogGrid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "dialog-grid",
    );
    expect(dialogGrid?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]",
    );
    expect(dialogGrid?.className).not.toContain("@sm/dialog:grid-cols-3");
    expect(dialogGrid?.className).not.toContain("@md/dialog:grid-cols-4");
    const dialogItems = findElements(dialogGrid!, (el) => el.tagName === "LI");
    expect(dialogItems).toHaveLength(24);
    expect(dialogItems[0]?.className).toContain("@sm/dialog:px-2.5");
    expect(findElements(dialogItems[0]!, (el) => el.tagName === "SPAN")[0]?.className).toContain(
      "@sm/dialog:text-caption",
    );
    const dialogCopyBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy phrase"),
    );
    expect(dialogCopyBtn?.hasAttribute("disabled")).toBe(false);
    expect(dialogCopyBtn?.className).toContain("disabled:opacity-50");

    // Loading state replaces grid with message while keeping action slots and disabling CopyButton
    await act(async () => {
      dom.root.render(
        <RecoveryPhraseGrid
          mnemonic={VALID_24_WORDS}
          testId="loading-grid"
          loading={true}
          loadingMessage="Generating words…"
          leadingActions={<span data-testid="lead-slot">Lead</span>}
          trailingActions={<button type="button">New phrase</button>}
        />,
      );
    });
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "loading-grid"),
    ).toBeNull();
    expect(dom.container.textContent).toContain("Generating words…");
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "lead-slot"),
    ).not.toBeNull();
    expect(dom.container.textContent).toContain("New phrase");
    const loadingCopyBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy phrase"),
    );
    expect(loadingCopyBtn?.hasAttribute("disabled")).toBe(true);
  });

  it("wires clipboard error handling and liveStatus in RecoveryPhraseModal", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();

    await act(async () => {
      dom.root.render(
        <RecoveryPhraseModal
          mnemonic={VALID_24_WORDS}
          onClose={vi.fn()}
          announceNotice={announceNotice}
          autoHideSeconds={60}
        />,
      );
    });

    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "recovery-phrase-grid"),
    ).not.toBeNull();
    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "recovery-phrase-countdown",
      ),
    ).not.toBeNull();

    await assertCopySuccessAndFailure({
      buttonLabel: "Copy phrase",
      expectedCopiedNotice: "Recovery phrase copied.",
      expectedCopiedText: VALID_24_WORDS,
      announceNotice,
      writeText,
    });
  });

  it("wires clipboard error handling and liveStatus in KeyRotationModal guided rotation branch", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();
    const adapter = makeAdapter();
    const wallet = createWalletTestSlices({ announceNotice });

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

    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "guided-rotation-mnemonic-grid",
      ),
    ).not.toBeNull();

    await assertCopySuccessAndFailure({
      buttonLabel: "Copy phrase",
      expectedCopiedNotice: "Replacement recovery phrase copied.",
      expectedCopiedText: REPLACEMENT_24_WORDS,
      announceNotice,
      writeText,
    });
  });

  it("wires clipboard error handling and liveStatus in KeyRotationModal rekey partial-failure branch", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();
    const adapter = makeAdapter();
    const requestTxApproval = vi.fn(async () => MOCK_TX_RESPONSE);
    const rekeyVault = vi.fn().mockRejectedValueOnce(new Error("IndexedDB quota exceeded"));
    const wallet = createWalletTestSlices({
      announceNotice,
      requestTxApproval,
      rekeyVault,
    });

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

    const ackCheckbox = findElement(dom.container, (el) => el.id === "rotate-guided-ack");
    const form = findParentForm(ackCheckbox);
    await act(async () => {
      setCheckboxChecked(ackCheckbox!, true);
    });
    await act(async () => {
      form?.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => {
        expect(rekeyVault).toHaveBeenCalledTimes(1);
      });
    });

    expect(
      findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "rekey-recovery-mnemonic-grid",
      ),
    ).not.toBeNull();

    await assertCopySuccessAndFailure({
      buttonLabel: "Copy new phrase",
      expectedCopiedNotice: "Replacement recovery phrase copied.",
      expectedCopiedText: REPLACEMENT_24_WORDS,
      announceNotice,
      writeText,
    });
  });

  it("normalizes words and wires clipboard error handling and liveStatus in OnboardingStudio", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();
    const adapter = makeAdapter({
      generateMnemonic: vi.fn(async () => PADDED_24_WORDS),
    });
    const wallet: WalletTestSlices = createWalletTestSlices({
      status: "no_vault",
      identity: null,
      announceNotice,
    });

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <OnboardingStudio />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Step 1 -> Step 2 (Create)
    const createBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    );
    await act(async () => {
      createBtn?.dispatchEvent(new FakeEvent("click"));
      await Promise.resolve();
    });

    // Step 2 -> Step 3 (Password)
    const pwInput = findElement(dom.container, (el) => el.id === "onboard-password");
    const confirmInput = findElement(dom.container, (el) => el.id === "onboard-password-confirm");
    const pwForm = findParentForm(pwInput);
    act(() => {
      setInputValue(pwInput!, "strongpass123");
      setInputValue(confirmInput!, "strongpass123");
    });
    await act(async () => {
      pwForm?.dispatchEvent(new FakeEvent("submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const grid = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "mnemonic-grid",
    );
    expect(grid).not.toBeNull();
    expect(grid?.className).toContain("grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))]");
    const wordItems = findElements(grid!, (el) => el.tagName === "LI");
    expect(wordItems).toHaveLength(24);
    expect(wordItems[0]?.getAttribute("translate")).toBe("no");
    expect(wordItems[0]?.textContent).toContain("abandon");
    expect(wordItems[23]?.textContent).toContain("art");
    const firstWordSpan = findElements(wordItems[0]!, (el) => el.tagName === "SPAN")[1];
    expect(firstWordSpan?.className).toContain("whitespace-normal");
    expect(firstWordSpan?.className).toContain("break-words");
    expect(firstWordSpan?.className).not.toContain("truncate");

    await assertCopySuccessAndFailure({
      buttonLabel: "Copy phrase",
      expectedCopiedNotice: "Recovery phrase copied.",
      expectedCopiedText: PADDED_24_WORDS,
      announceNotice,
      writeText,
    });
  });
});
