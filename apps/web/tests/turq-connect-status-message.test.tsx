import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupFakeDom } from "@turq/wallet-ui/testing/dom-shim";
import { TurqConnectView } from "@/components/views/turq-connect-view";

const WALLET_C = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

let mockedSearchParams = new URLSearchParams();
const mockAnnounceNotice = vi.fn();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockedSearchParams,
}));

vi.mock("@turq/wallet-ui/full-approval-screen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/full-approval-screen")>();
  return {
    ...actual,
    FullReviewScaffold: ({
      children,
      footer,
      testId = "full-approval-screen",
    }: {
      children: React.ReactNode;
      footer?: React.ReactNode;
      testId?: string;
    }) => (
      <div data-testid={testId}>
        {children}
        {footer}
      </div>
    ),
  };
});

vi.mock("@turq/wallet-ui/context/wallet-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@turq/wallet-ui/context/wallet-context")>();
  return {
    ...actual,
    useWalletAuth: () => ({
      status: "unlocked",
      identity: {
        c_address: WALLET_C,
        public_key_hex: "aa".repeat(32),
      },
    }),
    useWalletActions: () => ({
      announceNotice: mockAnnounceNotice,
    }),
  };
});

describe("TurqConnectView persistent StatusMessage", () => {
  let dom: ReturnType<typeof setupFakeDom>;
  let root: Root | null = null;

  beforeEach(() => {
    mockAnnounceNotice.mockReset();
    const requestPayload = Buffer.from(
      JSON.stringify({
        method: "turq:sign_message",
        appName: "TurqPulse",
        origin: "https://pulse.turqwallet.xyz",
        message: "Sign in to TurqPulse",
      }),
    ).toString("base64url");
    mockedSearchParams = new URLSearchParams({ request: requestPayload });
    dom = setupFakeDom();
    root = createRoot(dom.container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.restoreAllMocks();
  });

  it("keeps data-testid='turq-connect-rejected' persistently mounted and updates it on reject without calling announceNotice", async () => {
    await act(async () => {
      root!.render(<TurqConnectView defaultMode="sign" />);
    });

    const rejectedNodes = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-rejected",
    );
    expect(rejectedNodes).toHaveLength(1);
    const liveNode = rejectedNodes[0]!;
    expect(liveNode.getAttribute("role")).toBe("status");
    expect(liveNode.getAttribute("aria-live")).toBe("polite");
    expect(liveNode.getAttribute("aria-atomic")).toBe("true");
    expect(liveNode.className).toBe("sr-only");
    expect(liveNode.textContent).toBe("");

    const rejectBtn = dom.container.findAll(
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

    const afterNodes = dom.container.findAll(
      (el) => el.getAttribute("data-testid") === "turq-connect-rejected",
    );
    expect(afterNodes).toHaveLength(1);
    expect(afterNodes[0]).toBe(liveNode);
    expect(liveNode.textContent).toBe("Declined. Nothing was signed.");
    expect(liveNode.className).toContain("text-caution");
    expect(mockAnnounceNotice).not.toHaveBeenCalled();
  });
});
