import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core/stroops-format";
import React, { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentPairView,
  ApproveDetailView,
  DappApprovalReview,
  ExploreView,
  LiveAnnouncerProvider,
  OnboardingStudio,
  PlatformAdapterProvider,
  QUEUE_ANNOUNCE_DELAY_MS,
  REPEAT_ANNOUNCE_DELAY_MS,
  ReviewInlineGateCard,
  ToastViewport,
  UnlockScreen,
  WalletProvider,
  createLiveAnnouncer,
  useLiveAnnouncer,
  type ApprovalItemResponse,
  type AriaNotifyFn,
  type LiveRegionNode,
  type PairingSessionPublic,
  type PlatformAdapter,
  type PlatformApiClient,
  type PlatformCryptoWorker,
  type PlatformStellarXdr,
  type ToastMessage,
} from "../../index";
import {
  FakeEvent,
  findElement,
  setupFakeDom,
  type FakeDomEnv,
  type FakeElement,
} from "../../testing/dom-shim";
import { createMockPlatformAdapter, makeHealth } from "../../testing/platform-adapter";
import {
  TEST_WALLET_C,
  makeDangerRotateSignerTxXdr,
  makeSorobanAuthPreimageB64,
} from "../../testing/soroban-fixtures";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";

const OTHER_WALLET_C = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB3M5W";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAdapter(overrides?: {
  api?: Partial<PlatformApiClient>;
  cryptoWorker?: Partial<PlatformCryptoWorker>;
  extension?: PlatformAdapter["extension"];
  searchParams?: URLSearchParams;
  loadStellarXdr?: () => Promise<PlatformStellarXdr>;
}): PlatformAdapter {
  return createMockPlatformAdapter({
    navigation: {
      pathname: "/review",
      searchParams: overrides?.searchParams,
      fullPath: "/review",
      push: vi.fn(),
      replace: vi.fn(),
    },
    extension: overrides?.extension,
    services: {
      api: {
        listDapps: vi.fn(async () => []),
        getApprovalItem: vi.fn(() => new Promise<ApprovalItemResponse>(() => {})),
        getPairingSession: vi.fn(() => new Promise<PairingSessionPublic>(() => {})),
        ...overrides?.api,
      },
      cryptoWorker: {
        generateMnemonic: vi.fn(async () =>
          Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`).join(" "),
        ),
        ...overrides?.cryptoWorker,
      },
      loadStellarXdr: overrides?.loadStellarXdr ?? (async () => realStellarXdr),
    },
  });
}

function makeWallet(overrides?: WalletTestSlices): WalletTestSlices {
  return {
    surface: "web",
    isCompact: false,
    status: "unlocked",
    identity: {
      c_address: TEST_WALLET_C,
      public_key_hex: "aa".repeat(32),
      public_key_sha256_hex: "bb".repeat(32),
      deploy_salt_hex: "cc".repeat(32),
    },
    approvals: [],
    activity: [],
    pendingCount: 0,
    announceNotice: vi.fn(),
    refreshHealth: vi.fn(async () => null),
    refreshWalletState: vi.fn(async () => {}),
    unlock: vi.fn(async () => {}),
    wipeVault: vi.fn(async () => {}),
    createOrRestoreAndDeploy: vi.fn(async () => ({
      c_address: TEST_WALLET_C,
      factory_contract_id: "CFACTORY",
      deployed: true,
      tx_hash: null,
      already_deployed: false,
    })),
    finishOnboarding: vi.fn(),
    ...overrides,
  };
}

function setInputValue(input: FakeElement, value: string): void {
  input.value = value;
  const propsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  const props = propsKey
    ? (
        input as unknown as Record<
          string,
          { onChange?: (e: { target: { value: string } }) => void }
        >
      )[propsKey]
    : undefined;
  props?.onChange?.({ target: { value } });
}

function getPoliteNode(container: FakeElement): FakeElement | null {
  return findElement(container, (el) => el.getAttribute("data-testid") === "live-announcer-polite");
}

function getAssertiveNode(container: FakeElement): FakeElement | null {
  return findElement(
    container,
    (el) => el.getAttribute("data-testid") === "live-announcer-assertive",
  );
}

describe("Centralized LiveAnnouncerProvider and root live-region announcements", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    root = createRoot(dom.container as unknown as Element);
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.restoreAllMocks();
  });

  it("mounts persistent polite and assertive live regions at boot inside WalletProvider without duplicating ToastViewport live regions", async () => {
    const adapter = makeAdapter({
      cryptoWorker: {
        getStatus: vi.fn(async () => ({
          status: "locked" as const,
          identity: null,
          autoLockMinutes: 15,
          wasmVersion: "1.0.0",
        })),
      },
      api: {
        getHealth: vi.fn(async () => makeHealth()),
      },
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletProvider>
            <div data-testid="wallet-child">Ready</div>
          </WalletProvider>
        </PlatformAdapterProvider>,
      );
    });

    const polite = getPoliteNode(dom.container);
    const assertive = getAssertiveNode(dom.container);
    expect(polite).not.toBeNull();
    expect(assertive).not.toBeNull();
    expect(polite?.getAttribute("role")).toBe("status");
    expect(polite?.getAttribute("aria-live")).toBe("polite");
    expect(polite?.getAttribute("aria-atomic")).toBe("true");
    expect(assertive?.getAttribute("role")).toBe("alert");
    expect(assertive?.getAttribute("aria-live")).toBe("assertive");
    expect(assertive?.getAttribute("aria-atomic")).toBe("true");

    // ToastViewport inside WalletProvider delegates to LiveAnnouncerProvider and does not mount duplicate nodes.
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "toast-live-polite"),
    ).toBeNull();
    expect(
      findElement(dom.container, (el) => el.getAttribute("data-testid") === "toast-live-assertive"),
    ).toBeNull();
  });

  it("queues concurrent ToastViewport errors and inline announceLive calls without silently dropping either message", async () => {
    vi.useFakeTimers();

    let triggerInline: ((text: string) => void) | null = null;
    function InlineTrigger() {
      const { announceLive } = useLiveAnnouncer();
      triggerInline = (text: string) => announceLive("assertive", text);
      return null;
    }

    const toasts: ToastMessage[] = [
      {
        id: "err-toast-1",
        kind: "error",
        text: "Relayer timed out.",
        durationMs: 0,
        createdAt: 1000,
      },
    ];

    await act(async () => {
      root!.render(
        <LiveAnnouncerProvider>
          <InlineTrigger />
          <ToastViewport toasts={[]} onDismiss={() => {}} />
        </LiveAnnouncerProvider>,
      );
    });

    const assertive = getAssertiveNode(dom.container)!;
    expect(assertive.textContent).toBe("");

    // Fire an inline assertive alert and a concurrent error toast in the same turn.
    await act(async () => {
      triggerInline!("Enter your password to unlock your wallet.");
      root!.render(
        <LiveAnnouncerProvider>
          <InlineTrigger />
          <ToastViewport toasts={toasts} onDismiss={() => {}} />
        </LiveAnnouncerProvider>,
      );
    });

    // First message is delivered immediately without being overwritten synchronously.
    expect(assertive.textContent).toBe("Enter your password to unlock your wallet.");

    // After the sequencing window, the queued toast error is spoken next.
    await act(async () => {
      vi.advanceTimersByTime(QUEUE_ANNOUNCE_DELAY_MS);
    });
    expect(assertive.textContent).toBe("Relayer timed out.");
  });

  it("supports progressive document.ariaNotify and gracefully falls back to persistent DOM live regions with repeat-timer handling", () => {
    vi.useFakeTimers();

    const docAriaNotify = vi.fn<AriaNotifyFn>();
    (dom.doc as unknown as { ariaNotify?: AriaNotifyFn }).ariaNotify = docAriaNotify;

    const polite: LiveRegionNode = { textContent: "" };
    const assertive: LiveRegionNode = { textContent: "" };
    const announcer = createLiveAnnouncer();

    announcer.announce("assertive", "Invalid password.", { polite, assertive });
    announcer.announce("polite", "Connected!", { polite, assertive });
    expect(docAriaNotify).toHaveBeenNthCalledWith(1, "Invalid password.", { priority: "high" });
    expect(docAriaNotify).toHaveBeenNthCalledWith(2, "Connected!", { priority: "normal" });
    expect(docAriaNotify.mock.contexts[0]).toBe(dom.doc);
    expect(polite.textContent).toBe("");
    expect(assertive.textContent).toBe("");

    // Remove ariaNotify and confirm DOM fallback + repeat clear/restore timer.
    delete (dom.doc as unknown as { ariaNotify?: AriaNotifyFn }).ariaNotify;

    announcer.announce("assertive", "Invalid password.", { polite, assertive });
    expect(assertive.textContent).toBe("Invalid password.");

    vi.advanceTimersByTime(QUEUE_ANNOUNCE_DELAY_MS);

    // Repeat identical message clears synchronously, then restores after REPEAT_ANNOUNCE_DELAY_MS.
    announcer.announce("assertive", "Invalid password.", { polite, assertive });
    expect(assertive.textContent).toBe("");

    vi.advanceTimersByTime(REPEAT_ANNOUNCE_DELAY_MS);
    expect(assertive.textContent).toBe("Invalid password.");

    announcer.dispose();
  });

  it("announces repeated invalid submits and unlock failures in UnlockScreen without inline role='alert'", async () => {
    vi.useFakeTimers();
    const unlock = vi.fn(async () => {
      throw new Error("Wrong password");
    });
    const adapter = makeAdapter();
    const wallet = makeWallet({ status: "locked", unlock });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <LiveAnnouncerProvider>
            <WalletTestProvider value={wallet}>
              <UnlockScreen />
            </WalletTestProvider>
          </LiveAnnouncerProvider>
        </PlatformAdapterProvider>,
      );
    });

    const form = findElement(dom.container, (el) => el.tagName === "FORM")!;
    const input = findElement(dom.container, (el) => el.id === "unlock-passphrase")!;
    const assertive = getAssertiveNode(dom.container)!;

    // First empty submit
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(assertive.textContent).toBe("Enter your password to unlock your wallet.");
    const errorId = input.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    const inlineError = findElement(dom.container, (el) => el.id === errorId);
    expect(inlineError?.getAttribute("role")).toBeNull();
    expect(inlineError?.getAttribute("aria-live")).toBeNull();

    // Advance past cooldown and repeat identical empty submit -> clears & re-announces
    await act(async () => {
      vi.advanceTimersByTime(QUEUE_ANNOUNCE_DELAY_MS);
    });
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(assertive.textContent).toBe("");
    await act(async () => {
      vi.advanceTimersByTime(REPEAT_ANNOUNCE_DELAY_MS);
    });
    expect(assertive.textContent).toBe("Enter your password to unlock your wallet.");

    // Advance past cooldown and submit with wrong password -> announces async unlock catch
    await act(async () => {
      vi.advanceTimersByTime(QUEUE_ANNOUNCE_DELAY_MS);
    });
    await act(async () => {
      setInputValue(input, "wrong-pass");
    });
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(assertive.textContent).toBe("Wrong password");
  });

  it("announces repeated invalid submits and unlock failures in ReviewInlineGateCard without inline role='alert'", async () => {
    vi.useFakeTimers();
    const unlock = vi.fn(async () => {
      throw new Error("Incorrect vault password");
    });
    const adapter = makeAdapter();
    const wallet = makeWallet({ status: "locked", unlock });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <LiveAnnouncerProvider>
            <WalletTestProvider value={wallet}>
              <ReviewInlineGateCard status="locked" />
            </WalletTestProvider>
          </LiveAnnouncerProvider>
        </PlatformAdapterProvider>,
      );
    });

    const form = findElement(dom.container, (el) => el.tagName === "FORM")!;
    const input = findElement(dom.container, (el) => el.id === "review-unlock-passphrase")!;
    const assertive = getAssertiveNode(dom.container)!;

    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(assertive.textContent).toBe("Enter your password to unlock your wallet.");
    const errorId = input.getAttribute("aria-describedby");
    const inlineError = findElement(dom.container, (el) => el.id === errorId);
    expect(inlineError?.getAttribute("role")).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(QUEUE_ANNOUNCE_DELAY_MS);
    });
    await act(async () => {
      setInputValue(input, "bad-pass");
    });
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(assertive.textContent).toBe("Incorrect vault password");
  });

  it("announces OnboardingStudio password validation, loadNewMnemonic failure, and handleFinalDeploy failure without inline role='alert'", async () => {
    const generateMnemonic = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce(Array.from({ length: 24 }, (_, idx) => `word${idx + 1}`).join(" "))
      .mockRejectedValueOnce(new Error("Entropy source unavailable"));
    const createOrRestoreAndDeploy = vi.fn(async () => {
      throw new Error("Relayer rejected deployment");
    });
    const announceLive = vi.fn();
    const adapter = makeAdapter({ cryptoWorker: { generateMnemonic } });
    const wallet = makeWallet({
      identity: null,
      createOrRestoreAndDeploy,
      announceLive,
    });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <OnboardingStudio />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Step 1 -> Create flow (Step 2: password)
    const createBtn = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "onboard-create-btn",
    )!;
    await act(async () => {
      createBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    });

    const passwordForm = findElement(dom.container, (el) => el.tagName === "FORM")!;
    await act(async () => {
      passwordForm.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(announceLive).toHaveBeenLastCalledWith(
      "assertive",
      "Choose a password with at least 8 characters.",
    );

    const passwordInput = findElement(dom.container, (el) => el.id === "onboard-password")!;
    const describedByIds = (passwordInput.getAttribute("aria-describedby") ?? "").split(/\s+/);
    const pwErrorId = describedByIds[1];
    const pwErrorEl = findElement(dom.container, (el) => el.id === pwErrorId);
    expect(pwErrorEl?.getAttribute("role")).toBeNull();

    // Fill valid matching passwords and proceed to Step 3
    const confirmInput = findElement(dom.container, (el) => el.id === "onboard-password-confirm")!;
    await act(async () => {
      setInputValue(passwordInput, "supersecret1");
      setInputValue(confirmInput, "supersecret1");
    });
    await act(async () => {
      passwordForm.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });

    // Click "New phrase" -> triggers loadNewMnemonic catch
    const newPhraseBtn = findElement(
      dom.container,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("New phrase"),
    )!;
    await act(async () => {
      newPhraseBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(announceLive).toHaveBeenLastCalledWith("assertive", "Entropy source unavailable");

    // Check backup box and submit -> triggers handleFinalDeploy catch
    const backupCheckbox = findElement(dom.container, (el) => el.id === "confirm-mnemonic-backup")!;
    const checkboxPropsKey = Object.keys(backupCheckbox).find((k) => k.startsWith("__reactProps$"));
    const checkboxProps = checkboxPropsKey
      ? (
          backupCheckbox as unknown as Record<
            string,
            { onChange?: (e: { target: { checked: boolean } }) => void }
          >
        )[checkboxPropsKey]
      : undefined;
    await act(async () => {
      checkboxProps?.onChange?.({ target: { checked: true } });
    });

    const deployForm = findElement(dom.container, (el) => el.tagName === "FORM")!;
    await act(async () => {
      deployForm.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(announceLive).toHaveBeenLastCalledWith("assertive", "Relayer rejected deployment");
  });

  it("announces ExploreView custom app URL validation errors via announceLive without rendering a toast or inline role='alert'", async () => {
    const announceNotice = vi.fn();
    const announceLive = vi.fn();
    const adapter = makeAdapter();
    const wallet = makeWallet({ announceNotice, announceLive });

    await act(async () => {
      root!.render(
        <PlatformAdapterProvider adapter={adapter}>
          <WalletTestProvider value={wallet}>
            <ExploreView />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
    });

    const disclosure = findElement(
      dom.container,
      (el) => el.getAttribute("data-testid") === "custom-app-url-disclosure",
    )!;
    const form = findElement(disclosure, (el) => el.tagName === "FORM")!;
    const input = findElement(disclosure, (el) => el.id === "custom-app-url-input")!;

    // Empty submit
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(announceLive).toHaveBeenNthCalledWith(
      1,
      "assertive",
      "Enter an app URL starting with https:// or http://.",
    );
    expect(announceNotice).not.toHaveBeenCalled();

    const describedByIds = (input.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const errorId = describedByIds[1];
    const inlineError = findElement(disclosure, (el) => el.id === errorId);
    expect(inlineError).not.toBeNull();
    expect(inlineError?.getAttribute("role")).toBeNull();

    // Invalid URL submit
    await act(async () => {
      setInputValue(input, "http://[invalid");
    });
    await act(async () => {
      form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(announceLive).toHaveBeenNthCalledWith(
      2,
      "assertive",
      "Enter a valid http:// or https:// URL (for example, https://pulse.turqwallet.xyz).",
    );
    expect(announceNotice).not.toHaveBeenCalled();
  });

  it("announces async XDR danger warnings in DappApprovalReview once under React.StrictMode", async () => {
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const announceLive = vi.fn();
    const adapter = makeAdapter({ loadStellarXdr: () => xdrDeferred.promise });
    const wallet = makeWallet({ announceLive });

    await act(async () => {
      root!.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <DappApprovalReview
                request={{
                  method: "turq:sign_auth_entry",
                  preimageXdr: makeSorobanAuthPreimageB64({
                    contractId: TEST_WALLET_C,
                    functionName: "update_signer",
                  }),
                }}
                requestingOrigin="https://evil.example"
                walletCAddress={TEST_WALLET_C}
                busy={false}
                onApprove={() => {}}
                onReject={() => {}}
                approveTestId="approve-btn"
                originTestId="origin"
              />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
    });

    expect(announceLive).not.toHaveBeenCalled();

    await act(async () => {
      xdrDeferred.resolve(realStellarXdr);
      await xdrDeferred.promise;
    });

    expect(announceLive).toHaveBeenCalledTimes(1);
    expect(announceLive.mock.calls[0]?.[0]).toBe("assertive");
    expect(announceLive.mock.calls[0]?.[1]).toContain(
      "High risk: Direct call to your Smart Account (update_signer)",
    );

    // Conditional danger banner does not carry duplicate role="alert"
    const dangerBanner = findElement(dom.container, (el) => {
      const testId = el.getAttribute("data-testid");
      return (
        typeof testId === "string" &&
        testId.startsWith("soroban-auth-risk-") &&
        testId !== "soroban-auth-risk-banners"
      );
    });
    expect(dangerBanner).not.toBeNull();
    expect(dangerBanner?.getAttribute("role")).toBeNull();
  });

  it("announces wallet mismatch and async XDR danger warnings in ApproveDetailView once under React.StrictMode", async () => {
    const xdrDeferred = createDeferred<PlatformStellarXdr>();
    const announceLive = vi.fn();
    const adapter = makeAdapter({
      searchParams: new URLSearchParams("id=apr_danger"),
      loadStellarXdr: () => xdrDeferred.promise,
      api: {
        getApprovalItem: vi.fn(async (): Promise<ApprovalItemResponse> => ({
          approval_id: "apr_danger",
          token_id: "tok_1",
          c_address: OTHER_WALLET_C,
          kind: "contract_call",
          asset_or_contract: TEST_WALLET_C,
          method: "update_signer",
          recipient: null,
          amount_stroops: "0",
          summary: "Update signer",
          args_json: {},
          risk_flags: [],
          status: "PENDING_APPROVAL",
          unsigned_xdr: makeDangerRotateSignerTxXdr({ walletCAddress: TEST_WALLET_C }),
          ml_dsa_pk_hex: "cd".repeat(32),
          network_passphrase: STELLAR_TESTNET_PASSPHRASE,
          tx_hash: null,
          error_message: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          expires_at: "2026-01-02T00:00:00Z",
        })),
      },
    });
    const wallet = makeWallet({ announceLive });

    await act(async () => {
      root!.render(
        <StrictMode>
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <ApproveDetailView />
            </WalletTestProvider>
          </PlatformAdapterProvider>
        </StrictMode>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Wallet mismatch announced once under StrictMode
    expect(announceLive).toHaveBeenCalledTimes(1);
    expect(announceLive.mock.calls[0]?.[0]).toBe("assertive");
    expect(announceLive.mock.calls[0]?.[1]).toContain("Wrong unlocked wallet.");

    await act(async () => {
      xdrDeferred.resolve(realStellarXdr);
      await xdrDeferred.promise;
    });

    // Danger XDR warning announced once under StrictMode
    expect(announceLive).toHaveBeenCalledTimes(2);
    expect(announceLive.mock.calls[1]?.[0]).toBe("assertive");
    expect(announceLive.mock.calls[1]?.[1]).toContain(
      "Critical risk: Account signer rotation (rotate_signer)",
    );
  });

  it("announces AgentPairView APPROVED, REJECTED, and EXPIRED transitions once under React.StrictMode", async () => {
    const cases: Array<{
      status: PairingSessionPublic["status"];
      expectedPoliteness: "polite" | "assertive";
      expectedSubstring: string;
    }> = [
      {
        status: "APPROVED",
        expectedPoliteness: "polite",
        expectedSubstring: "Connected! You can return to Claude Desktop.",
      },
      {
        status: "REJECTED",
        expectedPoliteness: "polite",
        expectedSubstring: "Connection declined. Nothing was authorized.",
      },
      {
        status: "EXPIRED",
        expectedPoliteness: "assertive",
        expectedSubstring: "Connection link expired.",
      },
    ];

    for (const testCase of cases) {
      const announceLive = vi.fn();
      const adapter = makeAdapter({
        searchParams: new URLSearchParams(`id=pair_${testCase.status}`),
        api: {
          getPairingSession: vi.fn(async (): Promise<PairingSessionPublic> => ({
            pairing_id: `pair_${testCase.status}`,
            user_code: "ABCD-1234",
            client_name: "Claude Desktop",
            client_type: "mcp",
            c_address: TEST_WALLET_C,
            token_id: null,
            rejection_reason: null,
            requested_scopes: ["read:balances"],
            requested_per_tx_limit_stroops: "250000000",
            requested_daily_limit_stroops: "1000000000",
            requested_ttl_seconds: 86_400,
            status: testCase.status,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            expires_at: "2026-01-02T00:00:00Z",
          })),
        },
      });
      const wallet = makeWallet({ announceLive });

      await act(async () => {
        root!.render(
          <StrictMode>
            <PlatformAdapterProvider adapter={adapter}>
              <WalletTestProvider value={wallet}>
                <AgentPairView />
              </WalletTestProvider>
            </PlatformAdapterProvider>
          </StrictMode>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(announceLive).toHaveBeenCalledTimes(1);
      expect(announceLive.mock.calls[0]?.[0]).toBe(testCase.expectedPoliteness);
      expect(announceLive.mock.calls[0]?.[1]).toContain(testCase.expectedSubstring);
    }
  });
});
