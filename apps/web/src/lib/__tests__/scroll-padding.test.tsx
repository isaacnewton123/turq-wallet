import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../../app/globals.css");

describe("apps/web CSS entrypoint", () => {
  it("imports @turq/wallet-ui/styles/base.css in globals.css", () => {
    const globalsCss = readFileSync(globalsCssPath, "utf8");
    expect(globalsCss).toContain('@import "@turq/wallet-ui/styles/base.css"');
  });
});
