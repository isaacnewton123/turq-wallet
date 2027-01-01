import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stroops from "@turq/wallet-core/stroops-format";
import {
  AgentsView,
  PlatformAdapterProvider,
  PortfolioView,
  SegmentedControl as IndexSegmentedControl,
  useRovingTablist,
  type PlatformAdapter,
  type PlatformImageProps,
  type PlatformLinkProps,
} from "../../index";
import { SegmentedControl as PrimitivesSegmentedControl } from "../../primitives";
import {
  FakeEvent,
  findElement,
  findElements,
  setupFakeDom,
  type FakeDomEnv,
} from "../../testing/dom-shim";
import { WalletTestProvider, type WalletTestSlices } from "../../testing/wallet-test-provider";
import { SegmentedControl } from "../segmented-control";

const currentDir = import.meta.dirname;
const walletUiRoot = resolve(currentDir, "../../..");
const repoRoot = resolve(walletUiRoot, "../..");

function TabsHarness({ active }: { active: "tokens" | "activity" }) {
  const tabs = useRovingTablist({
    items: ["tokens", "activity"] as const,
    value: active,
    onChange: vi.fn(),
    idPrefix: "test",
  });

  return (
    <SegmentedControl
      variant="tabs"
      ariaLabel="Wallet items"
      items={[
        {
          value: "tokens",
          label: "Tokens",
          active: active === "tokens",
          dataTestId: "tab-tokens",
          tabProps: tabs.getTabProps("tokens"),
          onSelect: vi.fn(),
        },
        {
          value: "activity",
          label: "Activity",
          active: active === "activity",
          dataTestId: "tab-activity",
          tabProps: tabs.getTabProps("activity"),
          onSelect: vi.fn(),
        },
      ]}
    />
  );
}

describe("SegmentedControl primitive", () => {
  it("is exported from index.ts and primitives.ts", () => {
    expect(IndexSegmentedControl).toBe(SegmentedControl);
    expect(PrimitivesSegmentedControl).toBe(SegmentedControl);
  });

  it("renders nav variant with aria-current='page', data-tour, and layout-stable 2px borders", () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        variant="nav"
        ariaLabel="Primary wallet navigation"
        items={[
          { key: "/", href: "/", label: "Wallet", active: false },
          {
            key: "/settings",
            href: "/settings",
            label: "Settings",
            active: true,
            dataTour: "nav-settings",
          },
        ]}
      />,
    );

    expect(html).toContain('<nav aria-label="Primary wallet navigation"');
    expect(html).toContain("bg-well");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('data-tour="nav-settings"');
    expect(html).toContain("turq-segment-active");
    expect(html).toContain("border-tab-active-border");
    expect(html).toMatch(/class="[^"]*border-2[^"]*border-transparent[^"]*"/);
  });

  it("renders tabs variant with role='tablist', single-row scrolling classes, shrink-0 tabs, and strips flex-wrap", () => {
    const html = renderToStaticMarkup(<TabsHarness active="tokens" />);

    expect(html).toContain('role="tablist" aria-label="Wallet items"');
    expect(html).toMatch(
      /role="tablist"[^>]*class="[^"]*flex-nowrap[^"]*overflow-x-auto[^"]*overscroll-x-contain[^"]*"/,
    );
    expect(html).toMatch(
      /<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*data-testid="tab-tokens"[^>]*turq-segment-active[^>]*shrink-0/,
    );
    expect(html).toMatch(
      /<button[^>]*role="tab"[^>]*aria-selected="false"[^>]*data-testid="tab-activity"[^>]*border-transparent[^>]*shrink-0/,
    );

    // Even if a caller passes flex-wrap on variant="tabs", it is stripped in favor of flex-nowrap
    function WrappedTabsHarness() {
      const tabs = useRovingTablist({
        items: ["a", "b"] as const,
        value: "a",
        onChange: vi.fn(),
      });
      return (
        <SegmentedControl
          variant="tabs"
          ariaLabel="Wrapped test"
          className="inline-flex max-w-full flex-wrap gap-1 rounded-full p-1"
          items={[
            {
              value: "a",
              label: "Tab A",
              active: true,
              tabProps: tabs.getTabProps("a"),
              onSelect: vi.fn(),
            },
            {
              value: "b",
              label: "Tab B",
              active: false,
              tabProps: tabs.getTabProps("b"),
              onSelect: vi.fn(),
            },
          ]}
        />
      );
    }

    const wrappedHtml = renderToStaticMarkup(<WrappedTabsHarness />);
    expect(wrappedHtml).toMatch(
      /role="tablist"[^>]*class="[^"]*flex-nowrap[^"]*overflow-x-auto[^"]*overscroll-x-contain/,
    );
    expect(wrappedHtml).not.toMatch(/role="tablist"[^>]*class="[^"]*\bflex-wrap\b/);
  });

  it("renders toggle variant with role='group' and aria-pressed", () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        variant="toggle"
        ariaLabel="Vault action"
        items={[
          {
            value: "deposit",
            label: "Deposit",
            active: true,
            dataTestId: "pulse-action-deposit",
            onSelect: vi.fn(),
          },
          {
            value: "withdraw",
            label: "Withdraw",
            active: false,
            dataTestId: "pulse-action-withdraw",
            onSelect: vi.fn(),
          },
        ]}
      />,
    );

    expect(html).toContain('role="group" aria-label="Vault action"');
    expect(html).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*data-testid="pulse-action-deposit"[^>]*turq-segment-active/,
    );
    expect(html).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*data-testid="pulse-action-withdraw"[^>]*border-transparent/,
    );
  });

  it("renders radio variant with fieldset, legend, sr-only radio inputs, and checked state", () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        variant="radio"
        name="appearance-theme"
        legend="Appearance theme"
        items={[
          {
            value: "system",
            label: "System",
            checked: false,
            dataTestId: "theme-option-system",
            inputAriaLabel: "System (Currently light)",
            onChange: vi.fn(),
          },
          {
            value: "light",
            label: "Light",
            checked: true,
            dataTestId: "theme-option-light",
            inputAriaLabel: "Light",
            onChange: vi.fn(),
          },
        ]}
      />,
    );

    expect(html).toContain("<fieldset");
    expect(html).toContain('<legend class="sr-only">Appearance theme</legend>');
    expect(html).toContain('data-testid="theme-option-light"');
    expect(html).toContain('type="radio"');
    expect(html).toContain('class="sr-only"');
    expect(html).toContain('checked="" value="light"');
    expect(html).toContain('aria-label="System (Currently light)"');
    expect(html).toContain("turq-segment-active");
    expect(html).toMatch(/class="[^"]*border-2[^"]*border-transparent[^"]*"/);
    expect(html).toContain("has-[:focus-visible]:outline-2");
    expect(html).toContain("has-[:focus-visible]:outline-offset-2");
    expect(html).toContain("has-[:focus-visible]:outline-primary");
    expect(html).not.toContain("focus-within:outline-");
  });

  it("replaces all raw bg-tab-active call sites across wallet-ui and apps/pulse", () => {
    const migratedFiles = [
      "packages/wallet-ui/src/components/wallet-shell.tsx",
      "packages/wallet-ui/src/components/agent-policy-fields.tsx",
      "packages/wallet-ui/src/components/views/portfolio-view.tsx",
      "packages/wallet-ui/src/components/views/agents-view.tsx",
      "packages/wallet-ui/src/components/views/settings-view.tsx",
      "apps/pulse/src/App.tsx",
    ];

    for (const relPath of migratedFiles) {
      const source = readFileSync(resolve(repoRoot, relPath), "utf8");
      expect(source, `${relPath} should use SegmentedControl`).toContain("SegmentedControl");
      expect(source, `${relPath} should not contain raw bg-tab-active`).not.toContain(
        "bg-tab-active",
      );
    }

    const agentPairSource = readFileSync(
      resolve(repoRoot, "packages/wallet-ui/src/components/views/agent-pair-view.tsx"),
      "utf8",
    );
    expect(agentPairSource).toContain("AgentPolicyFields");
    expect(agentPairSource).not.toContain("bg-tab-active");

    const pulseCss = readFileSync(resolve(repoRoot, "apps/pulse/src/index.css"), "utf8");
    expect(pulseCss).toContain(
      '@source "../../../packages/wallet-ui/src/components/segmented-control.tsx";',
    );
  });

  it("uses keyboard-only has-[:focus-visible] outlines instead of focus-within on radio pills", () => {
    const radioPillFiles = [
      "packages/wallet-ui/src/components/segmented-control.tsx",
      "packages/wallet-ui/src/components/views/audit-view.tsx",
    ];

    for (const relPath of radioPillFiles) {
      const source = readFileSync(resolve(repoRoot, relPath), "utf8");
      expect(source, `${relPath} should not contain focus-within:outline-`).not.toContain(
        "focus-within:outline-",
      );
      expect(source, `${relPath} should use has-[:focus-visible]:outline-2`).toContain(
        "has-[:focus-visible]:outline-2",
      );
    }
  });

  describe("mounted tab panels with hidden='until-found' and beforematch", () => {
    let dom: FakeDomEnv | null = null;
    let root: Root | null = null;

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      dom?.cleanup();
      dom = null;
    });

    function createViewAdapter(options?: {
      searchParams?: URLSearchParams;
      replace?: (href: string) => void;
    }): PlatformAdapter {
      return {
        navigation: {
          pathname: "/agents",
          searchParams: options?.searchParams ?? new URLSearchParams(),
          fullPath: "/agents",
          params: {},
          push: vi.fn(),
          replace: options?.replace ?? vi.fn(),
          Link: ({ href, children, ...rest }: PlatformLinkProps) =>
            createElement("a", { href, ...rest }, children),
          approvalHref: (id: string) => `/approve/${id}`,
          pairingHref: (id: string) => `/pair/${id}`,
        },
        surface: { surface: "extension", isCompact: true },
        assets: {
          resolveAssetUrl: (assetPath: string) => assetPath,
          Image: ({ alt, ...rest }: PlatformImageProps) => createElement("img", { alt, ...rest }),
        },
        services: {
          stroops,
          api: {
            listTokens: vi.fn(async () => [
              {
                token_id: "tok_1",
                label: "Claude Desktop",
                daily_limit_stroops: "1000000000",
                daily_spent_or_pending_stroops: "100000000",
                per_tx_limit_stroops: "250000000",
                expires_at: "2099-01-01T00:00:00Z",
                revoked_at: null,
              },
            ]),
          },
          cryptoWorker: {
            signAdminProof: vi.fn(async () => ({})),
          },
          runtime: {
            getWebAppUrl: () => "http://127.0.0.1:3000",
            getTurqApiBaseUrl: () => "http://127.0.0.1:4000",
            getStellarRpcUrl: () => "https://soroban-testnet.stellar.org",
          },
          formatActionableError: (err: unknown) => String(err),
        },
      } as unknown as PlatformAdapter;
    }

    const baseWallet = {
      surface: "extension",
      isCompact: true,
      identity: { c_address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" },
      accountInfo: {
        is_frozen: false,
        deployed: true,
        ml_dsa_public_key_hex: "aa",
        balances: [
          {
            sac_address: stroops.NATIVE_XLM_SAC_TESTNET,
            asset: "XLM",
            amount_stroops: "500000000",
          },
        ],
      },
      activity: [],
      approvals: [],
      openReceiveModal: vi.fn(),
      openFreezeModal: vi.fn(),
      refreshWalletState: vi.fn(async () => {}),
      announceNotice: vi.fn(),
    } as unknown as WalletTestSlices;

    it('keeps PortfolioView panels mounted with hidden="until-found" and switches tabs on beforematch', async () => {
      dom = setupFakeDom();
      root = createRoot(dom.container as unknown as Element);
      const adapter = createViewAdapter();

      await act(async () => {
        root?.render(
          createElement(
            PlatformAdapterProvider,
            { adapter },
            createElement(WalletTestProvider, { value: baseWallet }, createElement(PortfolioView)),
          ),
        );
      });

      const tablist = findElement(dom.container, (el) => el.getAttribute("role") === "tablist");
      expect(tablist?.className).toContain("flex-nowrap");
      expect(tablist?.className).toContain("overflow-x-auto");

      const tabs = findElements(dom.container, (el) => el.getAttribute("role") === "tab");
      const panels = findElements(dom.container, (el) => el.getAttribute("role") === "tabpanel");
      expect(tabs.length).toBe(2);
      expect(panels.length).toBe(2);

      const [tokensPanel, activityPanel] = panels;
      expect(tokensPanel?.hasAttribute("hidden")).toBe(false);
      // Tokens panel has focusable balance buttons -> omits tabIndex and carries no wrapper border class
      expect(tokensPanel?.hasAttribute("tabindex")).toBe(false);
      expect(tokensPanel?.className).toBe("");

      // Activity panel stays mounted with hidden="until-found" and omits tabIndex
      expect(activityPanel?.getAttribute("hidden")).toBe("until-found");
      expect(activityPanel?.hasAttribute("tabindex")).toBe(false);
      expect(activityPanel?.textContent).toContain("No activity yet");

      // Dispatching beforematch on inactive activity panel activates it and adds tabIndex="0" (empty panel has no focusable controls)
      await act(async () => {
        activityPanel?.dispatchEvent(new FakeEvent("beforematch", { bubbles: true }));
      });

      expect(tabs[0]?.getAttribute("aria-selected")).toBe("false");
      expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
      expect(tokensPanel?.getAttribute("hidden")).toBe("until-found");
      expect(tokensPanel?.hasAttribute("tabindex")).toBe(false);
      expect(activityPanel?.hasAttribute("hidden")).toBe(false);
      expect(activityPanel?.getAttribute("tabindex")).toBe("0");
    });

    it('keeps AgentsView on a single scrolling row with hidden="until-found" panels and updates URL query on beforematch', async () => {
      dom = setupFakeDom();
      root = createRoot(dom.container as unknown as Element);
      const replaceSpy = vi.fn();
      const adapter = createViewAdapter({ replace: replaceSpy });

      await act(async () => {
        root?.render(
          createElement(
            PlatformAdapterProvider,
            { adapter },
            createElement(WalletTestProvider, { value: baseWallet }, createElement(AgentsView)),
          ),
        );
      });

      const tablist = findElement(dom.container, (el) => el.getAttribute("role") === "tablist");
      expect(tablist?.className).toContain("flex-nowrap");
      expect(tablist?.className).toContain("overflow-x-auto");
      expect(tablist?.className).not.toContain("flex-wrap");

      const tabs = findElements(dom.container, (el) => el.getAttribute("role") === "tab");
      expect(tabs.length).toBe(3);
      for (const tab of tabs) {
        expect(tab.className).toContain("shrink-0");
      }

      const panels = findElements(dom.container, (el) => el.getAttribute("role") === "tabpanel");
      expect(panels.length).toBe(3);
      const [requestsPanel, connectedPanel, newPanel] = panels;

      expect(requestsPanel?.hasAttribute("hidden")).toBe(false);
      expect(connectedPanel?.getAttribute("hidden")).toBe("until-found");
      expect(connectedPanel?.textContent).toContain("Claude Desktop");
      expect(newPanel?.getAttribute("hidden")).toBe("until-found");
      expect(newPanel?.textContent).toContain("Connect an AI Assistant");

      // Dispatching beforematch on inactive "connected" panel invokes switchTab -> navigation.replace
      await act(async () => {
        connectedPanel?.dispatchEvent(new FakeEvent("beforematch", { bubbles: true }));
      });
      expect(replaceSpy).toHaveBeenCalledWith("/agents?tab=connected");
    });
  });
});
