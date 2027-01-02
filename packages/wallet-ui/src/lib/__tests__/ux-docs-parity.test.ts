import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES,
  FLUID_BUTTON_SIZE_CLASSES,
} from "../../components/fluid-button";
import { SEGMENTED_TABLIST_SCROLL_CLASS } from "../../components/segmented-control";

const currentDir = import.meta.dirname;
const repoRoot = resolve(currentDir, "../../../../..");

const UX_DOC_PATH = "docs/ux-and-design-system.md";
const DAPP_DOC_PATH = "docs/dapp-integration.md";
const MINTLIFY_DAPP_DOC_PATH = "mintlify/dapp-integration.mdx";
const MINTLIFY_QUICKSTART_DOC_PATH = "mintlify/quickstart.mdx";
const MINTLIFY_ARCHITECTURE_DOC_PATH = "mintlify/architecture.mdx";
const MINTLIFY_RECOVERY_DOC_PATH = "mintlify/smart-accounts-and-recovery.mdx";
const BASE_CSS_PATH = "packages/wallet-ui/src/styles/base.css";
const A11Y_CSS_PATH = "packages/wallet-ui/src/styles/a11y.css";
const PRIMITIVES_PATH = "packages/wallet-ui/src/primitives.ts";
const SEMANTIC_HTML_TEST_PATH =
  "packages/wallet-ui/src/components/__tests__/semantic-html.test.tsx";
const FULL_APPROVAL_SCREEN_PATH = "packages/wallet-ui/src/components/full-approval-screen.tsx";
const WALLET_TOUR_PATH = "packages/wallet-ui/src/components/wallet-tour.tsx";
const RECOVERY_PHRASE_MODAL_PATH = "packages/wallet-ui/src/components/recovery-phrase-modal.tsx";
const PULSE_INDEX_CSS_PATH = "apps/pulse/src/index.css";
const PULSE_APP_PATH = "apps/pulse/src/App.tsx";
const VIEWS_DIR_PATH = "packages/wallet-ui/src/components/views";
const PACKAGE_JSON_PATH = "packages/wallet-ui/package.json";
const PACKAGE_PREFIX = "@turq/wallet-ui";
const PACKAGE_DIR_PREFIX = "packages/wallet-ui/";

const DELETED_UI_SYMBOLS = ["ShellReceiveButton", "SorobanAuthRiskBanners"] as const;
const REQUIRED_DOC_SYMBOLS = [
  "FullReviewGateScaffold",
  "TechDetailsList",
  "LiveAnnouncerProvider",
  "@turq/wallet-ui/theme-bootstrap",
  "InspectableAddress",
  "RecoveryPhraseGrid",
  "ResetWalletModal",
  "ActionRetryBanner",
  "FocusRecoveryBoundary",
  "ACTION_RETRY_BANNER_DIALOG_CLASS",
  "responsiveMode",
  "status-banner-focus-guardrail.test.ts",
  "pulse-connect-dialog",
  "validateSafeReturnTo",
] as const;

const REQUIRED_NAMED_CONTAINERS = [
  "@container/wallet",
  "@container/dialog",
  "@container/tour",
  "@container/pulse-header",
] as const;

const REQUIRED_DAPP_DECODE_TITLES = [
  "Could not read transaction request",
  "Could not read approval request",
] as const;

const STALE_DAPP_DECODE_TITLES = ["Invalid Soroban Transaction"] as const;

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

interface LightDarkValues {
  light: string;
  dark: string;
}

interface DocTokenRow {
  token: string;
  dark: string;
  light: string;
}

interface DocExportRow {
  subpath: string;
  sourceFile: string;
}

type ExportTarget = string | { default?: string; types?: string };

interface PackageJsonExports {
  exports?: Record<string, ExportTarget>;
}

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function splitTopLevelComma(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function parseBaseCssLightDarkTokens(css: string): Map<string, LightDarkValues> {
  const tokens = new Map<string, LightDarkValues>();
  const rootMatch = /:root\s*\{([\s\S]*?)\}/.exec(css);
  if (!rootMatch) return tokens;

  const rootBody = rootMatch[1] ?? "";
  const declRegex = /(--[a-z0-9-]+)\s*:\s*light-dark\(([^;]+)\)\s*;/gi;

  for (const match of rootBody.matchAll(declRegex)) {
    const token = match[1]?.trim();
    const argsRaw = match[2]?.trim();
    if (!token || !argsRaw) continue;

    const parts = splitTopLevelComma(argsRaw);
    if (parts.length !== 2) continue;
    const [light, dark] = parts;
    if (light && dark) {
      tokens.set(token, { light, dark });
    }
  }

  return tokens;
}

function parseMarkdownTableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  const cells = trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
  if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
    return null;
  }
  return cells;
}

function parseDocTokenRows(markdown: string): DocTokenRow[] {
  const rows: DocTokenRow[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = parseMarkdownTableCells(line);
    if (!cells || cells.length < 3) continue;
    const token = stripBackticks(cells[0] ?? "");
    if (!token.startsWith("--")) continue;
    rows.push({
      token,
      dark: stripBackticks(cells[1] ?? ""),
      light: stripBackticks(cells[2] ?? ""),
    });
  }
  return rows;
}

function parseDocExportRows(markdown: string): DocExportRow[] {
  const rows: DocExportRow[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = parseMarkdownTableCells(line);
    if (!cells || cells.length < 2) continue;
    const pkgSpecifier = stripBackticks(cells[0] ?? "");
    if (pkgSpecifier !== PACKAGE_PREFIX && !pkgSpecifier.startsWith(`${PACKAGE_PREFIX}/`)) {
      continue;
    }
    const subpath =
      pkgSpecifier === PACKAGE_PREFIX ? "." : `.${pkgSpecifier.slice(PACKAGE_PREFIX.length)}`;
    rows.push({
      subpath,
      sourceFile: stripBackticks(cells[1] ?? ""),
    });
  }
  return rows;
}

function resolveExportTarget(target: ExportTarget): string | null {
  if (typeof target === "string") return target;
  if (typeof target.default === "string") return target.default;
  return null;
}

function normalizeSourcePath(exportTarget: string): string {
  const stripped = exportTarget.startsWith("./") ? exportTarget.slice(2) : exportTarget;
  return `${PACKAGE_DIR_PREFIX}${stripped}`;
}

function isSharedUiExport(subpath: string, target: string): boolean {
  if (subpath === "." || subpath === "./primitives" || subpath === "./theme-bootstrap") return true;
  if (subpath.startsWith("./testing/") || subpath.startsWith("./views/")) return false;
  if (subpath.startsWith("./styles/")) return true;
  return target.startsWith("./src/components/") && !target.startsWith("./src/components/views/");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findDeletedSymbolViolations(
  markdown: string,
  deletedSymbols: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const symbol of deletedSymbols) {
    const pattern = new RegExp(`\\b${escapeRegExp(symbol)}\\b`);
    if (pattern.test(markdown)) {
      violations.push(`Deleted symbol "${symbol}" must not appear in ${UX_DOC_PATH}`);
    }
  }
  return violations;
}

function findRequiredSymbolViolations(
  markdown: string,
  requiredSymbols: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const symbol of requiredSymbols) {
    if (!markdown.includes(symbol)) {
      violations.push(`Required symbol "${symbol}" is missing from ${UX_DOC_PATH}`);
    }
  }
  return violations;
}

function findNamedContainerViolations(
  markdown: string,
  requiredContainers: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const container of requiredContainers) {
    if (!markdown.includes(container)) {
      violations.push(`Named container query "${container}" is missing from ${UX_DOC_PATH}`);
    }
  }
  return violations;
}

function findDialogDismissibleContractViolations(markdown: string): string[] {
  const violations: string[] = [];
  const dialogLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("`AccessibleDialog`") && line.includes("`closedby`"));

  if (!dialogLine) {
    violations.push(`AccessibleDialog closedby contract is missing from ${UX_DOC_PATH}`);
    return violations;
  }

  for (const token of ["dismissible", '"any"', '"none"']) {
    if (!dialogLine.includes(token)) {
      violations.push(`AccessibleDialog dialog contract in ${UX_DOC_PATH} is missing "${token}"`);
    }
  }
  return violations;
}

function findDappDecodeErrorCopyViolations(markdown: string, docPath: string): string[] {
  const violations: string[] = [];
  for (const staleTitle of STALE_DAPP_DECODE_TITLES) {
    if (markdown.includes(staleTitle)) {
      violations.push(`Stale decode error copy "${staleTitle}" must not appear in ${docPath}`);
    }
  }
  for (const requiredTitle of REQUIRED_DAPP_DECODE_TITLES) {
    if (!markdown.includes(requiredTitle)) {
      violations.push(`Live decode error copy "${requiredTitle}" is missing from ${docPath}`);
    }
  }
  return violations;
}

function findAppsRouteLabelViolations(markdown: string, docPath: string): string[] {
  const violations: string[] = [];
  if (markdown.includes("**Explore**")) {
    violations.push(`Stale navigation label "**Explore**" must not appear in ${docPath}`);
  }
  if (!markdown.includes("**Apps**")) {
    violations.push(`Current navigation label "**Apps**" is missing from ${docPath}`);
  }
  return violations;
}

function findPulseThemeBootstrapViolations(markdown: string, docPath: string): string[] {
  const violations: string[] = [];
  const pulseConsumerLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("`apps/pulse` consumes"));
  if (!pulseConsumerLine) {
    violations.push(`Could not find apps/pulse consumer list in ${docPath}`);
    return violations;
  }
  if (!pulseConsumerLine.includes("`@turq/wallet-ui/theme-bootstrap`")) {
    violations.push(
      `apps/pulse consumer list in ${docPath} is missing "@turq/wallet-ui/theme-bootstrap"`,
    );
  }
  return violations;
}

function parseWordOrIntCount(token: string): number | null {
  const normalized = token.trim().toLowerCase();
  if (/^\d+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }
  return NUMBER_WORDS[normalized] ?? null;
}

function findFluidButtonTierViolations(
  markdown: string,
  responsiveSizeClasses: Record<string, string>,
  baseSizeClasses: Record<string, string>,
): string[] {
  const violations: string[] = [];
  const responsiveOnlyKeys = Object.keys(responsiveSizeClasses).filter(
    (key) => !(key in baseSizeClasses),
  );

  for (const tierKey of responsiveOnlyKeys) {
    if (!markdown.includes(`\`${tierKey}\``)) {
      violations.push(
        `Responsive fluid button tier "${tierKey}" from FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES is missing from ${UX_DOC_PATH}`,
      );
    }
  }

  const countMatch =
    /(\d+|[a-z]+)\s+responsive\s+tiers?\s*\(`FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES`/i.exec(markdown);
  if (!countMatch?.[1]) {
    violations.push(
      `Could not find documented responsive tier count for FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES in ${UX_DOC_PATH}`,
    );
  } else {
    const documentedCount = parseWordOrIntCount(countMatch[1]);
    if (documentedCount !== responsiveOnlyKeys.length) {
      violations.push(
        `Fluid button responsive tier count mismatch: ${UX_DOC_PATH} documents "${countMatch[1]}" (${documentedCount ?? "unparsed"}), but FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES defines ${responsiveOnlyKeys.length} (${responsiveOnlyKeys.join(", ")})`,
      );
    }
  }

  return violations;
}

function findTokenParityViolations(
  docRows: DocTokenRow[],
  cssTokens: Map<string, LightDarkValues>,
): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();

  for (const row of docRows) {
    if (seen.has(row.token)) {
      violations.push(`Duplicate token row for ${row.token} in ${UX_DOC_PATH}`);
      continue;
    }
    seen.add(row.token);

    const cssVal = cssTokens.get(row.token);
    if (!cssVal) {
      violations.push(
        `Documented token ${row.token} in ${UX_DOC_PATH} is missing a light-dark() definition in ${BASE_CSS_PATH}`,
      );
      continue;
    }

    if (row.dark !== cssVal.dark) {
      violations.push(
        `Token ${row.token} dark value mismatch: ${UX_DOC_PATH} has "${row.dark}", ${BASE_CSS_PATH} has "${cssVal.dark}"`,
      );
    }
    if (row.light !== cssVal.light) {
      violations.push(
        `Token ${row.token} light value mismatch: ${UX_DOC_PATH} has "${row.light}", ${BASE_CSS_PATH} has "${cssVal.light}"`,
      );
    }
  }

  return violations;
}

function findExportParityViolations(
  docRows: DocExportRow[],
  exportsMap: Record<string, ExportTarget>,
): string[] {
  const violations: string[] = [];
  const documentedSubpaths = new Set<string>();

  for (const row of docRows) {
    if (documentedSubpaths.has(row.subpath)) {
      violations.push(`Duplicate export row for "${row.subpath}" in ${UX_DOC_PATH}`);
      continue;
    }
    documentedSubpaths.add(row.subpath);

    const rawTarget = exportsMap[row.subpath];
    if (!rawTarget) {
      violations.push(
        `Documented subpath "${row.subpath}" in ${UX_DOC_PATH} does not exist in ${PACKAGE_JSON_PATH}`,
      );
      continue;
    }

    const resolvedTarget = resolveExportTarget(rawTarget);
    const expectedSource = resolvedTarget ? normalizeSourcePath(resolvedTarget) : null;
    if (!expectedSource || row.sourceFile !== expectedSource) {
      violations.push(
        `Subpath "${row.subpath}" source mismatch: ${UX_DOC_PATH} has "${row.sourceFile}", ${PACKAGE_JSON_PATH} maps to "${expectedSource ?? String(rawTarget)}"`,
      );
    }
  }

  for (const [subpath, rawTarget] of Object.entries(exportsMap)) {
    const resolvedTarget = resolveExportTarget(rawTarget);
    if (!resolvedTarget || !isSharedUiExport(subpath, resolvedTarget)) continue;
    if (!documentedSubpaths.has(subpath)) {
      violations.push(
        `Shared UI subpath "${subpath}" (${normalizeSourcePath(resolvedTarget)}) in ${PACKAGE_JSON_PATH} is missing from the export table in ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

function findWalletTourModalContractViolations(
  markdown: string,
  walletTourSource: string,
  a11yCss: string,
): string[] {
  const violations: string[] = [];
  const sourceUsesModal = /<AccessibleDialog[\s\S]*?modal=\{true\}/.test(walletTourSource);
  const cssHasTransparentBackdrop =
    /dialog\.turq-dialog\.turq-tour-popover::backdrop\s*\{[^}]*background-color:\s*transparent;/s.test(
      a11yCss,
    );

  if (!sourceUsesModal) {
    violations.push(`${WALLET_TOUR_PATH} no longer renders <AccessibleDialog modal={true}>`);
  }
  if (!cssHasTransparentBackdrop) {
    violations.push(
      `${A11Y_CSS_PATH} is missing transparent ::backdrop rules for dialog.turq-dialog.turq-tour-popover`,
    );
  }

  const walletTourLines = markdown
    .split(/\r?\n/)
    .filter((line) => line.includes("`WalletTour`") && line.includes(".turq-tour-popover"));

  if (walletTourLines.length < 3) {
    violations.push(
      `Expected at least 3 WalletTour/.turq-tour-popover descriptions in ${UX_DOC_PATH}, found ${walletTourLines.length}`,
    );
  }

  for (const line of walletTourLines) {
    if (/\bnon-modal\b/i.test(line)) {
      violations.push(
        `Stale non-modal WalletTour description in ${UX_DOC_PATH}: ${line.slice(0, 120)}`,
      );
    }
    if (line.includes('popover="manual"')) {
      violations.push(
        `Stale popover="manual" WalletTour description in ${UX_DOC_PATH}: ${line.slice(0, 120)}`,
      );
    }
    if (!line.includes("modal={true}")) {
      violations.push(
        `WalletTour description in ${UX_DOC_PATH} is missing modal={true}: ${line.slice(0, 120)}`,
      );
    }
    if (!line.includes("::backdrop")) {
      violations.push(
        `WalletTour description in ${UX_DOC_PATH} is missing transparent ::backdrop contract: ${line.slice(0, 120)}`,
      );
    }
  }

  return violations;
}

function parsePulseSourceEntries(pulseIndexCss: string): string[] {
  const entries: string[] = [];
  for (const match of pulseIndexCss.matchAll(/@source\s+"([^"]+)"\s*;/g)) {
    const rawPath = match[1]?.trim();
    if (rawPath) {
      entries.push(basename(rawPath));
    }
  }
  return entries.sort();
}

function findPulseSourceListViolations(markdown: string, pulseIndexCss: string): string[] {
  const violations: string[] = [];
  const expectedEntries = parsePulseSourceEntries(pulseIndexCss);
  const pulseSourceLine = markdown
    .split(/\r?\n/)
    .find(
      (line) =>
        line.includes("`apps/pulse/src/index.css`") &&
        line.includes("explicit `@source` directives"),
    );

  if (!pulseSourceLine) {
    violations.push(
      `Could not find apps/pulse/src/index.css @source directive list in ${UX_DOC_PATH}`,
    );
    return violations;
  }

  const parenMatch = /primitive components\s*\(([^)]+)\)/.exec(pulseSourceLine);
  if (!parenMatch?.[1]) {
    violations.push(
      `Could not parse parenthesized @source component list on apps/pulse/src/index.css line in ${UX_DOC_PATH}`,
    );
    return violations;
  }

  const documentedEntries = Array.from(
    parenMatch[1].matchAll(/`([^`]+\.tsx)`/g),
    (match) => match[1] ?? "",
  )
    .filter(Boolean)
    .sort();

  const expectedSet = new Set(expectedEntries);
  const documentedSet = new Set(documentedEntries);

  for (const entry of expectedEntries) {
    if (!documentedSet.has(entry)) {
      violations.push(
        `Pulse @source entry "${entry}" from ${PULSE_INDEX_CSS_PATH} is missing from ${UX_DOC_PATH}`,
      );
    }
  }
  for (const entry of documentedEntries) {
    if (!expectedSet.has(entry)) {
      violations.push(
        `Stale Pulse @source entry "${entry}" in ${UX_DOC_PATH} is not present in ${PULSE_INDEX_CSS_PATH}`,
      );
    }
  }

  return violations;
}

interface DeferredRowUsage {
  viewCount: number;
  listCount: number;
  pulseCount: number;
}

function countLiveDeferredRowUsage(): DeferredRowUsage {
  const viewsDir = resolve(repoRoot, VIEWS_DIR_PATH);
  let viewCount = 0;
  let listCount = 0;

  for (const fileName of readdirSync(viewsDir)) {
    if (!fileName.endsWith(".tsx")) continue;
    const content = readFileSync(resolve(viewsDir, fileName), "utf8");
    const matches = content.match(/\bturq-deferred-row\b/g) ?? [];
    if (matches.length > 0) {
      viewCount += 1;
      listCount += matches.length;
    }
  }

  const pulseApp = readFileSync(resolve(repoRoot, PULSE_APP_PATH), "utf8");
  const pulseCount = (pulseApp.match(/\bturq-deferred-row\b/g) ?? []).length;
  if (pulseCount > 0) {
    viewCount += 1;
    listCount += pulseCount;
  }

  return { viewCount, listCount, pulseCount };
}

function findDeferredRowParityViolations(markdown: string, liveUsage: DeferredRowUsage): string[] {
  const violations: string[] = [];
  const deferredRowLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("`.turq-deferred-row`") && line.includes("content-visibility"));

  if (!deferredRowLine) {
    violations.push(`Could not find .turq-deferred-row summary line in ${UX_DOC_PATH}`);
    return violations;
  }

  const countMatch = /across\s+(\d+|[a-z]+)\s+views?\s+and\s+(\d+|[a-z]+)\s+lists?/i.exec(
    deferredRowLine,
  );
  if (!countMatch?.[1] || !countMatch[2]) {
    violations.push(
      `Could not parse view and list counts on .turq-deferred-row line in ${UX_DOC_PATH}`,
    );
  } else {
    const documentedViews = parseWordOrIntCount(countMatch[1]);
    const documentedLists = parseWordOrIntCount(countMatch[2]);
    if (documentedViews !== liveUsage.viewCount) {
      violations.push(
        `.turq-deferred-row view count mismatch: ${UX_DOC_PATH} documents "${countMatch[1]}" (${documentedViews ?? "unparsed"}), but live code has ${liveUsage.viewCount}`,
      );
    }
    if (documentedLists !== liveUsage.listCount) {
      violations.push(
        `.turq-deferred-row list count mismatch: ${UX_DOC_PATH} documents "${countMatch[2]}" (${documentedLists ?? "unparsed"}), but live code has ${liveUsage.listCount}`,
      );
    }
  }

  const citesPulse = deferredRowLine.includes(PULSE_APP_PATH);
  if (liveUsage.pulseCount === 0 && citesPulse) {
    violations.push(
      `Stale ${PULSE_APP_PATH} reference on .turq-deferred-row line in ${UX_DOC_PATH} (live count is 0)`,
    );
  } else if (liveUsage.pulseCount > 0 && !citesPulse) {
    violations.push(
      `${PULSE_APP_PATH} uses .turq-deferred-row (${liveUsage.pulseCount}x) but is missing from ${UX_DOC_PATH}`,
    );
  }

  return violations;
}

function findPauseTimerCopyViolations(
  markdown: string,
  docPath: string,
  recoveryModalSource: string,
): string[] {
  const violations: string[] = [];
  if (
    !recoveryModalSource.includes("Pause timer") ||
    recoveryModalSource.includes("Resume timer")
  ) {
    violations.push(
      `${RECOVERY_PHRASE_MODAL_PATH} does not match expected static "Pause timer" toggle label`,
    );
  }
  if (!markdown.includes("Pause timer")) {
    violations.push(`Static "Pause timer" toggle label is missing from ${docPath}`);
  }
  if (markdown.includes("Resume timer")) {
    violations.push(`Stale "Resume timer" label must not appear in ${docPath}`);
  }
  return violations;
}

function findSegmentedTablistScrollClassViolations(
  markdown: string,
  expectedClassName: string,
): string[] {
  const violations: string[] = [];
  const segmentedLine = markdown
    .split(/\r?\n/)
    .find(
      (line) =>
        line.includes("`SEGMENTED_TABLIST_SCROLL_CLASS`") &&
        line.includes("`SEGMENTED_TAB_ITEM_CLASS`"),
    );

  if (!segmentedLine) {
    violations.push(
      `Could not find SEGMENTED_TABLIST_SCROLL_CLASS documentation in ${UX_DOC_PATH}`,
    );
    return violations;
  }

  const tokenMatch = /`SEGMENTED_TABLIST_SCROLL_CLASS`\s*\(`([^`]+)`\)/.exec(segmentedLine);
  if (!tokenMatch?.[1]) {
    violations.push(
      `Could not parse documented class tokens for SEGMENTED_TABLIST_SCROLL_CLASS in ${UX_DOC_PATH}`,
    );
    return violations;
  }

  const expectedTokens = expectedClassName.trim().split(/\s+/).filter(Boolean);
  const documentedTokens = tokenMatch[1].trim().split(/\s+/).filter(Boolean);
  const expectedSet = new Set(expectedTokens);
  const documentedSet = new Set(documentedTokens);

  for (const token of expectedTokens) {
    if (!documentedSet.has(token)) {
      violations.push(
        `SEGMENTED_TABLIST_SCROLL_CLASS token "${token}" is missing from ${UX_DOC_PATH}`,
      );
    }
  }
  for (const token of documentedTokens) {
    if (!expectedSet.has(token)) {
      violations.push(
        `Unexpected SEGMENTED_TABLIST_SCROLL_CLASS token "${token}" in ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

function parsePrimitivesExportedComponents(primitivesSource: string): string[] {
  const components = new Set<string>();
  const exportBlockRegex = /export\s*\{([^}]+)\}\s*from\s*"\.\/components\/[^"]+"/g;

  for (const match of primitivesSource.matchAll(exportBlockRegex)) {
    const body = match[1] ?? "";
    for (const rawEntry of body.split(",")) {
      const entry = rawEntry.trim();
      if (!entry || entry.startsWith("type ")) continue;
      const symbolName = entry.split(/\s+as\s+/)[0]?.trim() ?? "";
      if (/^[A-Z][a-z][A-Za-z0-9]*$/.test(symbolName)) {
        components.add(symbolName);
      }
    }
  }

  return Array.from(components).sort();
}

function findPrimitivesSymbolParityViolations(
  markdown: string,
  primitivesSource: string,
): string[] {
  const violations: string[] = [];
  const exportedComponents = parsePrimitivesExportedComponents(primitivesSource);

  if (exportedComponents.length === 0) {
    violations.push(`Could not parse exported component symbols from ${PRIMITIVES_PATH}`);
    return violations;
  }

  const primitivesRow = markdown
    .split(/\r?\n/)
    .find(
      (line) =>
        line.trim().startsWith("|") &&
        line.includes("`@turq/wallet-ui/primitives`") &&
        line.includes(PRIMITIVES_PATH),
    );

  if (!primitivesRow) {
    violations.push(`Could not find @turq/wallet-ui/primitives export table row in ${UX_DOC_PATH}`);
    return violations;
  }

  const wildcardPrefixes = Array.from(
    primitivesRow.matchAll(/`([A-Z][a-z][A-Za-z0-9]*)\*`/g),
    (match) => match[1] ?? "",
  ).filter(Boolean);

  for (const component of exportedComponents) {
    const matchesExact = primitivesRow.includes(`\`${component}\``);
    const matchesWildcard = wildcardPrefixes.some((prefix) => component.startsWith(prefix));
    if (!matchesExact && !matchesWildcard) {
      violations.push(
        `Exported component "${component}" from ${PRIMITIVES_PATH} is missing from the @turq/wallet-ui/primitives row in ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

function parseTargetSizeTokens(a11yCss: string): {
  defaultSize: string | null;
  coarseSize: string | null;
} {
  const rootMatch = /:root\s*\{[^}]*--turq-target-size:\s*([^;\s}]+)\s*;/s.exec(a11yCss);
  const coarseMatch =
    /@media\s*\(\s*pointer:\s*coarse\s*\)\s*\{[\s\S]*?:root\s*\{[^}]*--turq-target-size:\s*([^;\s}]+)\s*;/s.exec(
      a11yCss,
    );

  return {
    defaultSize: rootMatch?.[1]?.trim() ?? null,
    coarseSize: coarseMatch?.[1]?.trim() ?? null,
  };
}

function findTargetSizeContractViolations(markdown: string, a11yCss: string): string[] {
  const violations: string[] = [];
  const { defaultSize, coarseSize } = parseTargetSizeTokens(a11yCss);

  if (!defaultSize) {
    violations.push(`Could not parse :root --turq-target-size from ${A11Y_CSS_PATH}`);
  }
  if (!coarseSize) {
    violations.push(
      `Could not parse @media (pointer: coarse) --turq-target-size override from ${A11Y_CSS_PATH}`,
    );
  }
  if (!defaultSize || !coarseSize) return violations;

  const hitTargetLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("`touch-target-24`") && line.includes(A11Y_CSS_PATH));

  if (!hitTargetLine) {
    violations.push(`Could not find Minimum Hit Targets bullet in ${UX_DOC_PATH}`);
    return violations;
  }

  if (!hitTargetLine.includes("--turq-target-size")) {
    violations.push(`Minimum Hit Targets bullet in ${UX_DOC_PATH} is missing "--turq-target-size"`);
  }
  if (!hitTargetLine.includes(defaultSize)) {
    violations.push(
      `Minimum Hit Targets bullet in ${UX_DOC_PATH} is missing default target size "${defaultSize}" from ${A11Y_CSS_PATH}`,
    );
  }
  if (!hitTargetLine.includes("pointer: coarse")) {
    violations.push(`Minimum Hit Targets bullet in ${UX_DOC_PATH} is missing "pointer: coarse"`);
  }
  if (!hitTargetLine.includes(coarseSize)) {
    violations.push(
      `Minimum Hit Targets bullet in ${UX_DOC_PATH} is missing coarse-pointer target size "${coarseSize}" from ${A11Y_CSS_PATH}`,
    );
  }

  return violations;
}

function parsePulseErrorTestIds(pulseAppSource: string): string[] {
  const ids = new Set<string>();
  for (const match of pulseAppSource.matchAll(
    /<InlineErrorStatus\b[^>]*?data-testid="(pulse-[a-z-]+-error)"/g,
  )) {
    const id = match[1]?.trim();
    if (id) ids.add(id);
  }
  return Array.from(ids).sort();
}

function findPulseErrorTestIdParityViolations(markdown: string, pulseAppSource: string): string[] {
  const violations: string[] = [];
  const expectedIds = parsePulseErrorTestIds(pulseAppSource);

  if (expectedIds.length === 0) {
    violations.push(`Could not find pulse-*-error testId props in ${PULSE_APP_PATH}`);
    return violations;
  }

  const actionableErrorsLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("**Actionable Errors:**"));

  if (!actionableErrorsLine) {
    violations.push(`Could not find Actionable Errors bullet in ${UX_DOC_PATH}`);
    return violations;
  }

  for (const id of expectedIds) {
    if (!actionableErrorsLine.includes(`\`${id}\``)) {
      violations.push(
        `Pulse error test ID "${id}" from ${PULSE_APP_PATH} is missing from Actionable Errors in ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

function parseSemanticListScanRoots(semanticHtmlTestSource: string): string[] {
  const rootsMatch = /const\s+scanRoots\s*=\s*\[([\s\S]*?)\]\s*as\s*const/.exec(
    semanticHtmlTestSource,
  );
  if (!rootsMatch?.[1]) return [];
  return Array.from(rootsMatch[1].matchAll(/"([^"]+)"/g), (match) => match[1] ?? "").filter(
    Boolean,
  );
}

function findListRoleScopeParityViolations(
  markdown: string,
  semanticHtmlTestSource: string,
): string[] {
  const violations: string[] = [];
  const scanRoots = parseSemanticListScanRoots(semanticHtmlTestSource);

  if (scanRoots.length === 0) {
    violations.push(`Could not parse scanRoots from ${SEMANTIC_HTML_TEST_PATH}`);
    return violations;
  }

  const semanticsLine = markdown
    .split(/\r?\n/)
    .find((line) => line.includes("**Native HTML Semantics"));

  if (!semanticsLine) {
    violations.push(`Could not find Native HTML Semantics bullet in ${UX_DOC_PATH}`);
    return violations;
  }

  if (semanticsLine.includes("every `list-none` `<ul>`/`<ol>`")) {
    violations.push(`Stale list-none-only role="list" claim must not appear in ${UX_DOC_PATH}`);
  }

  for (const token of ['`role="list"`', "`list-disc`", "`list-decimal`", "`<nav>`"]) {
    if (!semanticsLine.includes(token)) {
      violations.push(`Native HTML Semantics bullet in ${UX_DOC_PATH} is missing ${token}`);
    }
  }

  for (const root of scanRoots) {
    if (!semanticsLine.includes(`\`${root}\``)) {
      violations.push(
        `role="list" scan root "${root}" from ${SEMANTIC_HTML_TEST_PATH} is missing from ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

function extractEmergencyPauseSection(markdown: string, docPath: string): string | null {
  if (docPath === UX_DOC_PATH) {
    const startIdx = markdown.indexOf("### Flow C: Emergency Pause");
    if (startIdx === -1) return null;
    const rest = markdown.slice(startIdx);
    const endMatch = /\r?\n(?:---|## )/.exec(rest);
    return endMatch ? rest.slice(0, endMatch.index) : rest;
  }

  const accordionMatch =
    /<Accordion\s+title="Dual-layer emergency pause">([\s\S]*?)<\/Accordion>/.exec(markdown);
  return accordionMatch?.[1] ?? null;
}

function findEmergencyPauseContractViolations(
  markdown: string,
  docPath: string,
  fullApprovalSource: string,
): string[] {
  const violations: string[] = [];

  const handleConfirmStart = fullApprovalSource.indexOf("const handleConfirm = async () => {");
  const handleConfirmSlice =
    handleConfirmStart === -1 ? "" : fullApprovalSource.slice(handleConfirmStart);
  const onChainIdx = handleConfirmSlice.indexOf("submitOnChainFreeze(");
  const freezeApiIdx = handleConfirmSlice.indexOf("freezeWallet(");

  if (onChainIdx === -1 || freezeApiIdx === -1 || onChainIdx > freezeApiIdx) {
    violations.push(
      `${FULL_APPROVAL_SCREEN_PATH} does not submit submitOnChainFreeze before freezeWallet`,
    );
  }
  if (
    !fullApprovalSource.includes("pendingTxHash") ||
    !fullApprovalSource.includes("<ReviewErrorBox")
  ) {
    violations.push(
      `${FULL_APPROVAL_SCREEN_PATH} is missing pendingTxHash retry reuse or ReviewErrorBox recovery`,
    );
  }

  const section = extractEmergencyPauseSection(markdown, docPath);
  if (!section) {
    violations.push(`Could not find Emergency Pause section in ${docPath}`);
    return violations;
  }

  if (
    /Triggers the off-chain MCP lock[^.]*immediately and optionally submits/i.test(section) ||
    /freezes AI agent tokens[^.]*and optionally submits/i.test(section)
  ) {
    violations.push(`Stale server-first Emergency Pause wording found in ${docPath}`);
  }

  const setFrozenIdx = section.indexOf("set_frozen");
  const serverFreezeMatch = /\/freeze|turq-server/.exec(section);
  if (setFrozenIdx === -1) {
    violations.push(`Emergency Pause section in ${docPath} is missing set_frozen`);
  }
  if (!serverFreezeMatch) {
    violations.push(`Emergency Pause section in ${docPath} is missing server freeze reference`);
  }
  if (setFrozenIdx !== -1 && serverFreezeMatch && setFrozenIdx > serverFreezeMatch.index) {
    violations.push(
      `Emergency Pause section in ${docPath} describes server freeze before on-chain set_frozen`,
    );
  }

  if (!section.includes("pendingTxHash")) {
    violations.push(`Emergency Pause section in ${docPath} is missing pendingTxHash retry reuse`);
  }
  if (!/undeployed|not deployed on-chain/i.test(section) || !/server-only/i.test(section)) {
    violations.push(
      `Emergency Pause section in ${docPath} is missing undeployed server-only fallback`,
    );
  }
  if (!section.includes("ReviewErrorBox") || !/retry/i.test(section)) {
    violations.push(
      `Emergency Pause section in ${docPath} is missing inline ReviewErrorBox retry recovery`,
    );
  }

  return violations;
}

describe("UX docs parity guard", () => {
  const uxDoc = readFileSync(resolve(repoRoot, UX_DOC_PATH), "utf8");
  const dappDoc = readFileSync(resolve(repoRoot, DAPP_DOC_PATH), "utf8");
  const mintlifyDappDoc = readFileSync(resolve(repoRoot, MINTLIFY_DAPP_DOC_PATH), "utf8");
  const mintlifyQuickstartDoc = readFileSync(
    resolve(repoRoot, MINTLIFY_QUICKSTART_DOC_PATH),
    "utf8",
  );
  const mintlifyArchitectureDoc = readFileSync(
    resolve(repoRoot, MINTLIFY_ARCHITECTURE_DOC_PATH),
    "utf8",
  );
  const mintlifyRecoveryDoc = readFileSync(resolve(repoRoot, MINTLIFY_RECOVERY_DOC_PATH), "utf8");
  const baseCss = readFileSync(resolve(repoRoot, BASE_CSS_PATH), "utf8");
  const a11yCss = readFileSync(resolve(repoRoot, A11Y_CSS_PATH), "utf8");
  const primitivesSource = readFileSync(resolve(repoRoot, PRIMITIVES_PATH), "utf8");
  const semanticHtmlTestSource = readFileSync(resolve(repoRoot, SEMANTIC_HTML_TEST_PATH), "utf8");
  const fullApprovalScreenSource = readFileSync(
    resolve(repoRoot, FULL_APPROVAL_SCREEN_PATH),
    "utf8",
  );
  const walletTourSource = readFileSync(resolve(repoRoot, WALLET_TOUR_PATH), "utf8");
  const recoveryModalSource = readFileSync(resolve(repoRoot, RECOVERY_PHRASE_MODAL_PATH), "utf8");
  const pulseIndexCss = readFileSync(resolve(repoRoot, PULSE_INDEX_CSS_PATH), "utf8");
  const pulseAppSource = readFileSync(resolve(repoRoot, PULSE_APP_PATH), "utf8");
  const liveDeferredRowUsage = countLiveDeferredRowUsage();
  const pkgJson = JSON.parse(
    readFileSync(resolve(repoRoot, PACKAGE_JSON_PATH), "utf8"),
  ) as PackageJsonExports;
  const exportsMap = pkgJson.exports ?? {};

  it("matches every documented color token against light-dark() definitions in base.css", () => {
    const cssTokens = parseBaseCssLightDarkTokens(baseCss);
    const docRows = parseDocTokenRows(uxDoc);

    expect(docRows.length).toBeGreaterThan(0);
    expect(
      findTokenParityViolations(docRows, cssTokens),
      `Color token table in ${UX_DOC_PATH} diverged from ${BASE_CSS_PATH}`,
    ).toEqual([]);
  });

  it("matches every documented @turq/wallet-ui subpath export and covers all shared UI exports", () => {
    const docRows = parseDocExportRows(uxDoc);

    expect(docRows.length).toBeGreaterThan(0);
    expect(docRows.some((row) => row.subpath === "./agent-setup-card")).toBe(true);
    expect(docRows.some((row) => row.subpath === "./skip-link")).toBe(true);
    expect(docRows.some((row) => row.subpath === "./theme-bootstrap")).toBe(true);
    expect(
      findExportParityViolations(docRows, exportsMap),
      `Export index table in ${UX_DOC_PATH} diverged from ${PACKAGE_JSON_PATH}`,
    ).toEqual([]);
  });

  it("omits deleted UI symbols and documents key shared UI symbols", () => {
    expect(
      findDeletedSymbolViolations(uxDoc, DELETED_UI_SYMBOLS),
      `Stale deleted UI symbol found in ${UX_DOC_PATH}`,
    ).toEqual([]);
    expect(
      findRequiredSymbolViolations(uxDoc, REQUIRED_DOC_SYMBOLS),
      `Required shared UI symbol missing from ${UX_DOC_PATH}`,
    ).toEqual([]);
  });

  it("documents every FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES tier and matches the responsive tier count", () => {
    expect(
      findFluidButtonTierViolations(
        uxDoc,
        FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES,
        FLUID_BUTTON_SIZE_CLASSES,
      ),
      `Fluid button responsive tier documentation in ${UX_DOC_PATH} diverged from fluid-button.tsx`,
    ).toEqual([]);
  });

  it("declares base.css and package.json as canonical sources", () => {
    expect(uxDoc).toContain("**Canonical source:** `packages/wallet-ui/src/styles/base.css`");
    expect(uxDoc).toContain("**Canonical source:** `packages/wallet-ui/package.json`");
  });

  it("documents all named container queries and the AccessibleDialog dismissible contract", () => {
    expect(
      findNamedContainerViolations(uxDoc, REQUIRED_NAMED_CONTAINERS),
      `Named container query documentation in ${UX_DOC_PATH} is incomplete`,
    ).toEqual([]);
    expect(
      findDialogDismissibleContractViolations(uxDoc),
      `AccessibleDialog dismissible contract in ${UX_DOC_PATH} diverged from accessible-dialog.tsx`,
    ).toEqual([]);
  });

  it("keeps dApp integration, quickstart, and architecture docs aligned on decode copy, Apps label, and theme-bootstrap", () => {
    expect(
      findDappDecodeErrorCopyViolations(dappDoc, DAPP_DOC_PATH),
      `Decode error copy in ${DAPP_DOC_PATH} diverged from dapp-approval-review.tsx`,
    ).toEqual([]);
    expect(
      findDappDecodeErrorCopyViolations(mintlifyDappDoc, MINTLIFY_DAPP_DOC_PATH),
      `Decode error copy in ${MINTLIFY_DAPP_DOC_PATH} diverged from dapp-approval-review.tsx`,
    ).toEqual([]);
    expect(
      findAppsRouteLabelViolations(dappDoc, DAPP_DOC_PATH),
      `Navigation label in ${DAPP_DOC_PATH} diverged from wallet-shell.tsx`,
    ).toEqual([]);
    expect(
      findAppsRouteLabelViolations(mintlifyQuickstartDoc, MINTLIFY_QUICKSTART_DOC_PATH),
      `Navigation label in ${MINTLIFY_QUICKSTART_DOC_PATH} diverged from wallet-shell.tsx`,
    ).toEqual([]);
    expect(
      findPulseThemeBootstrapViolations(mintlifyArchitectureDoc, MINTLIFY_ARCHITECTURE_DOC_PATH),
      `apps/pulse consumer list in ${MINTLIFY_ARCHITECTURE_DOC_PATH} diverged from apps/pulse/vite.config.ts`,
    ).toEqual([]);
  });

  it("keeps WalletTour modal mode, Pulse @source directives, deferred rows, Pause timer copy, and segmented scroll tokens aligned with source", () => {
    expect(
      findWalletTourModalContractViolations(uxDoc, walletTourSource, a11yCss),
      `WalletTour modal contract in ${UX_DOC_PATH} diverged from ${WALLET_TOUR_PATH} / ${A11Y_CSS_PATH}`,
    ).toEqual([]);
    expect(
      findPulseSourceListViolations(uxDoc, pulseIndexCss),
      `Pulse @source directive list in ${UX_DOC_PATH} diverged from ${PULSE_INDEX_CSS_PATH}`,
    ).toEqual([]);
    expect(
      findDeferredRowParityViolations(uxDoc, liveDeferredRowUsage),
      `.turq-deferred-row usage in ${UX_DOC_PATH} diverged from live view files`,
    ).toEqual([]);
    expect(
      findPauseTimerCopyViolations(uxDoc, UX_DOC_PATH, recoveryModalSource),
      `RecoveryPhraseModal Pause timer copy in ${UX_DOC_PATH} diverged from ${RECOVERY_PHRASE_MODAL_PATH}`,
    ).toEqual([]);
    expect(
      findPauseTimerCopyViolations(
        mintlifyRecoveryDoc,
        MINTLIFY_RECOVERY_DOC_PATH,
        recoveryModalSource,
      ),
      `RecoveryPhraseModal Pause timer copy in ${MINTLIFY_RECOVERY_DOC_PATH} diverged from ${RECOVERY_PHRASE_MODAL_PATH}`,
    ).toEqual([]);
    expect(
      findSegmentedTablistScrollClassViolations(uxDoc, SEGMENTED_TABLIST_SCROLL_CLASS),
      `SEGMENTED_TABLIST_SCROLL_CLASS tokens in ${UX_DOC_PATH} diverged from segmented-control.tsx`,
    ).toEqual([]);
  });

  it("keeps primitives.ts exports, coarse-pointer target sizes, Pulse error IDs, four-root role=list scope, and chain-first Emergency Pause aligned with source", () => {
    expect(
      findPrimitivesSymbolParityViolations(uxDoc, primitivesSource),
      `@turq/wallet-ui/primitives export table row in ${UX_DOC_PATH} diverged from ${PRIMITIVES_PATH}`,
    ).toEqual([]);
    expect(
      findTargetSizeContractViolations(uxDoc, a11yCss),
      `Minimum Hit Targets documentation in ${UX_DOC_PATH} diverged from ${A11Y_CSS_PATH}`,
    ).toEqual([]);
    expect(
      findPulseErrorTestIdParityViolations(uxDoc, pulseAppSource),
      `Pulse error test IDs in ${UX_DOC_PATH} diverged from ${PULSE_APP_PATH}`,
    ).toEqual([]);
    expect(
      findListRoleScopeParityViolations(uxDoc, semanticHtmlTestSource),
      `role="list" scope in ${UX_DOC_PATH} diverged from ${SEMANTIC_HTML_TEST_PATH}`,
    ).toEqual([]);
    expect(
      findEmergencyPauseContractViolations(uxDoc, UX_DOC_PATH, fullApprovalScreenSource),
      `Flow C Emergency Pause documentation in ${UX_DOC_PATH} diverged from ${FULL_APPROVAL_SCREEN_PATH}`,
    ).toEqual([]);
    expect(
      findEmergencyPauseContractViolations(
        mintlifyRecoveryDoc,
        MINTLIFY_RECOVERY_DOC_PATH,
        fullApprovalScreenSource,
      ),
      `Emergency Pause accordion in ${MINTLIFY_RECOVERY_DOC_PATH} diverged from ${FULL_APPROVAL_SCREEN_PATH}`,
    ).toEqual([]);
  });

  it("detects mutated hex tokens, missing exports, deleted symbols, and fluid button tier drift with clear messages", () => {
    const cssTokens = parseBaseCssLightDarkTokens(baseCss);
    const mutatedTokenDoc = uxDoc.replace(
      "| `--surface`            | `#000000`",
      "| `--surface`            | `#0b0f14`",
    );
    const tokenViolations = findTokenParityViolations(
      parseDocTokenRows(mutatedTokenDoc),
      cssTokens,
    );
    expect(tokenViolations).toHaveLength(1);
    expect(tokenViolations[0]).toContain("--surface");
    expect(tokenViolations[0]).toContain("#0b0f14");
    expect(tokenViolations[0]).toContain("#000000");

    const missingExportDoc = uxDoc
      .split(/\r?\n/)
      .filter((line) => !line.includes("`@turq/wallet-ui/skip-link`"))
      .join("\n");
    const exportViolations = findExportParityViolations(
      parseDocExportRows(missingExportDoc),
      exportsMap,
    );
    expect(exportViolations).toHaveLength(1);
    expect(exportViolations[0]).toContain("./skip-link");
    expect(exportViolations[0]).toContain("missing from the export table");

    const missingThemeBootstrapDoc = uxDoc
      .split(/\r?\n/)
      .filter((line) => !line.includes("`@turq/wallet-ui/theme-bootstrap`"))
      .join("\n");
    const themeBootstrapViolations = findExportParityViolations(
      parseDocExportRows(missingThemeBootstrapDoc),
      exportsMap,
    );
    expect(themeBootstrapViolations).toHaveLength(1);
    expect(themeBootstrapViolations[0]).toContain("./theme-bootstrap");
    expect(themeBootstrapViolations[0]).toContain("missing from the export table");

    const reintroducedDeletedDoc = `${uxDoc}\nReintroduced \`ShellReceiveButton\` reference.\n`;
    const deletedViolations = findDeletedSymbolViolations(
      reintroducedDeletedDoc,
      DELETED_UI_SYMBOLS,
    );
    expect(deletedViolations).toHaveLength(1);
    expect(deletedViolations[0]).toContain("ShellReceiveButton");

    const missingRequiredDoc = uxDoc
      .replaceAll("FullReviewGateScaffold", "RemovedScaffold")
      .replaceAll("LiveAnnouncerProvider", "RemovedAnnouncer");
    const requiredViolations = findRequiredSymbolViolations(
      missingRequiredDoc,
      REQUIRED_DOC_SYMBOLS,
    );
    expect(requiredViolations).toHaveLength(2);
    expect(requiredViolations[0]).toContain("FullReviewGateScaffold");
    expect(requiredViolations[1]).toContain("LiveAnnouncerProvider");

    const staleFluidButtonDoc = uxDoc
      .replace("five responsive tiers", "four responsive tiers")
      .replace(", and `lg-to-xl-dialog`", "");
    const fluidButtonViolations = findFluidButtonTierViolations(
      staleFluidButtonDoc,
      FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES,
      FLUID_BUTTON_SIZE_CLASSES,
    );
    expect(fluidButtonViolations).toHaveLength(2);
    expect(fluidButtonViolations[0]).toContain("lg-to-xl-dialog");
    expect(fluidButtonViolations[1]).toContain("four");
    expect(fluidButtonViolations[1]).toContain("5");

    const missingBarrelSymbolsDoc = uxDoc
      .replaceAll("InspectableAddress", "RemovedAddress")
      .replaceAll("RecoveryPhraseGrid", "RemovedGrid")
      .replaceAll("ResetWalletModal", "RemovedResetModal");
    const barrelViolations = findRequiredSymbolViolations(
      missingBarrelSymbolsDoc,
      REQUIRED_DOC_SYMBOLS,
    );
    expect(barrelViolations).toHaveLength(3);
    expect(barrelViolations[0]).toContain("InspectableAddress");
    expect(barrelViolations[1]).toContain("RecoveryPhraseGrid");
    expect(barrelViolations[2]).toContain("ResetWalletModal");

    const reintroducedRiskBannerDoc = `${uxDoc}\nLegacy \`SorobanAuthRiskBanners\` reference.\n`;
    const riskBannerViolations = findDeletedSymbolViolations(
      reintroducedRiskBannerDoc,
      DELETED_UI_SYMBOLS,
    );
    expect(riskBannerViolations).toHaveLength(1);
    expect(riskBannerViolations[0]).toContain("SorobanAuthRiskBanners");

    const missingContainerDoc = uxDoc
      .replaceAll("@container/tour", "@container/removed-tour")
      .replaceAll("@container/pulse-header", "@container/removed-pulse");
    const containerViolations = findNamedContainerViolations(
      missingContainerDoc,
      REQUIRED_NAMED_CONTAINERS,
    );
    expect(containerViolations).toHaveLength(2);
    expect(containerViolations[0]).toContain("@container/tour");
    expect(containerViolations[1]).toContain("@container/pulse-header");

    const staleDialogDoc = uxDoc
      .replaceAll("dismissible", "closable")
      .replaceAll('"none"', '"manual"');
    const dialogViolations = findDialogDismissibleContractViolations(staleDialogDoc);
    expect(dialogViolations).toHaveLength(2);
    expect(dialogViolations[0]).toContain("dismissible");
    expect(dialogViolations[1]).toContain('"none"');

    const staleDappDoc = dappDoc
      .replace("Could not read transaction request", "Invalid Soroban Transaction")
      .replace("Could not read approval request", "Invalid Approval");
    const dappDecodeViolations = findDappDecodeErrorCopyViolations(staleDappDoc, DAPP_DOC_PATH);
    expect(dappDecodeViolations).toHaveLength(3);
    expect(dappDecodeViolations[0]).toContain("Invalid Soroban Transaction");
    expect(dappDecodeViolations[1]).toContain("Could not read transaction request");
    expect(dappDecodeViolations[2]).toContain("Could not read approval request");

    const staleQuickstartDoc = mintlifyQuickstartDoc.replace("**Apps**", "**Explore**");
    const appsLabelViolations = findAppsRouteLabelViolations(
      staleQuickstartDoc,
      MINTLIFY_QUICKSTART_DOC_PATH,
    );
    expect(appsLabelViolations).toHaveLength(2);
    expect(appsLabelViolations[0]).toContain("**Explore**");
    expect(appsLabelViolations[1]).toContain("**Apps**");

    const staleArchDoc = mintlifyArchitectureDoc.replace("`@turq/wallet-ui/theme-bootstrap`, ", "");
    const pulseThemeViolations = findPulseThemeBootstrapViolations(
      staleArchDoc,
      MINTLIFY_ARCHITECTURE_DOC_PATH,
    );
    expect(pulseThemeViolations).toHaveLength(1);
    expect(pulseThemeViolations[0]).toContain("@turq/wallet-ui/theme-bootstrap");

    const staleWalletTourDoc = uxDoc.replace(
      "modal `AccessibleDialog` (`modal={true}`, `.turq-tour-popover`, `@container/tour`, with transparent `::backdrop` rules in `packages/wallet-ui/src/styles/a11y.css` so the spotlighted target remains unobstructed)",
      'non-modal `AccessibleDialog` (`popover="manual"`, `.turq-tour-popover`, `@container/tour`)',
    );
    const walletTourViolations = findWalletTourModalContractViolations(
      staleWalletTourDoc,
      walletTourSource,
      a11yCss,
    );
    expect(walletTourViolations.length).toBeGreaterThanOrEqual(3);
    expect(walletTourViolations.some((v) => v.includes("non-modal"))).toBe(true);
    expect(walletTourViolations.some((v) => v.includes('popover="manual"'))).toBe(true);
    expect(walletTourViolations.some((v) => v.includes("modal={true}"))).toBe(true);

    const stalePulseSourceDoc = uxDoc
      .replace("`accessible-dialog.tsx`, ", "")
      .replace("`skip-link.tsx`, ", "`skip-link.tsx`, `status-banner.tsx`, ");
    const pulseSourceViolations = findPulseSourceListViolations(stalePulseSourceDoc, pulseIndexCss);
    expect(pulseSourceViolations).toHaveLength(2);
    expect(pulseSourceViolations[0]).toContain("accessible-dialog.tsx");
    expect(pulseSourceViolations[1]).toContain("status-banner.tsx");

    const staleDeferredRowDoc = uxDoc
      .replace("five views and seven lists", "six views and eight lists")
      .replace(
        "and `SendSignView` (`packages/wallet-ui/src/components/views/send-sign-view.tsx`).",
        "`SendSignView` (`packages/wallet-ui/src/components/views/send-sign-view.tsx`), and `apps/pulse/src/App.tsx` (confirmed receipt rows).",
      );
    const deferredRowViolations = findDeferredRowParityViolations(
      staleDeferredRowDoc,
      liveDeferredRowUsage,
    );
    expect(deferredRowViolations).toHaveLength(3);
    expect(deferredRowViolations[0]).toContain("six");
    expect(deferredRowViolations[1]).toContain("eight");
    expect(deferredRowViolations[2]).toContain(PULSE_APP_PATH);

    const staleUxPauseDoc = uxDoc.replace(
      "static `Pause timer` toggle",
      "`Pause timer` / `Resume timer` toggle",
    );
    const uxPauseViolations = findPauseTimerCopyViolations(
      staleUxPauseDoc,
      UX_DOC_PATH,
      recoveryModalSource,
    );
    expect(uxPauseViolations).toHaveLength(1);
    expect(uxPauseViolations[0]).toContain("Resume timer");

    const staleRecoveryPauseDoc = mintlifyRecoveryDoc.replace(
      "and a **Pause timer** toggle",
      "as well as **Pause timer** / **Resume timer** controls",
    );
    const recoveryPauseViolations = findPauseTimerCopyViolations(
      staleRecoveryPauseDoc,
      MINTLIFY_RECOVERY_DOC_PATH,
      recoveryModalSource,
    );
    expect(recoveryPauseViolations).toHaveLength(1);
    expect(recoveryPauseViolations[0]).toContain("Resume timer");

    const staleSegmentedScrollDoc = uxDoc.replace(
      "`SEGMENTED_TABLIST_SCROLL_CLASS` (`max-w-full flex-nowrap overflow-x-auto overscroll-x-contain`)",
      "`SEGMENTED_TABLIST_SCROLL_CLASS` (`max-w-full flex-nowrap overflow-x-auto`)",
    );
    const segmentedScrollViolations = findSegmentedTablistScrollClassViolations(
      staleSegmentedScrollDoc,
      SEGMENTED_TABLIST_SCROLL_CLASS,
    );
    expect(segmentedScrollViolations).toHaveLength(1);
    expect(segmentedScrollViolations[0]).toContain("overscroll-x-contain");

    const stalePrimitivesDoc = uxDoc
      .replace(
        "`ActionRetryBanner` (`ACTION_RETRY_BANNER_BASE_CLASS`, `ActionRetryBannerProps`), ",
        "",
      )
      .replace("`FocusRecoveryBoundary` & `FocusRecoveryBoundaryProps`, ", "");
    const primitivesViolations = findPrimitivesSymbolParityViolations(
      stalePrimitivesDoc,
      primitivesSource,
    );
    expect(primitivesViolations).toHaveLength(2);
    expect(primitivesViolations[0]).toContain("ActionRetryBanner");
    expect(primitivesViolations[1]).toContain("FocusRecoveryBoundary");

    const staleTargetSizeDoc = uxDoc
      .replace(", `--turq-target-size`", "")
      .replace(
        "Enforce WCAG 2.2 SC 2.5.8 minimum hit targets via `--turq-target-size: 24px` in `:root` — expanded to `--turq-target-size: 44px` inside `@media (pointer: coarse)` for touch pointers — consumed by `@utility touch-target-24`",
        "Enforce WCAG 2.2 SC 2.5.8 `24x24px` minimum target sizes via the `@utility touch-target-24` rule",
      );
    const targetSizeViolations = findTargetSizeContractViolations(staleTargetSizeDoc, a11yCss);
    expect(targetSizeViolations.length).toBeGreaterThanOrEqual(3);
    expect(targetSizeViolations.some((v) => v.includes("--turq-target-size"))).toBe(true);
    expect(targetSizeViolations.some((v) => v.includes("pointer: coarse"))).toBe(true);
    expect(targetSizeViolations.some((v) => v.includes("44px"))).toBe(true);

    const stalePulseErrorsDoc = uxDoc.replace("`pulse-connect-error`, ", "");
    const pulseErrorViolations = findPulseErrorTestIdParityViolations(
      stalePulseErrorsDoc,
      pulseAppSource,
    );
    expect(pulseErrorViolations).toHaveLength(1);
    expect(pulseErrorViolations[0]).toContain("pulse-connect-error");

    const staleListRoleDoc = uxDoc.replace(
      'every `<ul>` or `<ol>` outside `<nav>` without `list-disc` or `list-decimal` across all four workspace frontend roots (`packages/wallet-ui/src`, `apps/web/src`, `apps/extension`, and `apps/pulse/src`, enforced by `packages/wallet-ui/src/components/__tests__/semantic-html.test.tsx`) declares explicit `role="list"`',
      'every `list-none` `<ul>`/`<ol>` outside `<nav>` across `packages/wallet-ui/src` and `apps/pulse/src` declares explicit `role="list"`',
    );
    const listRoleViolations = findListRoleScopeParityViolations(
      staleListRoleDoc,
      semanticHtmlTestSource,
    );
    expect(listRoleViolations.length).toBeGreaterThanOrEqual(4);
    expect(listRoleViolations.some((v) => v.includes("list-none"))).toBe(true);
    expect(listRoleViolations.some((v) => v.includes("list-disc"))).toBe(true);
    expect(listRoleViolations.some((v) => v.includes("apps/web/src"))).toBe(true);
    expect(listRoleViolations.some((v) => v.includes("apps/extension"))).toBe(true);

    const staleUxPauseFlowDoc = uxDoc.replace(
      /### Flow C: Emergency Pause[\s\S]*?(?=\r?\n---)/,
      `### Flow C: Emergency Pause\n\n- Accessible from **\`AccountMenu\`**, **\`Assistants\`**, and **\`Settings\`**.\n- Triggers the off-chain MCP lock (\`POST /api/v1/wallets/{c_address}/freeze\`) immediately and optionally submits an on-chain \`TurqAccount.set_frozen(true)\` transaction.`,
    );
    const uxPauseFlowViolations = findEmergencyPauseContractViolations(
      staleUxPauseFlowDoc,
      UX_DOC_PATH,
      fullApprovalScreenSource,
    );
    expect(uxPauseFlowViolations.length).toBeGreaterThanOrEqual(4);
    expect(uxPauseFlowViolations.some((v) => v.includes("server-first"))).toBe(true);
    expect(uxPauseFlowViolations.some((v) => v.includes("pendingTxHash"))).toBe(true);
    expect(uxPauseFlowViolations.some((v) => v.includes("server-only"))).toBe(true);
    expect(uxPauseFlowViolations.some((v) => v.includes("ReviewErrorBox"))).toBe(true);

    const staleMintlifyPauseDoc = mintlifyRecoveryDoc.replace(
      /<Accordion title="Dual-layer emergency pause">[\s\S]*?<\/Accordion>/,
      `<Accordion title="Dual-layer emergency pause">\n    Triggering **Emergency pause** in Turq Wallet freezes AI agent tokens and cancels all \`PENDING_APPROVAL\` requests in \`turq-server\`, and optionally submits \`TurqAccount::set_frozen(true)\` on-chain so no token transfers can pass \`__check_auth\` until you explicitly unpause (\`set_frozen(false)\`).\n  </Accordion>`,
    );
    const mintlifyPauseViolations = findEmergencyPauseContractViolations(
      staleMintlifyPauseDoc,
      MINTLIFY_RECOVERY_DOC_PATH,
      fullApprovalScreenSource,
    );
    expect(mintlifyPauseViolations.length).toBeGreaterThanOrEqual(4);
    expect(mintlifyPauseViolations.some((v) => v.includes("server-first"))).toBe(true);
    expect(mintlifyPauseViolations.some((v) => v.includes("pendingTxHash"))).toBe(true);
    expect(mintlifyPauseViolations.some((v) => v.includes("server-only"))).toBe(true);
    expect(mintlifyPauseViolations.some((v) => v.includes("ReviewErrorBox"))).toBe(true);
  });
});
