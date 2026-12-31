import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const currentDir = import.meta.dirname;
const pulseSrcDir = resolve(currentDir, "../..");
const pulseIndexCssPath = resolve(pulseSrcDir, "index.css");
const walletUiBaseCssPath = resolve(pulseSrcDir, "../../../packages/wallet-ui/src/styles/base.css");
const walletUiFontsCssPath = resolve(
  pulseSrcDir,
  "../../../packages/wallet-ui/src/styles/fonts.css",
);
const walletUiFontsAssetsDir = resolve(pulseSrcDir, "../../../packages/wallet-ui/assets/fonts");

// WOFF2 specification Table 1: Known Table Tags (indices 0..62)
const WOFF2_KNOWN_TABLE_TAGS = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
] as const;

function readUIntBase128(bytes: Uint8Array, startOffset: number): [number, number] {
  let accum = 0;
  let offset = startOffset;
  for (let i = 0; i < 5; i += 1) {
    const byte = bytes[offset];
    if (byte === undefined) {
      throw new Error("Unexpected EOF while reading WOFF2 UIntBase128");
    }
    offset += 1;
    if (i === 0 && byte === 0x80) {
      throw new Error("Invalid leading zero in WOFF2 UIntBase128");
    }
    if ((accum & 0xfe000000) !== 0) {
      throw new Error("Overflow while reading WOFF2 UIntBase128");
    }
    accum = (accum << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return [accum, offset];
    }
  }
  throw new Error("WOFF2 UIntBase128 exceeded 5 bytes");
}

function parseWoff2TableDirectory(bytes: Uint8Array): { signature: string; tables: string[] } {
  if (bytes.byteLength < 48) {
    throw new Error("File is smaller than the 48-byte WOFF2 header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  const numTables = view.getUint16(12, false);

  let offset = 48;
  const tables: string[] = [];
  for (let i = 0; i < numTables; i += 1) {
    const flags = bytes[offset];
    if (flags === undefined) {
      throw new Error("Unexpected EOF while reading WOFF2 table directory");
    }
    offset += 1;

    const tagIndex = flags & 0x3f;
    let tag: string;
    if (tagIndex === 63) {
      tag = String.fromCharCode(
        bytes[offset]!,
        bytes[offset + 1]!,
        bytes[offset + 2]!,
        bytes[offset + 3]!,
      );
      offset += 4;
    } else {
      const knownTag = WOFF2_KNOWN_TABLE_TAGS[tagIndex];
      if (!knownTag) {
        throw new Error(`Unknown WOFF2 table tag index: ${tagIndex}`);
      }
      tag = knownTag;
    }

    [, offset] = readUIntBase128(bytes, offset);
    const transformVersion = (flags >> 6) & 0x03;
    if (tag === "glyf" || tag === "loca") {
      if (transformVersion === 0) {
        [, offset] = readUIntBase128(bytes, offset);
      }
    } else if (transformVersion !== 0) {
      [, offset] = readUIntBase128(bytes, offset);
    }

    tables.push(tag);
  }

  return { signature, tables };
}

function collectNonTestSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectNonTestSourceFiles(fullPath));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.includes(".test.") &&
      !entry.name.includes(".spec.")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Pulse rem typography tokens and font stability", () => {
  const css = readFileSync(pulseIndexCssPath, "utf8");
  const sharedBaseCss = readFileSync(walletUiBaseCssPath, "utf8");
  const sharedFontsCss = readFileSync(walletUiFontsCssPath, "utf8");

  it("imports shared base.css for rem typography tokens instead of duplicating them", () => {
    expect(css).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(css).not.toContain("--text-3xs:");
    expect(sharedBaseCss).toContain("--text-3xs: 0.5625rem;");
    expect(sharedBaseCss).toContain("--text-2xs: 0.625rem;");
    expect(sharedBaseCss).toContain("--text-caption: 0.6875rem;");
    expect(sharedBaseCss).toContain("--text-display-sm: 1.75rem;");
    expect(sharedBaseCss).toContain("--text-display-md: 2rem;");
    expect(sharedBaseCss).toContain("--text-display-lg: 2.75rem;");
  });

  it("imports shared @turq/wallet-ui/styles/fonts.css with Plus Jakarta Sans 400 700 and JetBrains Mono 400 700 declarations", () => {
    expect(css).toContain('@import "@turq/wallet-ui/styles/fonts.css";');
    expect(css).not.toContain("@font-face");

    const plusJakartaRules = sharedFontsCss.match(
      /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*\}/g,
    );
    expect(plusJakartaRules).toHaveLength(1);
    expect(sharedFontsCss).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*font-weight:\s*400\s+700;[^}]*plus-jakarta-sans-400-normal\.woff2/,
    );
    expect(sharedFontsCss).not.toContain("plus-jakarta-sans-600-normal.woff2");
    expect(sharedFontsCss).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"JetBrains Mono";[^}]*font-weight:\s*400\s+700;[^}]*jetbrains-mono-400-normal\.woff2/,
    );
  });

  it("ships variable WOFF2 binaries with fvar and gvar tables for both bundled fonts", () => {
    for (const fileName of [
      "plus-jakarta-sans-400-normal.woff2",
      "jetbrains-mono-400-normal.woff2",
    ]) {
      const fontBytes = readFileSync(join(walletUiFontsAssetsDir, fileName));
      const { signature, tables } = parseWoff2TableDirectory(fontBytes);
      expect(signature, `${fileName} must have a valid wOF2 signature`).toBe("wOF2");
      expect(tables, `${fileName} must include an fvar variable font table`).toContain("fvar");
      expect(tables, `${fileName} must include a gvar glyph variations table`).toContain("gvar");
    }
  });

  it("inherits font-size-adjust: from-font on html, body and .font-mono from shared base.css", () => {
    expect(css).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(sharedBaseCss).toMatch(/html,\s*body\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(sharedBaseCss).toMatch(/\.font-mono\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(css).not.toContain("font-size-adjust");
  });

  it("contains zero hardcoded text-[...px] utilities in non-test Pulse source files", () => {
    const pixelFontRegex = /\btext-\[\d+(?:\.\d+)?px\]/g;
    const offenders: string[] = [];

    for (const filePath of collectNonTestSourceFiles(pulseSrcDir)) {
      const content = readFileSync(filePath, "utf8");
      const matches = content.match(pixelFontRegex);
      if (matches) {
        offenders.push(`${filePath}: ${matches.join(", ")}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
