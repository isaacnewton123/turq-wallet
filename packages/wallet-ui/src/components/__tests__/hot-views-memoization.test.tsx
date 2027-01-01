import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  INITIAL_RESOURCE_STATUS,
  PlatformAdapterProvider,
  WalletActionsContext,
  WalletAuthContext,
  WalletDataContext,
  type WalletActionsContextValue,
  type WalletAuthContextValue,
  type WalletDataContextValue,
} from "../../index";
import {
  MOCK_C_ADDRESS,
  createMockPlatformAdapter,
  makeApproval as makeBaseApproval,
} from "../../testing/platform-adapter";
import type { ApprovalRecord, ScopedTokenSummary } from "../../types";
import { setupFakeDom } from "../../testing/dom-shim";
import { formatActivityDate } from "../views/portfolio-view";

const WALLET_C = MOCK_C_ADDRESS;

function installDomEnv() {
  const dom = setupFakeDom();
  const root: Root = createRoot(dom.container as unknown as Element);

  return {
    root,
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
}

function makeApproval(id: string, status: ApprovalRecord["status"]): ApprovalRecord {
  return makeBaseApproval(id, {
    c_address: WALLET_C,
    status,
    asset_or_contract: WALLET_C,
  });
}

function makeToken(id: string, revokedAt: string | null = null): ScopedTokenSummary {
  return {
    token_id: id,
    label: `Agent ${id}`,
    c_address: WALLET_C,
    scopes: ["read:balances"],
    per_tx_limit_stroops: "250000000",
    daily_limit_stroops: "1000000000",
    daily_spent_or_pending_stroops: "0",
    allowed_recipients: [],
    allowed_contracts: [],
    expires_at: "2026-12-31T00:00:00Z",
    revoked_at: revokedAt,
    created_at: "2026-01-01T00:00:00Z",
  };
}

describe("hot view memoization", () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await env.cleanup();
  });

  it("reuses a single cached Intl.DateTimeFormat instance across formatActivityDate calls", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");

    const timestamps = [
      "2026-01-01T10:00:00Z",
      "2026-01-02T11:30:00Z",
      "2026-01-03T14:45:00Z",
      "2026-01-04T18:15:00Z",
      "2026-01-05T22:00:00Z",
    ];

    const results = timestamps.map((iso) => formatActivityDate(iso));
    for (const formatted of results) {
      expect(formatted.length).toBeGreaterThan(0);
    }
    expect(formatActivityDate("not-a-date")).toBe("");

    // Constructed lazily at most once across all rows and subsequent calls.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);

    const callsAfterFirstBatch = spy.mock.calls.length;
    for (const iso of timestamps) {
      formatActivityDate(iso);
    }
    expect(spy.mock.calls.length).toBe(callsAfterFirstBatch);
  });

  it("memoizes pendingApprovals, historyApprovals, and activeTokensCount in AgentsView", async () => {
    const initialTokens: ScopedTokenSummary[] = [
      makeToken("tok_active_1", null),
      makeToken("tok_revoked_1", "2026-01-02T00:00:00Z"),
    ];
    const tokensFilterSpy = vi.spyOn(initialTokens, "filter");

    const initialApprovals: ApprovalRecord[] = [
      makeApproval("apr_1", "PENDING_APPROVAL"),
      makeApproval("apr_2", "APPROVED_SETTLED"),
    ];
    const approvalsFilterSpy = vi.spyOn(initialApprovals, "filter");

    const adapter = createMockPlatformAdapter({
      navigation: {
        pathname: "/agents",
        push: vi.fn(),
        replace: vi.fn(),
      },
      services: {
        api: {
          listTokens: vi.fn(async () => initialTokens),
        },
        cryptoWorker: {
          signAdminProof: vi.fn(async () => ({
            address: WALLET_C,
            timestamp: 1_700_000_000,
            nonce: "nonce",
            signatureHex: "sig",
          })),
        },
      },
    });

    const actionsValue = {
      openFreezeModal: vi.fn(),
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    } as unknown as WalletActionsContextValue;

    const makeAuth = (isCompact: boolean): WalletAuthContextValue =>
      ({
        surface: "web",
        isCompact,
        status: "unlocked",
        identity: {
          c_address: WALLET_C,
          public_key_hex: "aa".repeat(32),
          public_key_sha256_hex: "bb".repeat(32),
          deploy_salt_hex: "cc".repeat(32),
          created_at: "2026-01-01T00:00:00Z",
        },
        autoLockMinutes: 15,
        wasmVersion: "0.1.0",
        health: null,
        endpoints: {
          apiUrl: "http://127.0.0.1:4000",
          rpcUrl: "https://rpc.example",
          webAppUrl: "http://localhost:3000",
        },
        factoryContractId: null,
        pulseContractId: null,
        relayerGAddress: null,
        onboardingCompletePending: false,
      }) as WalletAuthContextValue;

    const makeData = (approvals: ApprovalRecord[]): WalletDataContextValue => ({
      accountInfo: null,
      approvals,
      pendingCount: approvals.filter((a) => a.status === "PENDING_APPROVAL").length,
      activity: [],
      accountStatus: INITIAL_RESOURCE_STATUS,
      activityStatus: INITIAL_RESOURCE_STATUS,
      approvalsStatus: INITIAL_RESOURCE_STATUS,
    });

    const initialData = makeData(initialApprovals);
    approvalsFilterSpy.mockClear();

    const renderWith = async (auth: WalletAuthContextValue, data: WalletDataContextValue) => {
      await act(async () => {
        env.root.render(
          <PlatformAdapterProvider adapter={adapter}>
            <WalletAuthContext value={auth}>
              <WalletDataContext value={data}>
                <WalletActionsContext value={actionsValue}>
                  <AgentsView />
                </WalletActionsContext>
              </WalletDataContext>
            </WalletAuthContext>
          </PlatformAdapterProvider>,
        );
        await new Promise((r) => setTimeout(r, 20));
      });
    };

    await renderWith(makeAuth(false), initialData);

    // Initial render filters approvals twice (pending + history) and loaded tokens once.
    expect(approvalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);

    // Re-render AgentsView due to an unrelated auth prop change (isCompact)
    // with the same approvals and tokens references -> zero extra filter calls.
    await renderWith(makeAuth(true), initialData);
    expect(approvalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);

    // Update approvals to a new array -> new approvals array is filtered, tokens stay memoized.
    const nextApprovals: ApprovalRecord[] = [
      ...initialApprovals,
      makeApproval("apr_3", "PENDING_APPROVAL"),
    ];
    const nextApprovalsFilterSpy = vi.spyOn(nextApprovals, "filter");
    const nextData: WalletDataContextValue = {
      accountInfo: null,
      approvals: nextApprovals,
      pendingCount: 2,
      activity: [],
      accountStatus: INITIAL_RESOURCE_STATUS,
      activityStatus: INITIAL_RESOURCE_STATUS,
      approvalsStatus: INITIAL_RESOURCE_STATUS,
    };

    await renderWith(makeAuth(true), nextData);
    expect(nextApprovalsFilterSpy).toHaveBeenCalledTimes(2);
    expect(tokensFilterSpy).toHaveBeenCalledTimes(1);
  });
});
