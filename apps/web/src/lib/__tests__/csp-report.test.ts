import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../app/api/csp-report/route";

const SAMPLE_G_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const SAMPLE_C_ADDRESS = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const SAMPLE_TOKEN = "turq_tok_secretValue1234567890";

describe("POST /api/csp-report", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs one sanitized structured entry for application/reports+json payloads and returns 204", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const payload = [
      {
        type: "csp-violation",
        age: 12,
        url: `https://app.turqwallet.xyz/send?token=${SAMPLE_TOKEN}&addr=${SAMPLE_G_ADDRESS}#frag`,
        body: {
          documentURL: `https://app.turqwallet.xyz/send?token=${SAMPLE_TOKEN}#section`,
          effectiveDirective: "require-trusted-types-for",
          blockedURL: "trusted-types-sink",
          disposition: "report",
          sample: `Element innerHTML|https://app.turqwallet.xyz/sign?request=secret ${SAMPLE_C_ADDRESS} ${SAMPLE_TOKEN}`,
          sourceFile: "https://app.turqwallet.xyz/_next/static/chunk.js?secret=1",
          lineNumber: 42,
        },
      },
      {
        type: "deprecation",
        body: { id: "ignored-non-csp" },
      },
    ];

    const request = new Request("https://app.turqwallet.xyz/api/csp-report", {
      method: "POST",
      headers: {
        "content-type": "application/reports+json; charset=utf-8",
        cookie: "session=super-secret-cookie",
        authorization: `Bearer ${SAMPLE_TOKEN}`,
      },
      body: JSON.stringify(payload),
    });

    const response = await POST(request);

    expect(response.status).toBe(204);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const loggedText = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(loggedText).not.toContain("super-secret-cookie");
    expect(loggedText).not.toContain(SAMPLE_TOKEN);
    expect(loggedText).not.toContain(SAMPLE_G_ADDRESS);
    expect(loggedText).not.toContain(SAMPLE_C_ADDRESS);
    expect(loggedText).not.toContain("request=secret");
    expect(loggedText).not.toContain("sourceFile");
    expect(loggedText).not.toContain("lineNumber");

    const parsed = JSON.parse(loggedText) as {
      event: string;
      count: number;
      reports: Array<Record<string, string>>;
    };
    expect(parsed.event).toBe("csp_violation_report");
    expect(parsed.count).toBe(1);
    expect(parsed.reports).toEqual([
      {
        effectiveDirective: "require-trusted-types-for",
        blockedURL: "trusted-types-sink",
        disposition: "report",
        documentURL: "https://app.turqwallet.xyz/send",
        sample:
          "Element innerHTML|https://app.turqwallet.xyz/sign [redacted-address] [redacted-token]",
      },
    ]);
  });

  it("supports legacy application/csp-report payloads and strips query strings and addresses", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const payload = {
      "csp-report": {
        "document-uri": `https://app.turqwallet.xyz/audit/${SAMPLE_G_ADDRESS}?foo=bar`,
        "effective-directive": "script-src",
        "blocked-uri": "https://evil.example/payload.js?key=abc#hash",
        disposition: "enforce",
        "script-sample": "eval('Bearer secretToken123')",
      },
    };

    const request = new Request("https://app.turqwallet.xyz/api/csp-report", {
      method: "POST",
      headers: {
        "content-type": "application/csp-report",
      },
      body: JSON.stringify(payload),
    });

    const response = await POST(request);

    expect(response.status).toBe(204);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const parsed = JSON.parse(String(warnSpy.mock.calls[0]?.[0] ?? "")) as {
      event: string;
      count: number;
      reports: Array<Record<string, string>>;
    };
    expect(parsed).toEqual({
      event: "csp_violation_report",
      count: 1,
      reports: [
        {
          effectiveDirective: "script-src",
          blockedURL: "https://evil.example/payload.js",
          disposition: "enforce",
          documentURL: "https://app.turqwallet.xyz/audit/[redacted-address]",
          sample: "eval('Bearer [redacted]')",
        },
      ],
    });
  });

  it("ignores malformed JSON and empty bodies safely and returns 204", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const malformedRes = await POST(
      new Request("https://app.turqwallet.xyz/api/csp-report", {
        method: "POST",
        headers: { "content-type": "application/reports+json" },
        body: "{not-valid-json",
      }),
    );
    const emptyRes = await POST(
      new Request("https://app.turqwallet.xyz/api/csp-report", {
        method: "POST",
        headers: { "content-type": "application/csp-report" },
      }),
    );

    expect(malformedRes.status).toBe(204);
    expect(emptyRes.status).toBe(204);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("ignores oversized payloads safely (both Content-Length and streamed) and returns 204", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const declaredOversized = await POST(
      new Request("https://app.turqwallet.xyz/api/csp-report", {
        method: "POST",
        headers: {
          "content-type": "application/reports+json",
          "content-length": "999999",
        },
        body: JSON.stringify([
          { type: "csp-violation", body: { effectiveDirective: "script-src" } },
        ]),
      }),
    );

    const oversizedBody = JSON.stringify([
      {
        type: "csp-violation",
        body: {
          effectiveDirective: "require-trusted-types-for",
          sample: "x".repeat(20 * 1024),
        },
      },
    ]);

    const streamedOversized = await POST(
      new Request("https://app.turqwallet.xyz/api/csp-report", {
        method: "POST",
        headers: { "content-type": "application/reports+json" },
        body: oversizedBody,
      }),
    );

    expect(declaredOversized.status).toBe(204);
    expect(streamedOversized.status).toBe(204);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
