import { type NextRequest, NextResponse } from "next/server";
import { buildAgentSetupMarkdown } from "@turq/wallet-core/agent-setup-prompt";
import { resolveRequestOrigin } from "@/lib/runtime-config";

export async function GET(request: NextRequest) {
  const webOrigin =
    resolveRequestOrigin(request.headers, request.nextUrl.origin || "http://localhost:3000") ??
    "http://localhost:3000";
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
