export function extractBlockBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  const body = match?.[1];
  if (!body) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  return body;
}

export function extractBlock(css: string, selector: string): Record<string, string> {
  const body = extractBlockBody(css, selector);
  const tokens: Record<string, string> = {};
  const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let propMatch: RegExpExecArray | null;
  while ((propMatch = propRe.exec(body)) !== null) {
    const key = propMatch[1]?.trim();
    const val = propMatch[2]?.trim();
    if (key && val) {
      tokens[key] = val;
    }
  }
  return tokens;
}

export function parseLightDarkPair(value: string): [string, string] | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("light-dark(") || !trimmed.endsWith(")")) {
    return null;
  }
  const inner = trimmed.slice("light-dark(".length, -1);
  let depth = 0;
  let splitIndex = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      splitIndex = i;
      break;
    }
  }
  if (splitIndex === -1) return null;
  return [inner.slice(0, splitIndex).trim(), inner.slice(splitIndex + 1).trim()];
}

export function extractLightDarkThemes(rootTokens: Record<string, string>): {
  light: Record<string, string>;
  dark: Record<string, string>;
  pairCount: number;
} {
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  let pairCount = 0;
  for (const [key, value] of Object.entries(rootTokens)) {
    const pair = parseLightDarkPair(value);
    if (pair) {
      light[key] = pair[0];
      dark[key] = pair[1];
      pairCount += 1;
    }
  }
  return { light, dark, pairCount };
}

export function requireToken(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (!value) {
    throw new Error(`Missing CSS token "${name}"`);
  }
  return value;
}

export function parseHexColor(hex: string): [number, number, number] {
  const match = hex.match(/^#([0-9a-f]{6})$/i);
  const value = match?.[1];
  if (!value) {
    throw new Error(`Expected 6-digit hex color, received "${hex}"`);
  }
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex);
  const toLinear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
