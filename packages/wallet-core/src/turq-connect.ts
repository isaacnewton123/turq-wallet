import type { SignedOffchainMessageResult } from "./crypto/worker-protocol";
import { WalletClientError } from "./error-catalog";
import { parseValidHttpOrigin } from "./url-origin";

export { parseValidHttpOrigin };

export type TurqConnectMethod =
  "turq:connect" | "turq:sign_auth_entry" | "turq:sign_transaction" | "turq:sign_message";

export type TurqDappRpcMethod =
  | "turq:is_connected"
  | "turq:get_network"
  | "turq:get_account"
  | "turq:disconnect"
  | TurqConnectMethod;

export interface TurqDappApprovalParams {
  appName?: string;
  onlyIfTrusted?: boolean;
  message?: string;
  preimageXdr?: string;
  unsignedXdr?: string;
  networkPassphrase?: string;
  summary?: string;
}

export interface TurqAccount {
  cAddress: string;
  publicKeyHex: string;
  network: string;
}

export interface TurqNetworkInfo {
  network: string;
  networkPassphrase: string;
}

export interface TurqSignedAuthEntry {
  cAddress: string;
  payloadHex: string;
  signatureHex: string;
}

export interface TurqSignedTransaction {
  cAddress: string;
  signedXdr: string;
  minResourceFeeStroops: string;
}

export type TurqSignedMessage = SignedOffchainMessageResult;

export interface TurqConnectResultMap {
  "turq:connect": TurqAccount;
  "turq:sign_message": TurqSignedMessage;
  "turq:sign_auth_entry": TurqSignedAuthEntry;
  "turq:sign_transaction": TurqSignedTransaction;
}

export type TurqConnectResult = TurqConnectResultMap[TurqConnectMethod];

export type TurqEventListener = (payload: unknown) => void;

export interface TurqProvider {
  readonly isTurq: true;
  readonly isPostQuantum: true;
  readonly algorithm: "ML-DSA-65";
  readonly version: string;
  request<T = unknown>(args: { method: string; params?: Record<string, unknown> }): Promise<T>;
  connect(options?: { appName?: string; onlyIfTrusted?: boolean }): Promise<TurqAccount>;
  disconnect(): Promise<{ disconnected: boolean }>;
  isConnected(): Promise<{ connected: boolean }>;
  getAccount(): Promise<TurqAccount | null>;
  getNetwork(): Promise<TurqNetworkInfo>;
  signMessage(
    message: string,
    options?: { appName?: string; summary?: string },
  ): Promise<TurqSignedMessage>;
  signAuthEntry(
    preimageXdr: string,
    options?: { appName?: string; summary?: string },
  ): Promise<TurqSignedAuthEntry>;
  signTransaction(
    unsignedXdr: string,
    options?: { networkPassphrase?: string; appName?: string; summary?: string },
  ): Promise<TurqSignedTransaction>;
  on(event: string, listener: TurqEventListener): void;
  off(event: string, listener: TurqEventListener): void;
}

export const SUPPORTED_TURQ_CONNECT_METHODS: readonly TurqConnectMethod[] = [
  "turq:connect",
  "turq:sign_auth_entry",
  "turq:sign_transaction",
  "turq:sign_message",
];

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

export interface BoundPostMessageRequest {
  rpcId: string | number | null;
  origin: string;
  payload: TurqConnectRequestPayload;
}

export interface PopupReplyTarget {
  target: WindowProxy;
  origin: string;
  rpcId: string | number | null;
}

export const RESERVED_ADMIN_DOMAIN_PREFIX = "turq-admin:";

export function isReservedAdminDomain(domain: string): boolean {
  return domain.trim().toLowerCase().startsWith(RESERVED_ADMIN_DOMAIN_PREFIX);
}

export function resolveOffchainSignMessageDomain(input: {
  postMessageOrigin?: string | null;
  callbackUrl?: string | null;
  requestOrigin?: string | null;
  appName?: string | null;
}): string {
  let domain: string;
  if (input.postMessageOrigin) {
    const validOrigin = parseValidHttpOrigin(input.postMessageOrigin);
    if (!validOrigin) {
      throw new Error("Invalid postMessage origin for message signing");
    }
    domain = validOrigin;
  } else if (input.callbackUrl) {
    const validOrigin = parseValidHttpOrigin(input.callbackUrl);
    if (!validOrigin) {
      throw new Error("Invalid callback origin for message signing");
    }
    domain = validOrigin;
  } else if (input.requestOrigin) {
    const validOrigin = parseValidHttpOrigin(input.requestOrigin);
    if (!validOrigin) {
      throw new Error("Request origin must be a valid http:// or https:// origin");
    }
    domain = validOrigin;
  } else {
    const trimmedAppName = input.appName?.trim();
    domain = trimmedAppName || "turqwallet.xyz";
  }

  if (isReservedAdminDomain(domain)) {
    throw new Error("Reserved Turq admin domain cannot be used for off-chain message signing");
  }

  return domain;
}

export function validateIncomingPostMessageRequest(input: {
  eventSource: MessageEventSource | null;
  eventOrigin: string;
  eventData: unknown;
  opener: WindowProxy | null;
  urlPayload: TurqConnectRequestPayload | null;
  urlParseError: string | null;
  lockedRequest: BoundPostMessageRequest | null;
  isTerminalState: boolean;
}): BoundPostMessageRequest | null {
  if (input.isTerminalState || input.lockedRequest !== null || input.urlParseError) {
    return null;
  }
  if (!input.opener || !input.eventSource || input.eventSource !== input.opener) {
    return null;
  }

  const validatedOrigin = parseValidHttpOrigin(input.eventOrigin);
  if (!validatedOrigin || validatedOrigin !== input.eventOrigin) {
    return null;
  }

  if (typeof input.eventData !== "object" || input.eventData === null) {
    return null;
  }

  const data = input.eventData as {
    jsonrpc?: unknown;
    id?: unknown;
    method?: unknown;
    params?: Partial<TurqConnectRequestPayload>;
  };

  if (data.jsonrpc !== "2.0" || typeof data.method !== "string") {
    return null;
  }
  if (!SUPPORTED_TURQ_CONNECT_METHODS.includes(data.method as TurqConnectMethod)) {
    return null;
  }

  const method = data.method as TurqConnectMethod;
  const rpcId: string | number | null =
    typeof data.id === "string" || typeof data.id === "number" ? data.id : null;
  const params = typeof data.params === "object" && data.params !== null ? data.params : undefined;

  if (input.urlPayload) {
    if (input.urlPayload.origin !== undefined) {
      const expectedOrigin = parseValidHttpOrigin(input.urlPayload.origin);
      if (!expectedOrigin || expectedOrigin !== validatedOrigin) {
        return null;
      }
    }
    if (input.urlPayload.rpcId !== undefined && input.urlPayload.rpcId !== null) {
      if (rpcId !== input.urlPayload.rpcId) {
        return null;
      }
    }
    if (method !== input.urlPayload.method) {
      return null;
    }
    if ((params?.message ?? undefined) !== (input.urlPayload.message ?? undefined)) {
      return null;
    }
    if ((params?.unsignedXdr ?? undefined) !== (input.urlPayload.unsignedXdr ?? undefined)) {
      return null;
    }
    if ((params?.preimageXdr ?? undefined) !== (input.urlPayload.preimageXdr ?? undefined)) {
      return null;
    }
    if (
      (params?.networkPassphrase ?? undefined) !== (input.urlPayload.networkPassphrase ?? undefined)
    ) {
      return null;
    }
    if ((params?.summary ?? undefined) !== (input.urlPayload.summary ?? undefined)) {
      return null;
    }
    if ((params?.appName ?? undefined) !== (input.urlPayload.appName ?? undefined)) {
      return null;
    }

    const boundRpcId = input.urlPayload.rpcId ?? rpcId;
    return {
      rpcId: boundRpcId,
      origin: validatedOrigin,
      payload: {
        ...input.urlPayload,
        rpcId: boundRpcId,
        origin: validatedOrigin,
      },
    };
  }

  return {
    rpcId,
    origin: validatedOrigin,
    payload: {
      rpcId,
      method,
      origin: validatedOrigin,
      appName: params?.appName,
      message: params?.message,
      unsignedXdr: params?.unsignedXdr,
      preimageXdr: params?.preimageXdr,
      networkPassphrase: params?.networkPassphrase,
      summary: params?.summary,
    },
  };
}

export function resolvePopupReplyTarget(input: {
  opener: WindowProxy | null;
  lockedRequest: BoundPostMessageRequest | null;
  urlPayload: TurqConnectRequestPayload | null;
}): PopupReplyTarget | null {
  if (!input.opener) {
    return null;
  }

  if (input.lockedRequest) {
    const validOrigin = parseValidHttpOrigin(input.lockedRequest.origin);
    if (!validOrigin) {
      return null;
    }
    if (input.urlPayload?.origin !== undefined) {
      const expectedOrigin = parseValidHttpOrigin(input.urlPayload.origin);
      if (!expectedOrigin || expectedOrigin !== validOrigin) {
        return null;
      }
    }
    return {
      target: input.opener,
      origin: validOrigin,
      rpcId: input.lockedRequest.rpcId,
    };
  }

  if (input.urlPayload?.origin) {
    const validOrigin = parseValidHttpOrigin(input.urlPayload.origin);
    if (!validOrigin) {
      return null;
    }
    return {
      target: input.opener,
      origin: validOrigin,
      rpcId: input.urlPayload.rpcId ?? null,
    };
  }

  return null;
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
    throw new WalletClientError(
      "CONNECT_INVALID_REQUEST",
      undefined,
      "Missing base64url request payload",
    );
  }
  let parsed: TurqConnectRequestPayload;
  try {
    const b64 = clean.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    parsed = JSON.parse(new TextDecoder().decode(bytes)) as TurqConnectRequestPayload;
  } catch (err) {
    throw new WalletClientError(
      "CONNECT_INVALID_REQUEST",
      undefined,
      err instanceof Error ? err.message : String(err),
    );
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.method !== "string") {
    throw new WalletClientError(
      "CONNECT_INVALID_REQUEST",
      undefined,
      "Malformed Turq Connect request payload",
    );
  }
  const validMethods: TurqConnectMethod[] = [
    "turq:connect",
    "turq:sign_auth_entry",
    "turq:sign_transaction",
    "turq:sign_message",
  ];
  if (!validMethods.includes(parsed.method)) {
    throw new WalletClientError(
      "CONNECT_UNSUPPORTED_METHOD",
      undefined,
      `Unsupported Turq Connect method "${parsed.method}"`,
    );
  }
  return parsed;
}

export function validateCallbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new WalletClientError("CONNECT_INVALID_CALLBACK_URL", undefined, "Empty callback URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WalletClientError(
      "CONNECT_INVALID_CALLBACK_URL",
      undefined,
      "Malformed callback URL",
    );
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
  throw new WalletClientError(
    "CONNECT_UNSAFE_CALLBACK_URL",
    undefined,
    "Callback URLs must use https: (or http://localhost / http://127.0.0.1 for local development)",
  );
}

export function buildCallbackResultUrl(callbackUrl: string, result: unknown): string {
  const validated = validateCallbackUrl(callbackUrl);
  const url = new URL(validated);
  url.hash = `turq_result=${encodeConnectPayload(result)}`;
  return url.toString();
}
