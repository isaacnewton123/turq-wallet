import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExtensionImage } from "@/components/extension-platform-provider";

describe("ExtensionImage", () => {
  it("forwards preload={true} as fetchpriority='high' on the rendered img element", () => {
    const html = renderToStaticMarkup(
      <ExtensionImage
        src="/brand/dark-mode-logo.png"
        alt="Turq Wallet"
        width={28}
        height={28}
        preload
        className="h-7 w-7"
        data-testid="brand-logo"
      />,
    );

    expect(html).toContain('src="/brand/dark-mode-logo.png"');
    expect(html).toContain('alt="Turq Wallet"');
    expect(html).toContain('width="28"');
    expect(html).toContain('height="28"');
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
    expect(html).toContain('data-testid="brand-logo"');
  });

  it("omits fetchPriority when preload is false or undefined", () => {
    const withoutPreload = renderToStaticMarkup(
      <ExtensionImage src="/brand/light-mode-logo.png" alt="Turq Wallet" width={28} height={28} />,
    );
    const withPreloadFalse = renderToStaticMarkup(
      <ExtensionImage
        src="/brand/light-mode-logo.png"
        alt="Turq Wallet"
        width={28}
        height={28}
        preload={false}
      />,
    );

    expect(withoutPreload).not.toMatch(/fetchpriority/i);
    expect(withPreloadFalse).not.toMatch(/fetchpriority/i);
  });

  it("renders a picture element with AVIF and WebP density sources for brand logos", () => {
    const html = renderToStaticMarkup(
      <ExtensionImage
        src="/brand/dark-mode-logo.png"
        alt="Turq Wallet"
        width={28}
        height={28}
        preload
        className="h-7 w-7"
        data-testid="brand-logo"
      />,
    );

    expect(html).toMatch(/^<picture>.*<\/picture>$/);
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
    expect(html).toContain('data-testid="brand-logo"');
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
  });

  it("preserves extension runtime URL prefixes in picture source srcSets", () => {
    const html = renderToStaticMarkup(
      <ExtensionImage
        src="chrome-extension://test-extension-id/brand/light-mode-logo.png"
        alt="Turq Wallet"
        width={28}
        height={28}
      />,
    );

    expect(html).toContain(
      'srcSet="chrome-extension://test-extension-id/brand/light-mode-logo-64.avif 1x, chrome-extension://test-extension-id/brand/light-mode-logo-128.avif 2x"',
    );
    expect(html).toContain(
      'srcSet="chrome-extension://test-extension-id/brand/light-mode-logo-64.webp 1x, chrome-extension://test-extension-id/brand/light-mode-logo-128.webp 2x"',
    );
    expect(html).toContain('src="chrome-extension://test-extension-id/brand/light-mode-logo.png"');
  });

  it("renders a plain img without picture when no modern variants exist", () => {
    const html = renderToStaticMarkup(
      <ExtensionImage src="/icon/32.png" alt="Extension icon" width={32} height={32} />,
    );

    expect(html).not.toContain("<picture>");
    expect(html).not.toContain("<source");
    expect(html).toContain('src="/icon/32.png"');
  });
});
