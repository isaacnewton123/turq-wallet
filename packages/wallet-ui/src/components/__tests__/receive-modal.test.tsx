import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateQrMatrix } from "@turq/wallet-core/qr";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_SRC_DIR = path.resolve(__dirname, "../..");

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
    const matrix = await generateQrMatrix(
      "CC7FHKONJUHQI4WORQ5EUFMYOCJ27W4P5ROEFXI3UTDQYVRL2FGUCB2Z",
    );
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.margin).toBe(2);
    expect(matrix.rows).toHaveLength(matrix.size);
    const darkCount = matrix.rows.flat().filter(Boolean).length;
    expect(darkCount).toBeGreaterThan(100);
  });
});
