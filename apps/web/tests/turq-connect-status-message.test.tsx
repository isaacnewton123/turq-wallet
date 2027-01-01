import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDomMount, type FakeDomMountEnv } from "@turq/wallet-ui/testing/mount-harness";
import { LiveAnnouncerContext } from "@turq/wallet-ui/context/live-announcer";
import { TurqConnectView } from "@/components/views/turq-connect-view";

let mockedSearchParams = new URLSearchParams();
let lastScaffoldProps: { title?: string; subtitle?: string } | null = null;
const mockAnnounceNotice = vi.hoisted(() => vi.fn());
const mockSignOffchainMessage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/crypto/worker-client", () => ({
  cryptoWorker: {
    signOffchainMessage: (...args: unknown[]) => mockSignOffchainMessage(...args),
    signSorobanAuth: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockedSearchParams,
}));

vi.mock("@turq/wallet-ui/full-approval-screen", async (importOriginal) => {
  const [actual, { MockFullReviewScaffold }] = await Promise.all([
    importOriginal<typeof import("@turq/wallet-ui/full-approval-screen")>(),
    import("@turq/wallet-ui/testing/review-test-mocks"),
  ]);
  return {
    ...actual,
    FullReviewScaffold: (
      props: Parameters<typeof MockFullReviewScaffold>[0] & {
        title?: string;
        subtitle?: string;
      },
    ) => {
      lastScaffoldProps = { title: props.title, subtitle: props.subtitle };
      return MockFullReviewScaffold(props);
    },
  };
});

vi.mock("@turq/wallet-ui/context/wallet-context", async (importOriginal) => {
  const [actual, { createUnlockedWalletContextMock }] = await Promise.all([
    importOriginal<typeof import("@turq/wallet-ui/context/wallet-context")>(),
    import("@turq/wallet-ui/testing/review-test-mocks"),
  ]);
  return {
    ...actual,
    ...createUnlockedWalletContextMock({
      announceNotice: mockAnnounceNotice,
    }),
  };
});

describe("TurqConnectView persistent StatusMessage", () => {
  let env: FakeDomMountEnv<Root> | null = null;

  beforeEach(() => {
    lastScaffoldProps = null;
    mockAnnounceNotice.mockReset();
    mockSignOffchainMessage.mockReset();
    mockSignOffchainMessage.mockResolvedValue({
      signatureHex: "ab".repeat(32),
      publicKeyHex: "cd".repeat(32),
      messageHashHex: "ef".repeat(32),
    });
    const requestPayload = Buffer.from(
      JSON.stringify({
        method: "turq:sign_message",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
        message: "Sign in to TurqPulse",
      }),
    ).toString("base64url");
    mockedSearchParams = new URLSearchParams({ request: requestPayload });
    env = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await env?.cleanup();
    env = null;
    vi.restoreAllMocks();
  });

  it("keeps data-testid='turq-connect-rejected' persistently mounted and updates it on reject without calling announceNotice", async () => {
    await act(async () => {
      env!.root.render(<TurqConnectView defaultMode="sign" />);
    });

    const rejectedNodes = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-rejected",
    );
    expect(rejectedNodes).toHaveLength(1);
    const liveNode = rejectedNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    const rejectBtn = env!.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent === "Reject",
    )[0]!;
    expect(rejectBtn).toBeTruthy();

    const reactPropsKey = Object.keys(rejectBtn).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onClick = (rejectBtn as unknown as Record<string, { onClick: () => void }>)[
      reactPropsKey!
    ]!.onClick;

    await act(async () => {
      onClick();
    });

    const afterNodes = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-rejected",
    );
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("Declined. Nothing was signed.");
    expect(liveNode.className).toContain("text-caution");
    expect(mockAnnounceNotice).not.toHaveBeenCalled();
  });

  it("keeps blocked-callback and parse-error ReviewErrorBox containers persistently mounted across state transitions", async () => {
    await act(async () => {
      env!.root.render(<TurqConnectView defaultMode="sign" />);
    });

    const initialAlerts = env!.container.findAll(
      (el) =>
        el.getAttribute("role") === "alert" &&
        el.getAttribute("aria-live") === "assertive" &&
        el.getAttribute("aria-atomic") === "true",
    );
    // 2 ReviewErrorBox nodes in beforeReview + 2 alerts inside DappApprovalReview
    expect(initialAlerts.length).toBeGreaterThanOrEqual(2);
    const blockedCallbackNode = initialAlerts[0]!;
    const parseErrorNode = initialAlerts[1]!;

    expect(blockedCallbackNode.className).toBe("sr-only");
    expect(blockedCallbackNode.getAttribute("data-testid")).toBeNull();
    expect(blockedCallbackNode.textContent).toBe("");
    expect(blockedCallbackNode.childNodes).toHaveLength(0);
    expect(parseErrorNode.className).toBe("sr-only");
    expect(parseErrorNode.textContent).toBe("");
    expect(parseErrorNode.childNodes).toHaveLength(0);

    // Update searchParams to include an unsafe javascript: callback URL
    const requestPayload = Buffer.from(
      JSON.stringify({
        method: "turq:sign_message",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
        message: "Sign in to TurqPulse",
      }),
    ).toString("base64url");
    mockedSearchParams = new URLSearchParams({
      request: requestPayload,
      callback: "javascript:alert(1)",
    });

    await act(async () => {
      env!.root.render(<TurqConnectView defaultMode="sign" />);
    });

    const afterBlockedAlerts = env!.container.findAll(
      (el) =>
        el.getAttribute("role") === "alert" &&
        el.getAttribute("aria-live") === "assertive" &&
        el.getAttribute("aria-atomic") === "true",
    );
    expect(afterBlockedAlerts[0]).toBe(blockedCallbackNode);
    expect(afterBlockedAlerts[1]).toBe(parseErrorNode);
    expect(blockedCallbackNode.getAttribute("data-testid")).toBe("blocked-callback-alert");
    expect(blockedCallbackNode.className).toContain("bg-danger-container");
    expect(blockedCallbackNode.textContent).toContain("Unsafe Return Link Blocked");
    expect(parseErrorNode.className).toBe("sr-only");
  });

  it("announces approval once via announceNotice without duplicate polite speech from ApprovalReviewShell", async () => {
    const connectPayload = Buffer.from(
      JSON.stringify({
        method: "turq:connect",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
      }),
    ).toString("base64url");
    mockedSearchParams = new URLSearchParams({ request: connectPayload });

    const announceLive = vi.fn();

    await act(async () => {
      env!.root.render(
        <LiveAnnouncerContext value={{ announceLive }}>
          <TurqConnectView defaultMode="connect" />
        </LiveAnnouncerContext>,
      );
    });

    const approveBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-approve-btn",
    )[0]!;
    expect(approveBtn).toBeTruthy();

    const reactPropsKey = Object.keys(approveBtn).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onClick = (approveBtn as unknown as Record<string, { onClick: () => void }>)[
      reactPropsKey!
    ]!.onClick;

    await act(async () => {
      onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockAnnounceNotice).toHaveBeenCalledTimes(1);
    expect(mockAnnounceNotice).toHaveBeenCalledWith("success", "Wallet connected.");
    expect(announceLive).not.toHaveBeenCalled();
    const resultCards = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-result",
    );
    expect(resultCards).toHaveLength(1);
    expect(resultCards[0]!.textContent).toContain("Wallet Connected");
    expect(lastScaffoldProps?.title).toBe("Wallet Connected");
    expect(lastScaffoldProps?.subtitle).toBe("Your wallet is now connected to the app.");
    expect(env!.container.textContent).not.toContain("Approved & Signed");
  });

  it("keeps signing confirmation copy when approving a turq:sign_message request", async () => {
    const announceLive = vi.fn();

    await act(async () => {
      env!.root.render(
        <LiveAnnouncerContext value={{ announceLive }}>
          <TurqConnectView defaultMode="sign" />
        </LiveAnnouncerContext>,
      );
    });

    const approveBtn = env!.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-approve-btn",
    )[0]!;
    expect(approveBtn).toBeTruthy();

    const reactPropsKey = Object.keys(approveBtn).find((key) => key.startsWith("__reactProps$"));
    expect(reactPropsKey).toBeTruthy();
    const onClick = (approveBtn as unknown as Record<string, { onClick: () => void }>)[
      reactPropsKey!
    ]!.onClick;

    await act(async () => {
      onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSignOffchainMessage).toHaveBeenCalledTimes(1);
    expect(mockAnnounceNotice).toHaveBeenCalledTimes(1);
    expect(mockAnnounceNotice).toHaveBeenCalledWith("success", "Request approved and signed.");
    expect(announceLive).not.toHaveBeenCalled();
    expect(env!.container.textContent).toContain("Approved & Signed");
    expect(lastScaffoldProps?.title).toBe("Approved & Signed");
    expect(lastScaffoldProps?.subtitle).toBe("Your request has been approved and signed.");
  });
});
