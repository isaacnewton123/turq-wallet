import * as realStellarXdr from "@turq/wallet-core/stellar-xdr";
import {
  NATIVE_XLM_SAC_TESTNET,
  STELLAR_TESTNET_PASSPHRASE,
} from "@turq/wallet-core/stroops-format";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlatformAdapterProvider,
  type ApprovalItemResponse,
  type ApprovalStatus,
  type PairingSessionPublic,
  type PairingStatus,
} from "../../index";
import { findElement, serializeFakeNode } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeIdentity } from "../../testing/platform-adapter";
import { TEST_WALLET_C, makeSorobanTxXdr } from "../../testing/soroban-fixtures";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";
import { AgentPairView, getAgentPairHeaderCopy } from "../views/agent-pair-view";
import { ApproveDetailView, getApprovalDetailHeaderCopy } from "../views/approve-detail-view";

const ALT_RECIPIENT_G = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const ALL_PAIRING_STATUSES: readonly PairingStatus[] = [
  "PENDING",
  "APPROVED",
  "CLAIMED",
  "REJECTED",
  "EXPIRED",
];

const ALL_APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  "PENDING_APPROVAL",
  "SUBMITTING",
  "APPROVED_SETTLED",
  "REJECTED",
  "EXPIRED",
  "FAILED_ONCHAIN",
  "CANCELLED_BY_FREEZE",
];

function makePairingSession(status: PairingStatus): PairingSessionPublic {
  return {
    pairing_id: `pair_${status.toLowerCase()}`,
    user_code: "TRQ-1234",
    client_name: "Claude Code",
    client_type: "claude-code",
    c_address: TEST_WALLET_C,
    token_id: status === "APPROVED" || status === "CLAIMED" ? "tok_paired_123" : null,
    rejection_reason: status === "REJECTED" ? "Declined by wallet owner" : null,
    requested_scopes: ["read:balances", "propose:transfer"],
    requested_per_tx_limit_stroops: "250000000",
    requested_daily_limit_stroops: "1000000000",
    requested_ttl_seconds: 86_400,
    status,
    created_at: "2026-12-30T00:00:00.000Z",
    updated_at: "2026-12-30T00:05:00.000Z",
    expires_at: "2026-12-31T00:00:00.000Z",
  };
}

function makeApprovalItem(
  status: ApprovalStatus,
  overrides: Partial<ApprovalItemResponse> = {},
): ApprovalItemResponse {
  const unsignedXdr = makeSorobanTxXdr({
    outerContractId: NATIVE_XLM_SAC_TESTNET,
    outerMethod: "transfer",
    authEntries: [],
  });
  return {
    approval_id: `appr_${status.toLowerCase()}`,
    c_address: TEST_WALLET_C,
    token_id: "tok_0123456789abcdef0123456789abcdef",
    token_label: "Claude Code",
    kind: "transfer",
    status,
    asset_or_contract: NATIVE_XLM_SAC_TESTNET,
    method: "transfer",
    summary: "Send 5 XLM to recipient",
    recipient: ALT_RECIPIENT_G,
    amount_stroops: "50000000",
    args_json: { amount: "50000000" },
    unsigned_xdr: unsignedXdr,
    ml_dsa_pk_hex: "bb".repeat(32),
    network_passphrase: STELLAR_TESTNET_PASSPHRASE,
    risk_flags: [],
    tx_hash: null,
    error_message: null,
    created_at: "2026-12-30T00:00:00.000Z",
    updated_at: "2026-12-30T00:05:00.000Z",
    expires_at: "2026-12-31T00:00:00.000Z",
    ...overrides,
  };
}

describe("status-aware AI review headers and outcome banners", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    dom = createFakeDomMount({ act, createRoot });
  });

  afterEach(async () => {
    await dom.cleanup();
  });

  describe("getAgentPairHeaderCopy", () => {
    it("maps every PairingStatus to a distinct title, subtitle, and policy heading", () => {
      const copies = ALL_PAIRING_STATUSES.map((status) => ({
        status,
        copy: getAgentPairHeaderCopy(status, "Claude Code"),
      }));

      const titles = new Set(copies.map((entry) => entry.copy.title));
      const subtitles = new Set(copies.map((entry) => entry.copy.subtitle));
      const policyHeadings = new Set(copies.map((entry) => entry.copy.policyHeading));

      expect(titles.size).toBe(ALL_PAIRING_STATUSES.length);
      expect(subtitles.size).toBe(ALL_PAIRING_STATUSES.length);
      expect(policyHeadings.size).toBe(ALL_PAIRING_STATUSES.length);

      const pending = getAgentPairHeaderCopy("PENDING", "Claude Code");
      expect(pending.title).toBe("Claude Code wants to connect to your wallet");
      expect(pending.subtitle).toBe(
        "Choose permissions and spending limits below before authorizing access.",
      );
      expect(pending.policyHeading).toBe("Permissions requested");

      for (const status of ALL_PAIRING_STATUSES.filter((s) => s !== "PENDING")) {
        const copy = getAgentPairHeaderCopy(status, "Claude Code");
        expect(copy.title).not.toBe(pending.title);
        expect(copy.subtitle).not.toBe(pending.subtitle);
        expect(copy.policyHeading).not.toBe("Permissions requested");
      }
    });
  });

  describe("AgentPairView rendering", () => {
    it("renders pending copy and Permissions requested heading when PENDING", async () => {
      const session = makePairingSession("PENDING");
      const adapter = createMockPlatformAdapter({
        navigation: { searchParams: new URLSearchParams(`id=${session.pairing_id}`) },
        services: {
          api: {
            getPairingSession: vi.fn().mockResolvedValue(session),
          },
        },
      });
      const wallet = createWalletTestSlices({ identity: makeIdentity(TEST_WALLET_C) });

      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <AgentPairView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const h1 = findElement(dom.container, (el) => el.tagName === "H1");
      expect(h1?.textContent).toBe("Claude Code wants to connect to your wallet");

      const policySummary = findElement(
        dom.container,
        (el) => el.getAttribute("data-testid") === "pair-policy-summary",
      );
      expect(policySummary?.textContent).toContain("Permissions requested");
      expect(
        findElement(dom.container, (el) => el.getAttribute("data-testid") === "pair-user-code")
          ?.textContent,
      ).toBe("TRQ-1234");
      expect(
        findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "pair-approved-banner",
        ),
      ).toBeNull();
    });

    it.each<
      [
        Exclude<PairingStatus, "PENDING">,
        string, // banner testId
        RegExp, // expected policy heading pattern
      ]
    >([
      ["APPROVED", "pair-approved-banner", /Permissions granted/],
      ["CLAIMED", "pair-approved-banner", /Active permissions/],
      ["REJECTED", "pair-rejected-banner", /not granted/i],
      ["EXPIRED", "pair-expired-banner", /not granted/i],
    ])(
      "renders settled header, updated policy heading, confirmation code, and top banner above policy summary for %s",
      async (status, bannerTestId, expectedPolicyHeading) => {
        const session = makePairingSession(status);
        const expectedCopy = getAgentPairHeaderCopy(status, session.client_name);
        const adapter = createMockPlatformAdapter({
          navigation: { searchParams: new URLSearchParams(`id=${session.pairing_id}`) },
          services: {
            api: {
              getPairingSession: vi.fn().mockResolvedValue(session),
            },
          },
        });
        const wallet = createWalletTestSlices({ identity: makeIdentity(TEST_WALLET_C) });

        await act(async () => {
          dom.root.render(
            <PlatformAdapterProvider adapter={adapter}>
              <WalletTestProvider value={wallet}>
                <AgentPairView />
              </WalletTestProvider>
            </PlatformAdapterProvider>,
          );
          await Promise.resolve();
          await Promise.resolve();
        });

        const h1 = findElement(dom.container, (el) => el.tagName === "H1");
        expect(h1?.textContent).toBe(expectedCopy.title);
        expect(h1?.textContent).not.toContain("wants to connect to your wallet");

        const html = dom.container.childNodes.map(serializeFakeNode).join("");
        expect(html).toContain(expectedCopy.subtitle);
        expect(html).not.toContain(
          "Choose permissions and spending limits below before authorizing access.",
        );

        const banner = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === bannerTestId,
        );
        expect(banner).not.toBeNull();

        const userCode = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "pair-user-code",
        );
        expect(userCode?.textContent).toBe("TRQ-1234");

        const policySummary = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "pair-policy-summary",
        );
        expect(policySummary?.textContent).toMatch(expectedPolicyHeading);
        expect(policySummary?.textContent).not.toContain("Permissions requested");

        // Outcome banner must appear before AssistantPolicySummary in DOM order.
        const bannerIndex = html.indexOf(`data-testid="${bannerTestId}"`);
        const summaryIndex = html.indexOf('data-testid="pair-policy-summary"');
        expect(bannerIndex).toBeGreaterThan(-1);
        expect(summaryIndex).toBeGreaterThan(-1);
        expect(bannerIndex).toBeLessThan(summaryIndex);
      },
    );
  });

  describe("getApprovalDetailHeaderCopy", () => {
    it("maps every ApprovalStatus to a distinct title and subtitle", () => {
      const copies = ALL_APPROVAL_STATUSES.map((status) => ({
        status,
        copy: getApprovalDetailHeaderCopy(status),
      }));

      const titles = new Set(copies.map((entry) => entry.copy.title));
      const subtitles = new Set(copies.map((entry) => entry.copy.subtitle));

      expect(titles.size).toBe(ALL_APPROVAL_STATUSES.length);
      expect(subtitles.size).toBe(ALL_APPROVAL_STATUSES.length);

      const pending = getApprovalDetailHeaderCopy("PENDING_APPROVAL");
      expect(pending.title).toBe("Approve AI assistant action");
      expect(pending.subtitle).toBe(
        "Review this AI assistant request before you approve or decline it.",
      );

      for (const status of ALL_APPROVAL_STATUSES.filter((s) => s !== "PENDING_APPROVAL")) {
        const copy = getApprovalDetailHeaderCopy(status);
        expect(copy.title).not.toBe(pending.title);
        expect(copy.subtitle).not.toBe(pending.subtitle);
      }
    });
  });

  describe("ApproveDetailView rendering", () => {
    it("renders pending header and no settled banner when PENDING_APPROVAL", async () => {
      const item = makeApprovalItem("PENDING_APPROVAL");
      const adapter = createMockPlatformAdapter({
        navigation: { searchParams: new URLSearchParams(`id=${item.approval_id}`) },
        services: {
          api: {
            getApprovalItem: vi.fn().mockResolvedValue(item),
          },
          loadStellarXdr: vi.fn().mockResolvedValue(realStellarXdr),
        },
      });
      const wallet = createWalletTestSlices({ identity: makeIdentity(TEST_WALLET_C) });

      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <ApproveDetailView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const h1 = findElement(dom.container, (el) => el.tagName === "H1");
      expect(h1?.textContent).toBe("Approve AI assistant action");
      expect(
        findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-settled-banner",
        ),
      ).toBeNull();
    });

    it("updates heading and omits settled banner when SUBMITTING", async () => {
      const item = makeApprovalItem("SUBMITTING");
      const adapter = createMockPlatformAdapter({
        navigation: { searchParams: new URLSearchParams(`id=${item.approval_id}`) },
        services: {
          api: {
            getApprovalItem: vi.fn().mockResolvedValue(item),
          },
          loadStellarXdr: vi.fn().mockResolvedValue(realStellarXdr),
        },
      });
      const wallet = createWalletTestSlices({ identity: makeIdentity(TEST_WALLET_C) });

      await act(async () => {
        dom.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletTestProvider value={wallet}>
              <ApproveDetailView />
            </WalletTestProvider>
          </PlatformAdapterProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const h1 = findElement(dom.container, (el) => el.tagName === "H1");
      expect(h1?.textContent).toBe("Submitting AI assistant action");
      expect(
        findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-detail-status",
        )?.textContent,
      ).toBe("Submitting");
      expect(
        findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-settled-banner",
        ),
      ).toBeNull();
    });

    it.each<
      [
        Exclude<ApprovalStatus, "PENDING_APPROVAL" | "SUBMITTING">,
        Partial<ApprovalItemResponse>,
        string, // expected text inside banner
        boolean, // expects View receipt link
      ]
    >([
      ["APPROVED_SETTLED", { tx_hash: "a".repeat(64) }, "Completed on Stellar Testnet", true],
      ["REJECTED", {}, "Request declined. Nothing was signed.", false],
      ["EXPIRED", {}, "This approval request expired before it was signed.", false],
      [
        "FAILED_ONCHAIN",
        {
          error_message: "HostError: Error(Contract, #4) insufficient balance",
          tx_hash: "b".repeat(64),
        },
        "HostError: Error(Contract, #4) insufficient balance",
        true,
      ],
      [
        "CANCELLED_BY_FREEZE",
        {},
        "Request cancelled because your wallet was paused. Nothing was signed.",
        false,
      ],
    ])(
      "renders settled header and top outcome banner above review summary for %s while keeping status badge and tech details",
      async (status, overrides, expectedBannerText, expectsReceiptLink) => {
        const item = makeApprovalItem(status, overrides);
        const expectedCopy = getApprovalDetailHeaderCopy(status);
        const adapter = createMockPlatformAdapter({
          navigation: { searchParams: new URLSearchParams(`id=${item.approval_id}`) },
          services: {
            api: {
              getApprovalItem: vi.fn().mockResolvedValue(item),
            },
            loadStellarXdr: vi.fn().mockResolvedValue(realStellarXdr),
          },
        });
        const wallet = createWalletTestSlices({ identity: makeIdentity(TEST_WALLET_C) });

        await act(async () => {
          dom.root.render(
            <PlatformAdapterProvider adapter={adapter}>
              <WalletTestProvider value={wallet}>
                <ApproveDetailView />
              </WalletTestProvider>
            </PlatformAdapterProvider>,
          );
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        const h1 = findElement(dom.container, (el) => el.tagName === "H1");
        expect(h1?.textContent).toBe(expectedCopy.title);
        expect(h1?.textContent).not.toBe("Approve AI assistant action");

        const html = dom.container.childNodes.map(serializeFakeNode).join("");
        expect(html).toContain(expectedCopy.subtitle);
        expect(html).not.toContain(
          "Review this AI assistant request before you approve or decline it.",
        );

        const statusBadge = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-detail-status",
        );
        expect(statusBadge).not.toBeNull();

        const settledBanner = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-settled-banner",
        );
        expect(settledBanner).not.toBeNull();
        expect(settledBanner?.textContent).toContain(expectedBannerText);

        if (expectsReceiptLink) {
          expect(settledBanner?.textContent).toContain("View receipt");
          const receiptAnchor = findElement(settledBanner!, (el) => el.tagName === "A");
          expect(receiptAnchor?.getAttribute("href")).toContain(item.tx_hash!);
        } else {
          expect(settledBanner?.textContent).not.toContain("View receipt");
        }

        const techDetails = findElement(
          dom.container,
          (el) => el.getAttribute("data-testid") === "approval-detail-tech-details",
        );
        expect(techDetails).not.toBeNull();

        // Top outcome banner must appear before the transaction review origin row.
        const bannerIndex = html.indexOf('data-testid="approval-settled-banner"');
        const originIndex = html.indexOf('data-testid="approval-detail-origin"');
        expect(bannerIndex).toBeGreaterThan(-1);
        expect(originIndex).toBeGreaterThan(-1);
        expect(bannerIndex).toBeLessThan(originIndex);
      },
    );
  });
});
