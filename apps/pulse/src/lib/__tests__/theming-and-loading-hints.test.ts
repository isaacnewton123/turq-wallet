import { readFileSync } from "node:fs";
import { BrandLogoPicture } from "@turq/wallet-ui/primitives";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

function readTextFile(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const pulseIndexHtml = readTextFile("../../../index.html");
const pulseIndexCss = readTextFile("../../index.css");
const pulseAppTsx = readTextFile("../../App.tsx");
const walletUiBaseCss = readTextFile("../../../../../packages/wallet-ui/src/styles/base.css");
const walletUiA11yCss = readTextFile("../../../../../packages/wallet-ui/src/styles/a11y.css");
const walletUiCheckboxFiles = [
  "../../../../../packages/wallet-ui/src/components/compact-target.tsx",
  "../../../../../packages/wallet-ui/src/components/full-approval-screen.tsx",
  "../../../../../packages/wallet-ui/src/components/onboarding-studio.tsx",
  "../../../../../packages/wallet-ui/src/components/views/agent-pair-view.tsx",
  "../../../../../packages/wallet-ui/src/components/views/agents-view.tsx",
];

describe("TurqPulse and wallet-ui theming and loading hints", () => {
  it("declares light and dark theme-color meta tags matching --surface in apps/pulse/index.html", () => {
    expect(pulseIndexHtml).toMatch(
      /<meta\s+name="theme-color"\s+media="\(prefers-color-scheme:\s*light\)"\s+content="#f5f7fa"\s*\/>/,
    );
    expect(pulseIndexHtml).toMatch(
      /<meta\s+name="theme-color"\s+media="\(prefers-color-scheme:\s*dark\)"\s+content="#000000"\s*\/>/,
    );
    expect(pulseIndexHtml).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it("preloads the two self-hosted variable woff2 fonts with crossorigin in apps/pulse/index.html", () => {
    const fonts = [
      "/fonts/plus-jakarta-sans-400-normal.woff2",
      "/fonts/jetbrains-mono-400-normal.woff2",
    ];
    for (const href of fonts) {
      const escapedHref = href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const preloadRegex = new RegExp(
        `<link\\s+[^>]*rel="preload"[^>]*href="${escapedHref}"[^>]*as="font"[^>]*type="font/woff2"[^>]*crossorigin[^>]*/>`,
        "s",
      );
      expect(pulseIndexHtml, `Expected preload link for ${href}`).toMatch(preloadRegex);
    }
    expect(pulseIndexHtml).not.toContain("/fonts/plus-jakarta-sans-600-normal.woff2");
  });

  it("preconnects to Turq API and Stellar Testnet RPC origins with crossorigin in apps/pulse/index.html", () => {
    expect(pulseIndexHtml).toContain(
      '<link rel="preconnect" href="https://api.turqwallet.xyz" crossorigin />',
    );
    expect(pulseIndexHtml).toContain(
      '<link rel="preconnect" href="https://soroban-testnet.stellar.org" crossorigin />',
    );
  });

  it("inherits accent-color, ::selection, heading balance, touch-action, and scrollbar rules from wallet-ui base.css", () => {
    expect(pulseIndexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(pulseIndexCss).not.toContain("--surface:");
    expect(pulseIndexCss).not.toContain("::selection");
    expect(pulseIndexCss).not.toContain("touch-action:");
    expect(pulseIndexCss).not.toContain("scrollbar-color:");
    expect(walletUiBaseCss).toMatch(/:root\s*\{[^}]*accent-color:\s*var\(--primary\);/s);
    expect(walletUiBaseCss).toMatch(
      /::selection\s*\{[^}]*background-color:\s*var\(--primary\);[^}]*color:\s*var\(--on-primary\);/s,
    );
    expect(walletUiBaseCss).toMatch(/h1,\s*h2,\s*h3\s*\{[^}]*letter-spacing:\s*-0\.02em;/s);
    expect(walletUiBaseCss).toMatch(
      /h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\s*\{[^}]*text-wrap:\s*balance;/s,
    );
    expect(walletUiBaseCss).toMatch(/(?:^|\n)\s*p\s*\{[^}]*text-wrap:\s*pretty;/s);
    expect(walletUiBaseCss).toMatch(
      /button,\s*a,\s*\[role="button"\]\s*\{[^}]*touch-action:\s*manipulation;/s,
    );
    expect(walletUiBaseCss).toMatch(
      /html\s*\{[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--scrollbar-track\);[^}]*scrollbar-gutter:\s*stable;/s,
    );
    expect(walletUiBaseCss).toMatch(
      /@media\s*\(\s*prefers-contrast:\s*more\s*\)\s*\{[\s\S]*:root\s*\{[^}]*--scrollbar-thumb:\s*var\(--on-surface\);[^}]*--scrollbar-track:\s*var\(--surface\);/s,
    );
  });

  it("sets explicit dimensions and high fetchPriority on the TurqPulse header logo", () => {
    expect(pulseAppTsx).toMatch(
      /<BrandLogoPicture[^>]*alt="TurqPulse"[^>]*width=\{28\}[^>]*height=\{28\}[^>]*fetchPriority="high"[^>]*pictureClassName="shrink-0"[^>]*className="h-7 w-7 shrink-0 object-contain"/s,
    );

    const html = renderToStaticMarkup(
      createElement(BrandLogoPicture, {
        src: "/brand/dark-mode-logo.png",
        alt: "TurqPulse",
        width: 28,
        height: 28,
        fetchPriority: "high",
        pictureClassName: "shrink-0",
        className: "h-7 w-7 shrink-0 object-contain",
      }),
    );

    expect(html).toMatch(/^<picture class="shrink-0">.*<\/picture>$/);
    expect(html).toMatch(
      /<img[^>]*alt="TurqPulse"[^>]*width="28"[^>]*height="28"[^>]*fetchpriority="high"/i,
    );
  });

  it("declares global accent-color and ::selection in wallet-ui base.css without redundant checkbox accent classes", () => {
    expect(walletUiBaseCss).toMatch(/:root\s*\{[^}]*accent-color:\s*var\(--primary\);/s);
    expect(walletUiBaseCss).toMatch(
      /::selection\s*\{[^}]*background-color:\s*var\(--primary\);[^}]*color:\s*var\(--on-primary\);/s,
    );

    for (const file of walletUiCheckboxFiles) {
      const content = readTextFile(file);
      expect(content, `Expected no redundant accent-[var(--primary)] in ${file}`).not.toContain(
        "accent-[var(--primary)]",
      );
    }
  });

  it("declares text-scale meta tag in apps/pulse/index.html without root font-size overrides", () => {
    expect(pulseIndexHtml).toMatch(
      /<head>[\s\S]*?<meta\s+name="text-scale"\s+content="scale"\s*\/>[\s\S]*?<\/head>/,
    );

    const stylesheets = [
      { label: "apps/pulse/src/index.css", content: pulseIndexCss },
      { label: "packages/wallet-ui/src/styles/base.css", content: walletUiBaseCss },
    ];

    for (const { label, content } of stylesheets) {
      const css = content.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(css, `Expected no env(preferred-text-scale) in ${label}`).not.toMatch(
        /env\(\s*preferred-text-scale\b/i,
      );

      for (const match of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        const selectorList = match[1] ?? "";
        const declarations = match[2] ?? "";
        const selectors = selectorList
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const targetsRoot = selectors.some((selector) =>
          /^(?:html|:root)(?:[:[.#][^\s>+~]*|\([^)]*\))*$/i.test(selector),
        );
        if (targetsRoot) {
          expect(
            declarations,
            `Expected no root font-size override on "${selectorList.trim()}" in ${label}`,
          ).not.toMatch(/(?:^|[;\s])font-size\s*:/i);
        }
      }
    }
  });

  it("defines CSS logo visibility selectors in wallet-ui base.css and reduced-transparency sticky footer fallback in a11y.css", () => {
    expect(walletUiBaseCss).toMatch(/\.turq-brand-logo-light\s*\{[^}]*display:\s*inline-flex;/s);
    expect(walletUiBaseCss).toMatch(/\.turq-brand-logo-dark\s*\{[^}]*display:\s*none;/s);
    expect(walletUiBaseCss).toMatch(
      /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{[\s\S]*?\.turq-brand-logo-light\s*\{[^}]*display:\s*none;[^}]*\}[\s\S]*?\.turq-brand-logo-dark\s*\{[^}]*display:\s*inline-flex;/s,
    );
    expect(walletUiBaseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="dark"\]\)\s+\.turq-brand-logo-dark\s*\{[^}]*display:\s*inline-flex;/s,
    );
    expect(walletUiBaseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="light"\]\)\s+\.turq-brand-logo-light\s*\{[^}]*display:\s*inline-flex;/s,
    );

    expect(walletUiA11yCss).toMatch(
      /@media\s*\(\s*prefers-reduced-transparency:\s*reduce\s*\)\s*\{[\s\S]*?\.turq-sticky-footer\s*\{[^}]*background-color:\s*var\(--surface-card\);[^}]*backdrop-filter:\s*none;/s,
    );
  });
});
