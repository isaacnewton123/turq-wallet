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
});
