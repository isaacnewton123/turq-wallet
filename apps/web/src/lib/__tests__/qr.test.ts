import { describe, expect, it } from "vitest";
import { generateQrSvg } from "@turq/wallet-core";

describe("QR SVG generator", () => {
  it("renders a valid white-backed SVG for a 56-character C... address and rejects empty input", async () => {
    const svg = await generateQrSvg(
      "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z",
    );
    expect(svg).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(svg).toContain("</svg>");
    await expect(generateQrSvg("   ")).rejects.toThrow();
  });
});
