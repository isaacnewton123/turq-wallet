const MAX_CSP_REPORT_BYTES = 16 * 1024;
const MAX_REPORTS_PER_BATCH = 20;
const MAX_URL_LENGTH = 256;
const MAX_FIELD_LENGTH = 64;
const MAX_SAMPLE_LENGTH = 120;

const ACCEPTED_CONTENT_TYPES = new Set([
  "",
  "application/reports+json",
  "application/csp-report",
  "application/json",
]);

const STELLAR_ADDRESS_PATTERN = /\b[GC][A-Z2-7]{55}\b/g;
const TURQ_TOKEN_PATTERN = /\bturq_tok_[A-Za-z0-9_-]+\b/g;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const URL_QUERY_OR_HASH_PATTERN = /(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]+/g;

interface SanitizedCspReport {
  effectiveDirective?: string;
  blockedURL?: string;
  disposition?: string;
  documentURL?: string;
  sample?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scrubSensitiveText(value: string): string {
  return value
    .replace(URL_QUERY_OR_HASH_PATTERN, "$1")
    .replace(BEARER_TOKEN_PATTERN, "Bearer [redacted]")
    .replace(TURQ_TOKEN_PATTERN, "[redacted-token]")
    .replace(STELLAR_ADDRESS_PATTERN, "[redacted-address]")
    .replace(CONTROL_CHAR_PATTERN, " ")
    .trim();
}

function sanitizeShortField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = scrubSensitiveText(value);
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_FIELD_LENGTH);
}

function sanitizeSample(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = scrubSensitiveText(value);
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_SAMPLE_LENGTH);
}

function sanitizeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:")) return "data:";
  if (lower.startsWith("blob:")) return "blob:";

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return scrubSensitiveText(`${parsed.origin}${parsed.pathname}`).slice(0, MAX_URL_LENGTH);
    }
    return scrubSensitiveText(`${parsed.protocol}//${parsed.host}${parsed.pathname}`).slice(
      0,
      MAX_URL_LENGTH,
    );
  } catch {
    const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? "";
    const cleaned = scrubSensitiveText(withoutQueryOrHash);
    return cleaned ? cleaned.slice(0, MAX_URL_LENGTH) : undefined;
  }
}

function extractSanitizedReport(
  body: Record<string, unknown>,
  fallbackUrl?: unknown,
): SanitizedCspReport | null {
  const effectiveDirective = sanitizeShortField(
    body.effectiveDirective ?? body["effective-directive"] ?? body["violated-directive"],
  );
  const blockedURL = sanitizeUrl(body.blockedURL ?? body["blocked-uri"]);
  const disposition = sanitizeShortField(body.disposition);
  const documentURL = sanitizeUrl(body.documentURL ?? body["document-uri"] ?? fallbackUrl);
  const sample = sanitizeSample(body.sample ?? body["script-sample"]);

  const report: SanitizedCspReport = {};
  if (effectiveDirective) report.effectiveDirective = effectiveDirective;
  if (blockedURL) report.blockedURL = blockedURL;
  if (disposition) report.disposition = disposition;
  if (documentURL) report.documentURL = documentURL;
  if (sample) report.sample = sample;

  return Object.keys(report).length > 0 ? report : null;
}

function extractReports(payload: unknown): SanitizedCspReport[] {
  const reports: SanitizedCspReport[] = [];

  const pushEntry = (entry: unknown) => {
    if (reports.length >= MAX_REPORTS_PER_BATCH || !isRecord(entry)) return;

    if (isRecord(entry["csp-report"])) {
      const sanitized = extractSanitizedReport(entry["csp-report"]);
      if (sanitized) reports.push(sanitized);
      return;
    }

    if (isRecord(entry.body)) {
      if (typeof entry.type === "string" && entry.type !== "csp-violation") {
        return;
      }
      const sanitized = extractSanitizedReport(entry.body, entry.url);
      if (sanitized) reports.push(sanitized);
      return;
    }

    const sanitized = extractSanitizedReport(entry);
    if (sanitized) reports.push(sanitized);
  };

  if (Array.isArray(payload)) {
    for (const item of payload) {
      pushEntry(item);
      if (reports.length >= MAX_REPORTS_PER_BATCH) break;
    }
  } else {
    pushEntry(payload);
  }

  return reports;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return null;
    }
  }

  if (!request.body) {
    return null;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  if (totalBytes === 0) {
    return null;
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(combined);
}

export async function POST(request: Request) {
  const rawContentType = request.headers.get("content-type") ?? "";
  const mediaType = rawContentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";

  if (!ACCEPTED_CONTENT_TYPES.has(mediaType)) {
    return new Response(null, { status: 204 });
  }

  const rawBody = await readBoundedText(request, MAX_CSP_REPORT_BYTES);
  if (!rawBody) {
    return new Response(null, { status: 204 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return new Response(null, { status: 204 });
  }

  const reports = extractReports(parsed);
  if (reports.length > 0) {
    console.warn(
      JSON.stringify({
        event: "csp_violation_report",
        count: reports.length,
        reports,
      }),
    );
  }

  return new Response(null, { status: 204 });
}
