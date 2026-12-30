import { NextResponse, type NextRequest } from "next/server";

export const CSP_NONCE_HEADER = "x-nonce";
export const CSP_REPORT_ENDPOINT_NAME = "csp-endpoint";
export const CSP_REPORT_PATH = "/api/csp-report";

/**
 * Initial short HSTS max-age (5 minutes) for staged rollout before extending to 1 year.
 */
export const HSTS_HEADER_VALUE = "max-age=300";
export const CORP_HEADER_VALUE = "same-origin";
export const PERMISSIONS_POLICY_VALUE = "camera=(), geolocation=(), microphone=()";
export const COOP_GENERAL_VALUE = "same-origin-allow-popups";

/** Generates a 128-bit cryptographic nonce encoded as standard base64. */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Returns true for dApp popup approval routes that rely on window.opener + postMessage. */
export function isPopupOpenerRoute(pathname: string): boolean {
  return (
    pathname === "/connect" ||
    pathname.startsWith("/connect/") ||
    pathname === "/sign" ||
    pathname.startsWith("/sign/")
  );
}

/** Builds the enforced strict nonce-based Content-Security-Policy header value. */
export function buildCspHeader(nonce: string, options: { isDev?: boolean } = {}): string {
  const isDev = options.isDev ?? process.env.NODE_ENV === "development";
  const scriptSrc = [
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    "'wasm-unsafe-eval'",
    ...(isDev ? ["'unsafe-eval'"] : []),
    "'report-sample'",
  ].join(" ");

  return [
    `script-src ${scriptSrc}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "worker-src 'self'",
    `report-to ${CSP_REPORT_ENDPOINT_NAME}`,
  ].join("; ");
}

/** Builds the report-only Trusted Types CSP header value. */
export function buildReportOnlyCspHeader(): string {
  return `require-trusted-types-for 'script'; report-to ${CSP_REPORT_ENDPOINT_NAME}`;
}

/** Builds the Reporting-Endpoints header value for the given request origin. */
export function buildReportingEndpointsHeader(origin: string): string {
  const endpointUrl = new URL(CSP_REPORT_PATH, origin).toString();
  return `${CSP_REPORT_ENDPOINT_NAME}="${endpointUrl}"`;
}

export function proxy(request: NextRequest) {
  const nonce = generateCspNonce();
  const cspHeader = buildCspHeader(nonce);
  const reportOnlyCspHeader = buildReportOnlyCspHeader();
  const reportingEndpoints = buildReportingEndpointsHeader(request.nextUrl.origin);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  requestHeaders.set("Content-Security-Policy", cspHeader);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set("Content-Security-Policy", cspHeader);
  response.headers.set("Content-Security-Policy-Report-Only", reportOnlyCspHeader);
  response.headers.set("Reporting-Endpoints", reportingEndpoints);
  response.headers.set("Strict-Transport-Security", HSTS_HEADER_VALUE);
  response.headers.set("Cross-Origin-Resource-Policy", CORP_HEADER_VALUE);
  response.headers.set("Permissions-Policy", PERMISSIONS_POLICY_VALUE);
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");

  if (!isPopupOpenerRoute(request.nextUrl.pathname)) {
    response.headers.set("Cross-Origin-Opener-Policy", COOP_GENERAL_VALUE);
  }

  return response;
}

export const config = {
  matcher: [
    {
      source:
        "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|wasm|json)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
