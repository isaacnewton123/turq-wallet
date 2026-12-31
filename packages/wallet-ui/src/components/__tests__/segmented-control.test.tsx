import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SegmentedControl as IndexSegmentedControl, useRovingTablist } from "../../index";
import { SegmentedControl as PrimitivesSegmentedControl } from "../../primitives";
import { SegmentedControl } from "../segmented-control";

const currentDir = dirname(fileURLToPath(import.meta.url));
const walletUiRoot = resolve(currentDir, "../../..");
const repoRoot = resolve(walletUiRoot, "../..");

const packageJson = JSON.parse(readFileSync(resolve(walletUiRoot, "package.json"), "utf8")) as {
  exports: Record<string, string>;
};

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
  it("is exported from index.ts, primitives.ts, and package.json ./segmented-control", () => {
    expect(IndexSegmentedControl).toBe(SegmentedControl);
    expect(PrimitivesSegmentedControl).toBe(SegmentedControl);
    expect(packageJson.exports["./segmented-control"]).toBe(
      "./src/components/segmented-control.tsx",
    );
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

  it("renders tabs variant with role='tablist', role='tab', aria-selected, and .turq-segment-active", () => {
    const html = renderToStaticMarkup(<TabsHarness active="tokens" />);

    expect(html).toContain('role="tablist" aria-label="Wallet items"');
    expect(html).toMatch(
      /<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*data-testid="tab-tokens"[^>]*turq-segment-active/,
    );
    expect(html).toMatch(
      /<button[^>]*role="tab"[^>]*aria-selected="false"[^>]*data-testid="tab-activity"[^>]*border-transparent/,
    );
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
});
