export type TurqConnectMethod =
  | "turq:connect"
  | "turq:sign_auth_entry"
  | "turq:sign_transaction"
  | "turq:sign_message";

export interface TurqConnectRequestPayload {
  rpcId?: string | number | null;
  method: TurqConnectMethod;
  origin?: string;
  appName?: string;
  message?: string;
  unsignedXdr?: string;
  preimageXdr?: string;
  networkPassphrase?: string;
  summary?: string;
}

export function encodeConnectPayload(payload: unknown): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeConnectRequestParam(encoded: string): TurqConnectRequestPayload {
  const clean = encoded.trim();
  if (!clean) {
    throw new Error("Missing base64url request payload");
  }
  const b64 = clean.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as TurqConnectRequestPayload;
  if (!parsed || typeof parsed !== "object" || typeof parsed.method !== "string") {
    throw new Error("Malformed Turq Connect request payload");
  }
  const validMethods: TurqConnectMethod[] = [
    "turq:connect",
    "turq:sign_auth_entry",
    "turq:sign_transaction",
    "turq:sign_message",
  ];
  if (!validMethods.includes(parsed.method)) {
    throw new Error(`Unsupported Turq Connect method "${parsed.method}"`);
  }
  return parsed;
}

export function validateCallbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Empty callback URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Malformed callback URL");
  }
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  ) {
    return parsed.toString();
  }
  throw new Error(
    "Callback URLs must use https: (or http://localhost / http://127.0.0.1 for local development)",
  );
}

export function buildCallbackResultUrl(callbackUrl: string, result: unknown): string {
  const validated = validateCallbackUrl(callbackUrl);
  const url = new URL(validated);
  url.hash = `turq_result=${encodeConnectPayload(result)}`;
  return url.toString();
}
