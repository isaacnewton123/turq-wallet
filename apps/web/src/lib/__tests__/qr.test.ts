import { describe, expect, it } from "vitest";
import { generateQrMatrix } from "@turq/wallet-core";

describe("QR generators", () => {
  it("produces a structured boolean QR matrix for a 56-character C... address and rejects empty input", async () => {
    const matrix = await generateQrMatrix(
      "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z",
    );
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.margin).toBe(2);
    expect(matrix.rows).toHaveLength(matrix.size);
    for (const row of matrix.rows) {
      expect(row).toHaveLength(matrix.size);
    }
    // Top-left finder pattern corner is always dark.
    expect(matrix.rows[0]?.[0]).toBe(true);
    await expect(generateQrMatrix("   ")).rejects.toThrow();
  });
});
