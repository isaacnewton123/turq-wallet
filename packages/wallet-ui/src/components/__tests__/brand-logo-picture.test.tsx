import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlatformAdapterProvider } from "../../context/platform-adapter";
import { createMockPlatformAdapter } from "../../testing/platform-adapter";
import { BrandLogo } from "../brand-logo";
import { BrandLogoPicture, resolveBrandLogoPictureSources } from "../brand-logo-picture";

function readSourceFile(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("resolveBrandLogoPictureSources", () => {
  it("matches dark and light brand logo PNG paths and preserves URL prefixes", () => {
    expect(resolveBrandLogoPictureSources("/brand/dark-mode-logo.png")).toEqual({
      base: "/brand/dark-mode-logo",
      avifSrcSet: "/brand/dark-mode-logo-64.avif 1x, /brand/dark-mode-logo-128.avif 2x",
      webpSrcSet: "/brand/dark-mode-logo-64.webp 1x, /brand/dark-mode-logo-128.webp 2x",
      pngSrcSet: "/brand/dark-mode-logo-64.png 1x, /brand/dark-mode-logo.png 2x",
      fallbackSrc: "/brand/dark-mode-logo.png",
    });

    expect(
      resolveBrandLogoPictureSources("chrome-extension://ext-id/brand/light-mode-logo.png"),
    ).toEqual({
      base: "chrome-extension://ext-id/brand/light-mode-logo",
      avifSrcSet:
        "chrome-extension://ext-id/brand/light-mode-logo-64.avif 1x, chrome-extension://ext-id/brand/light-mode-logo-128.avif 2x",
      webpSrcSet:
        "chrome-extension://ext-id/brand/light-mode-logo-64.webp 1x, chrome-extension://ext-id/brand/light-mode-logo-128.webp 2x",
      pngSrcSet:
        "chrome-extension://ext-id/brand/light-mode-logo-64.png 1x, chrome-extension://ext-id/brand/light-mode-logo.png 2x",
      fallbackSrc: "chrome-extension://ext-id/brand/light-mode-logo.png",
    });
  });

  it("returns null for non-brand image paths", () => {
    expect(resolveBrandLogoPictureSources("/icon/32.png")).toBeNull();
    expect(resolveBrandLogoPictureSources("/brand/dark-mode-logo-64.png")).toBeNull();
    expect(resolveBrandLogoPictureSources("/brand/other-logo.png")).toBeNull();
  });
});

describe("BrandLogoPicture", () => {
  it("renders AVIF, WebP, and PNG sources with optional pictureClassName and fetchPriority", () => {
    const html = renderToStaticMarkup(
      <BrandLogoPicture
        src="/brand/dark-mode-logo.png"
        alt="TurqPulse"
        width={28}
        height={28}
        fetchPriority="high"
        pictureClassName="shrink-0"
        className="h-7 w-7 shrink-0 object-contain"
        data-testid="pulse-logo"
      />,
    );

    expect(html).toMatch(/^<picture class="shrink-0">.*<\/picture>$/);
    expect(html).toContain(
      '<source type="image/avif" srcSet="/brand/dark-mode-logo-64.avif 1x, /brand/dark-mode-logo-128.avif 2x"/>',
    );
    expect(html).toContain(
      '<source type="image/webp" srcSet="/brand/dark-mode-logo-64.webp 1x, /brand/dark-mode-logo-128.webp 2x"/>',
    );
    expect(html).toContain('src="/brand/dark-mode-logo.png"');
    expect(html).toContain(
      'srcSet="/brand/dark-mode-logo-64.png 1x, /brand/dark-mode-logo.png 2x"',
    );
    expect(html).toContain('alt="TurqPulse"');
    expect(html).toContain('width="28"');
    expect(html).toContain('height="28"');
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
    expect(html).toContain('class="h-7 w-7 shrink-0 object-contain"');
    expect(html).toContain('data-testid="pulse-logo"');
  });

  it("omits picture class and fetchPriority when not provided", () => {
    const html = renderToStaticMarkup(
      <BrandLogoPicture
        src="/brand/light-mode-logo.png"
        alt="Turq Wallet"
        width={28}
        height={28}
      />,
    );

    expect(html).toMatch(/^<picture>.*<\/picture>$/);
    expect(html).not.toMatch(/fetchpriority/i);
  });

  it("falls back to a plain img when src is not a brand logo PNG path", () => {
    const html = renderToStaticMarkup(
      <BrandLogoPicture src="/icon/32.png" alt="Icon" width={32} height={32} />,
    );

    expect(html).not.toContain("<picture");
    expect(html).not.toContain("<source");
    expect(html).toContain('src="/icon/32.png"');
  });
});

describe("BrandLogo CSS-switched light and dark variants", () => {
  it("renders both light and dark logo variants inside CSS-toggled spans during SSR without useTurqTheme", () => {
    const brandLogoSource = readSourceFile("../brand-logo.tsx");
    expect(brandLogoSource).not.toContain("useTurqTheme");

    const adapter = createMockPlatformAdapter({
      surface: { surface: "web", isCompact: false },
    });
    const html = renderToStaticMarkup(
      <PlatformAdapterProvider adapter={adapter}>
        <BrandLogo size={28} />
      </PlatformAdapterProvider>,
    );

    expect(html.match(/data-testid="brand-logo-img"/g) ?? []).toHaveLength(1);
    expect(html).toMatch(
      /<span class="turq-brand-logo-light[^"]*">[\s\S]*?data-testid="brand-logo-img-light"[\s\S]*?src="\/brand\/light-mode-logo\.png"[\s\S]*?<\/span>/,
    );
    expect(html).toMatch(
      /<span class="turq-brand-logo-dark[^"]*">[\s\S]*?data-testid="brand-logo-img-dark"[\s\S]*?src="\/brand\/dark-mode-logo\.png"[\s\S]*?<\/span>/,
    );
  });

  it("defines CSS logo visibility selectors in base.css for system dark mode and explicit color-scheme overrides", () => {
    const baseCss = readSourceFile("../../styles/base.css");

    expect(baseCss).toMatch(/\.turq-brand-logo-light\s*\{[^}]*display:\s*inline-flex;/s);
    expect(baseCss).toMatch(/\.turq-brand-logo-dark\s*\{[^}]*display:\s*none;/s);
    expect(baseCss).toMatch(
      /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{[\s\S]*?\.turq-brand-logo-light\s*\{[^}]*display:\s*none;[^}]*\}[\s\S]*?\.turq-brand-logo-dark\s*\{[^}]*display:\s*inline-flex;/s,
    );
    expect(baseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="dark"\]\)\s+\.turq-brand-logo-light\s*\{[^}]*display:\s*none;/s,
    );
    expect(baseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="dark"\]\)\s+\.turq-brand-logo-dark\s*\{[^}]*display:\s*inline-flex;/s,
    );
    expect(baseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="light"\]\)\s+\.turq-brand-logo-light\s*\{[^}]*display:\s*inline-flex;/s,
    );
    expect(baseCss).toMatch(
      /:root:has\(>\s*head\s*>\s*meta\[name="color-scheme"\]\[content="light"\]\)\s+\.turq-brand-logo-dark\s*\{[^}]*display:\s*none;/s,
    );
  });

  it("defines an opaque prefers-reduced-transparency override for .turq-sticky-footer in a11y.css", () => {
    const a11yCss = readSourceFile("../../styles/a11y.css");
    const approvalScreen = readSourceFile("../full-approval-screen.tsx");

    expect(approvalScreen).toContain("turq-sticky-footer");
    expect(approvalScreen).not.toContain("bg-card/95");
    expect(approvalScreen).not.toContain("backdrop-blur");

    expect(a11yCss).toMatch(/\.turq-sticky-footer\s*\{[^}]*backdrop-filter:\s*blur\([^)]+\);/s);
    expect(a11yCss).toMatch(
      /@media\s*\(\s*prefers-reduced-transparency:\s*reduce\s*\)\s*\{[\s\S]*?\.turq-sticky-footer\s*\{[^}]*background-color:\s*var\(--surface-card\);[^}]*backdrop-filter:\s*none;/s,
    );
  });
});
