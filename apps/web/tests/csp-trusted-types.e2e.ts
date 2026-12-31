import {
  createWallet,
  describe,
  expect,
  navigatePrimary,
  navigateToUpgrade,
  openAccountMenu,
  test,
  unlockIfPrompted,
} from "./support/fixtures";

type RecordedViolation = {
  route: string;
  effectiveDirective: string;
  violatedDirective: string;
  blockedURI: string;
  disposition: string;
  sourceFile: string;
  sample: string;
};

const KNOWN_FRAMEWORK_OR_THEME_SOURCE_PATTERNS = [
  /\/_next\/static\//,
  /theme-init/i,
  /color-scheme/i,
];

function isKnownFrameworkOrThemeViolation(violation: RecordedViolation): boolean {
  if (
    KNOWN_FRAMEWORK_OR_THEME_SOURCE_PATTERNS.some(
      (pattern) => pattern.test(violation.sourceFile) || pattern.test(violation.sample),
    )
  ) {
    return true;
  }
  return false;
}

describe("CSP report-only Trusted Types telemetry", { tags: ["security", "csp"] }, () => {
  test("produces zero unexpected Trusted Types violations across core wallet routes", async ({
    app,
    browser,
    screen,
  }) => {
    await browser.addInitScript(() => {
      const w = window as unknown as {
        __TURQ_TT_VIOLATIONS__?: Array<{
          route: string;
          effectiveDirective: string;
          violatedDirective: string;
          blockedURI: string;
          disposition: string;
          sourceFile: string;
          sample: string;
        }>;
      };
      w.__TURQ_TT_VIOLATIONS__ = [];

      const record = (entry: {
        effectiveDirective?: string;
        violatedDirective?: string;
        blockedURI?: string;
        disposition?: string;
        sourceFile?: string;
        sample?: string;
      }) => {
        w.__TURQ_TT_VIOLATIONS__?.push({
          route: window.location.pathname,
          effectiveDirective: entry.effectiveDirective ?? "",
          violatedDirective: entry.violatedDirective ?? "",
          blockedURI: entry.blockedURI ?? "",
          disposition: entry.disposition ?? "",
          sourceFile: entry.sourceFile ?? "",
          sample: entry.sample ?? "",
        });
      };

      document.addEventListener("securitypolicyviolation", (event) => {
        record({
          effectiveDirective: event.effectiveDirective,
          violatedDirective: event.violatedDirective,
          blockedURI: event.blockedURI,
          disposition: event.disposition,
          sourceFile: event.sourceFile,
          sample: event.sample,
        });
      });

      if (typeof ReportingObserver === "function") {
        try {
          const observer = new ReportingObserver(
            (reports) => {
              for (const report of reports) {
                if (report.type !== "csp-violation") continue;
                const body = report.body as Record<string, unknown> | null;
                record({
                  effectiveDirective:
                    typeof body?.effectiveDirective === "string" ? body.effectiveDirective : "",
                  violatedDirective:
                    typeof body?.effectiveDirective === "string" ? body.effectiveDirective : "",
                  blockedURI: typeof body?.blockedURL === "string" ? body.blockedURL : "",
                  disposition: typeof body?.disposition === "string" ? body.disposition : "",
                  sourceFile: typeof body?.sourceFile === "string" ? body.sourceFile : "",
                  sample: typeof body?.sample === "string" ? body.sample : "",
                });
              }
            },
            { types: ["csp-violation"], buffered: true },
          );
          observer.observe();
        } catch {
          // ReportingObserver may be unavailable in some environments.
        }
      }
    });

    const collected: RecordedViolation[] = [];
    const collectCurrentViolations = async () => {
      const batch = await browser.evaluate(() => {
        const w = window as unknown as { __TURQ_TT_VIOLATIONS__?: RecordedViolation[] };
        const items = w.__TURQ_TT_VIOLATIONS__ ?? [];
        w.__TURQ_TT_VIOLATIONS__ = [];
        return items;
      });
      collected.push(...batch);
    };

    // Exercise onboarding + home route
    await createWallet(app, screen, { fund: false });
    await collectCurrentViolations();

    // Verify report-only Trusted Types header and /api/csp-report endpoint on core routes
    const origin = await browser.evaluate(() => window.location.origin);
    for (const route of [
      "/",
      "/send",
      "/explore",
      "/agents",
      "/audit",
      "/settings",
      "/connect",
      "/sign",
    ]) {
      const res = await fetch(`${origin}${route}`);
      expect(res.headers.get("content-security-policy-report-only")).toContain(
        "require-trusted-types-for 'script'",
      );
      expect(res.headers.get("reporting-endpoints")).toContain("/api/csp-report");
    }

    const reportRes = await fetch(`${origin}/api/csp-report`, {
      method: "POST",
      headers: { "content-type": "application/reports+json" },
      body: JSON.stringify([
        {
          type: "csp-violation",
          url: `${origin}/?token=turq_tok_redacted`,
          body: {
            documentURL: `${origin}/?token=turq_tok_redacted`,
            effectiveDirective: "require-trusted-types-for",
            blockedURL: "trusted-types-sink",
            disposition: "report",
            sample: "Element innerHTML",
          },
        },
      ]),
    });
    expect(reportRes.status).toBe(204);

    // Navigate across core wallet routes
    await navigatePrimary(screen, "Send");
    await screen.getByRole("heading", /Send/i).waitFor();
    await collectCurrentViolations();

    await navigatePrimary(screen, "Apps");
    await screen.getByTestId("turq-pulse-featured-card").waitFor();
    await collectCurrentViolations();

    await navigatePrimary(screen, "Assistants");
    await screen.getByTestId("agents-tab-connect").waitFor();
    await collectCurrentViolations();

    await navigateToUpgrade(screen);
    await screen.getByRole("heading", /Classic Account Audit|Upgrade/i).waitFor();
    await collectCurrentViolations();

    await openAccountMenu(screen);
    await screen.getByTestId("menu-settings-link").tap();
    await screen.getByRole("heading", "Settings & Security").waitFor();
    await collectCurrentViolations();

    await app.open("/connect");
    await unlockIfPrompted(screen);
    await screen.getByTestId("connect-waiting-state").waitFor();
    await collectCurrentViolations();

    const unexpectedTrustedTypesViolations = collected.filter((violation) => {
      const isTrustedTypes =
        violation.effectiveDirective.includes("trusted-types") ||
        violation.violatedDirective.includes("trusted-types") ||
        violation.blockedURI === "trusted-types-sink";
      return isTrustedTypes && !isKnownFrameworkOrThemeViolation(violation);
    });

    expect(unexpectedTrustedTypesViolations).toEqual([]);
  });
});
