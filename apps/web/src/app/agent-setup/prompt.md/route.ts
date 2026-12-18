import { type NextRequest, NextResponse } from "next/server";
import { buildAgentSetupMarkdown } from "@/lib/agent-setup-prompt";

function sanitizeHost(raw: string | null): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim() ?? "";
  if (!first || !/^[a-zA-Z0-9.:\[\]-]+$/.test(first)) {
    return null;
  }
  return first;
}

function resolveWebOrigin(request: NextRequest): string {
  const forwardedHost = sanitizeHost(request.headers.get("x-forwarded-host"));
  const headerHost = sanitizeHost(request.headers.get("host"));
  const host = forwardedHost ?? headerHost;

  const protoHeader = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto = protoHeader === "https" ? "https" : "http";

  if (host) {
    return `${proto}://${host}`;
  }
  return request.nextUrl.origin || "http://localhost:3000";
}

export async function GET(request: NextRequest) {
  const webOrigin = resolveWebOrigin(request);
  const apiBaseUrl = process.env.NEXT_PUBLIC_TURQ_API_URL ?? "http://127.0.0.1:4000";
  const markdown = buildAgentSetupMarkdown({ webOrigin, apiBaseUrl });

  return new NextResponse(markdown, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
