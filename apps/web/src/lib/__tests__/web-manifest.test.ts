import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface WebAppManifest {
  id?: string;
  name?: string;
  short_name?: string;
  description?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  theme_color?: string;
  background_color?: string;
  icons?: ManifestIcon[];
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(__dirname, "../../..");
const appDir = join(webDir, "src/app");
const publicDir = join(webDir, "public");
const manifestPath = join(appDir, "manifest.json");
const layoutPath = join(appDir, "layout.tsx");

function readManifest(): WebAppManifest {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as WebAppManifest;
}

function extractLayoutDescription(): string {
  const layoutSource = readFileSync(layoutPath, "utf8");
  const match = layoutSource.match(
    /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?description\s*:\s*"([^"]+)"/,
  );
  if (!match) {
    throw new Error("Root layout.tsx must define a static metadata.description string");
  }
  return match[1];
}

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buffer = readFileSync(filePath);
  const pngSignature = buffer.subarray(0, 8);
  expect(pngSignature.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
    true,
  );
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

describe("Web App Manifest identity and icons", () => {
  it("declares explicit root identity, launch URL, scope, and description matching layout.tsx", () => {
    const manifest = readManifest();
    const layoutDescription = extractLayoutDescription();

    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.name).toBe("Turq Wallet");
    expect(manifest.short_name).toBe("Turq");
    expect(manifest.description).toBe(layoutDescription);
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toBe("#0b0f14");
    expect(manifest.background_color).toBe("#0b0f14");
  });

  it("declares separate 'any' and 'maskable' 192x192 and 512x512 PNG icon entries", () => {
    const manifest = readManifest();
    const icons = manifest.icons ?? [];

    expect(icons.length).toBeGreaterThanOrEqual(4);

    for (const icon of icons) {
      expect(icon.purpose).not.toMatch(/\bany\b.*\bmaskable\b|\bmaskable\b.*\bany\b/);
    }

    for (const purpose of ["any", "maskable"] as const) {
      for (const sizes of ["192x192", "512x512"] as const) {
        const match = icons.find(
          (icon) => icon.purpose === purpose && icon.sizes === sizes && icon.type === "image/png",
        );
        expect(match).toBeDefined();
      }
    }
  });

  it("references existing PNG files in apps/web/public matching declared icon sizes", () => {
    const manifest = readManifest();
    const icons = manifest.icons ?? [];

    expect(icons.length).toBeGreaterThan(0);

    for (const icon of icons) {
      expect(icon.src.startsWith("/")).toBe(true);
      const assetPath = join(publicDir, icon.src.slice(1));
      expect(existsSync(assetPath)).toBe(true);

      if (icon.type === "image/png") {
        const { width, height } = readPngDimensions(assetPath);
        expect(`${width}x${height}`).toBe(icon.sizes);
      }
    }
  });
});
