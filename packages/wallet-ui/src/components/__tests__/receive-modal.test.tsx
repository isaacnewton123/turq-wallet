import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateQrMatrix } from "@turq/wallet-core/qr";
import { PlatformAdapterProvider, ReceiveModal } from "../../index";
import { findElement } from "../../testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "../../testing/mount-harness";
import { createMockPlatformAdapter, makeIdentity } from "../../testing/platform-adapter";
import { WalletTestProvider, createWalletTestSlices } from "../../testing/wallet-test-provider";

const __dirname = import.meta.dirname;
const UI_SRC_DIR = path.resolve(__dirname, "../..");
const WALLET_C = "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z";

function listTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      results.push(...listTsFiles(fullPath));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("ReceiveModal declarative QR rendering", () => {
  it("contains zero dangerouslySetInnerHTML sinks across packages/wallet-ui", () => {
    const files = listTsFiles(UI_SRC_DIR);
    const matches = files.filter((file) =>
      fs.readFileSync(file, "utf8").includes("dangerouslySetInnerHTML"),
    );
    expect(matches).toEqual([]);
  });

  it("generates a valid QR matrix suitable for declarative SVG path rendering", async () => {
    const matrix = await generateQrMatrix(WALLET_C);
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.margin).toBe(2);
    expect(matrix.rows).toHaveLength(matrix.size);
    const darkCount = matrix.rows.flat().filter(Boolean).length;
    expect(darkCount).toBeGreaterThan(100);
  });
});

describe("ReceiveModal in-modal copy feedback and link target sizing", () => {
  let dom: FakeDomMountEnv<Root>;

  beforeEach(() => {
    vi.useFakeTimers();
    dom = createFakeDomMount({ createRoot, act });
  });

  afterEach(async () => {
    await dom.cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps copy feedback inside the modal without calling announceNotice and uses touch-target-24 on the StellarExpert link", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const announceNotice = vi.fn();

    await act(async () => {
      dom.root.render(
        <PlatformAdapterProvider adapter={createMockPlatformAdapter()}>
          <WalletTestProvider
            value={createWalletTestSlices({
              identity: makeIdentity(WALLET_C),
              receiveModalOpen: true,
              announceNotice,
            })}
          >
            <ReceiveModal />
          </WalletTestProvider>
        </PlatformAdapterProvider>,
      );
      await Promise.resolve();
    });

    const dialog = findElement(dom.container, (el) => el.tagName === "DIALOG");
    expect(dialog).not.toBeNull();

    const copyButton = findElement(
      dialog!,
      (el) => el.tagName === "BUTTON" && el.textContent.includes("Copy address"),
    );
    const liveStatus = findElement(dialog!, (el) => el.getAttribute("role") === "status");
    const explorerLink = findElement(
      dialog!,
      (el) => el.tagName === "A" && el.textContent.includes("View on StellarExpert"),
    );

    expect(copyButton).not.toBeNull();
    expect(liveStatus).not.toBeNull();
    expect(liveStatus?.getAttribute("aria-live")).toBe("polite");
    expect(liveStatus?.getAttribute("aria-atomic")).toBe("true");
    expect(liveStatus?.textContent).toBe("");

    expect(explorerLink).not.toBeNull();
    expect(explorerLink?.className).toContain("touch-target-24");
    expect(explorerLink?.textContent.trim()).toBe("View on StellarExpert");
    expect(explorerLink?.getAttribute("target")).toBe("_blank");
    expect(explorerLink?.getAttribute("rel")).toBe("noopener noreferrer");

    // First click succeeds -> in-modal label and live region update, zero global toasts
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(WALLET_C);
    expect(copyButton!.getAttribute("data-copy-status")).toBe("copied");
    expect(copyButton!.textContent).toContain("Address copied");
    expect(liveStatus!.textContent).toBe("Wallet address copied.");
    expect(announceNotice).not.toHaveBeenCalled();

    // Repeat click toggles trailing no-break space so screen readers re-announce
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });
    expect(copyButton!.getAttribute("data-copy-status")).toBe("copied");
    expect(liveStatus!.textContent).toBe("Wallet address copied.\u00A0");
    expect(announceNotice).not.toHaveBeenCalled();

    // Clipboard denial -> in-modal error label and live region update, zero global toasts
    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });
    expect(copyButton!.getAttribute("data-copy-status")).toBe("error");
    expect(copyButton!.textContent).toContain("Copy failed");
    expect(liveStatus!.textContent.trim()).toBe(
      "Could not copy wallet address. Select and copy it manually.",
    );
    expect(announceNotice).not.toHaveBeenCalled();
  });
});
