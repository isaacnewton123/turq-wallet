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

export const TURQ_INITIALIZED_EVENT = "turq#initialized" as const;
export const SEP60_ANNOUNCE_PROVIDER = "sep0060:announceProvider" as const;
export const SEP60_REQUEST_PROVIDER = "sep0060:requestProvider" as const;
export const TURQ_WALLET_RDNS = "xyz.turqwallet" as const;
export const TURQ_WALLET_NAME = "Turq Wallet" as const;
export const STELLAR_TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015" as const;
export const STELLAR_PUBLIC_NETWORK_PASSPHRASE =
  "Public Global Stellar Network ; September 2015" as const;
export const TURQ_WALLET_ICON_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAmESURBVHhe7Zxbjx1HEceNAwSFBHjBJjF8AiIu4j0iiKtAIkSCEBASwpsEZMfrcEkCIVwSDEgInG+QOAkiFkIyxBDgwV/A3yBI+AWS3ax5IN6z5EzX/9+oerpnemrmzKwvD3uO+yfN7mxPde90VU9PdXf17NtXKBQKhUKhUCgUCoVCoVAoFAqFQqFQKBQKhUKhoGxvbx/03r/j4sWLt5C8OTtu8d6/3coXrjHz+fwbAF4n+RqADUA2SG6Q2CT5CikP2jyFa4BU1WPOuaf03MP/2I8gVbVu8xeuAhF5JCmXwImQVlVtGqk/4xERecSWUzBon03yttlsFg7GI5yTetyqciLVA61mvQdcMAJFfpCn54jIA0EmlRXLbcqezW7z3r/Z3tN1w3w+/yCAfwLYATDTgzRHnf6sypP8cq5gAic1XUQey9PDNco9Mc8pkk150CP8H00LxyGSd9O5j9n7W2m896r816ziFgG45zSfiNybpf0ilUeRH6V0NZSmATjVFLAA9ago8m2S29og8ntcWebz+YdIbtUqyPrsCQic0vze+/sA/NSWC+AEybV4/qzNv4CDIvPDeqINYuWNcLkt3wIgPAljqIzNN8JBEVlLfwDY0gZiy1wJSH68W/crI70ThuBgy1/8lM1ms1tFJDwBCR1fzOfzD9uylxrv/T7n3N0kj4rIfRRZC78pR0TkOMl1Utbr31wXkXUAf8uU0lEkgOdt+cMtv84D4CWSx0L5IqF8EXmQ5NtE5EgvF/Fv7/078/+x1Hjvb1DX79KlSwdIHtDf+gK0cjne+/0kX4wq6bVk5+oXswLgdOdioJYn8Efv/Zu6pbeQfMjmASA7Ozvvs7JLi/rzBHbaitZo67eyOWo41AocJL0TROR+e00hcebcuXM32HJzSB7PcoSf6hrPZrNDVnZpqQdVeKOtaI2IPGRlLfHp+ZPNmyA5OE4AoHn22/IsXQM0eVfRAJzZipLjT0Bi0gjxxSwiwQgA/qJ5bDlD6D3Y8lbQADr8R98AE11QTt0dyUIjOOeCEZxzd+r0tM2/CO0GbVkraIDQBUUDtC9UUu63slMAiC/mnFQeJ8cJFp0zsqWtqAHqLih3KQH8ddddxcsvv7Wqqo/oOdi+mPsuausdTVF3beEeOqgBdJ7Iyi8taoC2el13Ul3N8+fPT85KJlfTOffZ+m+JRuiWp+xmxKwzoa2bm2jLWikDKB54ulPXDNYey8IngdkgCwBI97mQTi50UcnFRoju7cL3CYBnbJ6lRRdTRORbeo4xI5Bnve8/CQSet7JqhOjx6GBtoRHsiFmJLf+slU0k5es9i1SP2vxLhUjVeBgU+aqmjRlB3cd8hKwKtDIJAGdV5vTp0/vBxa2Z5Ave+3eprHZ15NBLvIZkUL7ea0qTqvphW6MlYsi/FpGv6bUxI5C8M8g4NzC3UxP77hvT/5rqUnSGU58WQBYrP053k2yUrwDu11m1lgOSNxH4b16RROqOnHPP2GuUZiVrofIB0e6j11UFj8YYAYBzzn0qlNlzXzueUxpNfzOXAPCkpst8vra9vf0e+z/3LHWcDjbzyiQAPJHk8oUTitQrWc6ZKeV83BCU2FN+In8SVPkkg/IhtuXnym+ntwk80aa7oHySj9eubt2NLQVqAI3ZaWoZIfn9nizwnE5N6/nwSlYaM4SWv9BTSkQj/IHkF/TvftfUKj+NnnMA93MAv9FzqaqHQw7yPxr4ZWX3LIMGmAgTGZ7Pr4mj38mJNcvYC1efNCufIyKPJlkSGvy1PAbQsMHcAOqKWpmcCeUHb+dyiC/chS/lsVU1JVd+LS8bWicrt2eJsZoX9eZF5Lsx7SSAX1lZwI24mvKiynjvP0/y95fRBS1u+dHP92FFDr+1+YdijTT0cakMoMt5UhN8aBI/S5XR6IUkR3JM+aHlO+c+SaCq08ZHzGGQNap8lwZZWXhLO1gD2vvM0XXipeqCdNlRRL4ez0/klcleuKbb6Xg7QfkkP0EyKD+bwFMF94ygytfuqlNi7b2kfMHPz5WflRmMQLJdWetMGsolcmvXU9x7BsA91VSoVn7w88eUrwrWZURy/oHmqpnxjIszjREuXLhwY7/bycp0LijfOffR5mpvFrWeO7Ira4qIHNOF/6VCb1iy/pTklzS9r/wWVWKaGVW/m4BOIwySe0Zj3Y6Lyg9y5LtJ/NnKJNQljnL3pDRVflurJUREvqfBT3qu67fdKiup2wnTC71B1qjBJHg6+0n5Iklnr2tsqC1PDdx/WlryhX5SHrb5l5YxRU5NR0/lVRnn3GdINEYYm1KuF2IWz6JeycrankbDUmwlE3m3M8aYEUCcURnn3KdJ6mz172x+S1wNW/gk6CKSzbO0xJj8bFG+8XZeGmv5luGpihoRCU9CnPl8i807RBwz9JYkY+j6ahlA4/Jj7TIDXNGi/EIPSr0jKz9FVXU3f4Ry6j0Eq2yAWFFy13u5Njc3dTdN2EjRif237mQ987nrp6oblpJcYVmtqIiOATKmQhMT9dxOPcgi5V5NG9uAEUbMu3ivKMMGWLGwlKsxQHAzTXwoya/oNXUz8/Sc6NZOPgkaHjmQ942VM8BQZNyUAXREDOCMzafo6pXK6FKivZZgvVY8aoShyDiS/1upd8DOzs57cx89MRacu4uIhxeS7Jh3FJ6EiQhpXW70YQf+9sGwb4w8NGW4pUJnR0n8K1NL/VPkSNwkETZPxI0Tehzruoe9eZvefP6YEQD5u5Yb/8dx3Qyiv+NxhIwbRkTWdBMJ6e6y5S89cVtqvUgTPSGKHA6tb5Jx5SfIvDtiz0PaDSTEreq21fl8fjvYrpTFFncgq357OpA2pvxEZ6E/c3m7sDcbqkDCdydut2WuFGoEkq9qhXWDXNcAQ8SnJQVNkYdTuEiORls0u+NHvCPbnTWp5Ibemy13JSH5fv3iiYh8R/eLWWVY0sSaTmmnNBF5PJUH4JdZenBRNU9TwAQAXl35lm+pquoOOndX/FxA9vmA+pMC9ecFuE02sZrNHH1C1xv0GgC78BOM4L1/uv1UQf4/Osc/rpuWP0QMlm0+oGE+qhE/1pFvwut2H/qtCJUh8GSe3owT2g9/dI7sgyA32XsqGHRRJ1NtrueASBUCvkg2i+ravdlyCleBSHW0q/YuJH+ics65k1NxSIUrRESOqgcVw0Q2AQlH/Pt1DaK1eQrXmK2trZv1o30ap5Mfmja1+75QKBQKhUKhUCgUCoVCoVAoFAqFQqFQKBQKhcJ1xP8B9X7FL2IEMqoAAAAASUVORK5CYII=";

export type Sep43ErrorCode = -1 | -2 | -3 | -4;

export interface Sep43Error {
  code: Sep43ErrorCode;
  message: string;
  ext?: Array<string>;
}

export interface Sep43SignOptions {
  networkPassphrase?: string;
  address?: string;
}

export interface Sep43SignTransactionOptions extends Sep43SignOptions {
  submit?: boolean;
  submitUrl?: string;
}

export interface Sep43AddressResult {
  address: string;
  publicKeyHex?: string;
  network?: string;
}

export interface Sep43NetworkResult {
  network: string;
  networkPassphrase: string;
}

export interface Sep43SignTransactionResult {
  signedTxXdr: string;
  signerAddress?: string;
  minResourceFeeStroops?: string;
}

export interface Sep43SignAuthEntryResult {
  signedAuthEntry: string;
  signerAddress?: string;
  payloadHex?: string;
  signatureHex?: string;
}

export interface Sep43SignMessageResult {
  signedMessage: string;
  signerAddress?: string;
  signatureHex?: string;
  digestHex?: string;
  timestamp?: number;
  publicKeyHex?: string;
  context?: string;
  domain?: string;
  message?: string;
}

export interface StellarProvider {
  getAddress(): Promise<Sep43AddressResult>;
  getNetwork(): Promise<Sep43NetworkResult>;
  signTransaction(
    xdr: string,
    opts?: Sep43SignTransactionOptions,
  ): Promise<Sep43SignTransactionResult>;
  signAuthEntry(authEntry: string, opts?: Sep43SignOptions): Promise<Sep43SignAuthEntryResult>;
  signMessage(message: string, opts?: Sep43SignOptions): Promise<Sep43SignMessageResult>;
}

export interface StellarProviderInfo {
  readonly uuid: string;
  readonly name: string;
  readonly icon: string;
  readonly rdns: string;
  readonly version?: string;
}

export interface StellarProviderDetail {
  readonly info: StellarProviderInfo;
  readonly provider: StellarProvider;
}

export interface StellarAnnounceProviderEvent extends CustomEvent<StellarProviderDetail> {
  readonly type: typeof SEP60_ANNOUNCE_PROVIDER;
}

export function hexToBase64(hex: string): string {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Invalid hex string");
  }
  let binary = "";
  for (let i = 0; i < clean.length; i += 2) {
    binary += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  }
  return btoa(binary);
}

export function base64ToHex(b64: string): string {
  const binary = atob(b64.trim());
  let hex = "";
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex;
}

export function mapPassphraseToSep43Network(
  networkPassphrase: string,
  fallbackNetwork?: string,
): string {
  if (networkPassphrase === STELLAR_TESTNET_NETWORK_PASSPHRASE) {
    return "TESTNET";
  }
  if (networkPassphrase === STELLAR_PUBLIC_NETWORK_PASSPHRASE) {
    return "PUBLIC";
  }
  return fallbackNetwork?.trim() || "CUSTOM";
}

export function createSep43Error(
  code: Sep43ErrorCode,
  message: string,
  ext?: Array<string>,
): Error & Sep43Error {
  const err = new Error(message) as Error & Sep43Error;
  err.code = code;
  if (ext && ext.length > 0) {
    err.ext = ext;
  }
  return err;
}

const SEP43_NETWORK_ERROR_RE =
  /\b(horizon|soroban rpc|simulateTransaction|network error|failed to fetch)\b/i;

export function mapTurqRpcErrorToSep43(err: unknown): Error & Sep43Error {
  const rawCode =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "object" &&
          err !== null &&
          "message" in err &&
          typeof err.message === "string"
        ? err.message
        : String(err || "Request failed in Turq Wallet.");
  const rawExt =
    typeof err === "object" && err !== null && "ext" in err && Array.isArray(err.ext)
      ? err.ext.filter((item): item is string => typeof item === "string")
      : undefined;

  if (rawCode === -1 || rawCode === -2 || rawCode === -3 || rawCode === -4) {
    return err instanceof Error
      ? (err as Error & Sep43Error)
      : createSep43Error(rawCode, rawMessage, rawExt);
  }
  if (rawCode === 4001 || rawCode === 4100) {
    return createSep43Error(-4, rawMessage, rawExt);
  }
  if (rawCode === -32601 || rawCode === -32602) {
    return createSep43Error(-3, rawMessage, rawExt);
  }
  if (SEP43_NETWORK_ERROR_RE.test(rawMessage)) {
    return createSep43Error(-2, rawMessage, rawExt);
  }
  return createSep43Error(-1, rawMessage, rawExt);
}

const SEP60_RDNS_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SEP60_ICON_DATA_URI_RE = /^data:image\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;[^,]*)?,/i;

export function isValidSep60Rdns(rdns: unknown): rdns is string {
  return typeof rdns === "string" && rdns.length <= 253 && SEP60_RDNS_RE.test(rdns);
}

export function isValidSep60IconDataUri(icon: unknown): icon is string {
  return typeof icon === "string" && SEP60_ICON_DATA_URI_RE.test(icon);
}

export function isValidSep60ProviderDetail(detail: unknown): detail is StellarProviderDetail {
  if (typeof detail !== "object" || detail === null) {
    return false;
  }
  const candidate = detail as { info?: unknown; provider?: unknown };
  if (typeof candidate.info !== "object" || candidate.info === null) {
    return false;
  }
  if (typeof candidate.provider !== "object" || candidate.provider === null) {
    return false;
  }
  const info = candidate.info as Record<string, unknown>;
  if (typeof info.uuid !== "string" || !info.uuid.trim()) {
    return false;
  }
  if (typeof info.name !== "string" || !info.name.trim()) {
    return false;
  }
  if (!isValidSep60IconDataUri(info.icon)) {
    return false;
  }
  if (!isValidSep60Rdns(info.rdns)) {
    return false;
  }
  if (info.version !== undefined && (typeof info.version !== "string" || !info.version.trim())) {
    return false;
  }
  const provider = candidate.provider as Record<string, unknown>;
  return (
    typeof provider.getAddress === "function" &&
    typeof provider.getNetwork === "function" &&
    typeof provider.signTransaction === "function" &&
    typeof provider.signAuthEntry === "function" &&
    typeof provider.signMessage === "function"
  );
}

export interface Sep60EventTargetLike {
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
  removeEventListener?: (type: string, listener: (event: Event) => void) => void;
  dispatchEvent?: (event: Event) => boolean;
}

export interface Sep60Discovery {
  start(): void;
  stop(): void;
  request(): void;
  getProviders(): StellarProviderDetail[];
  findByRdns(rdns: string): StellarProviderDetail | null;
  waitForProviderByRdns(rdns: string, timeoutMs?: number): Promise<StellarProviderDetail | null>;
  subscribe(listener: (providers: StellarProviderDetail[]) => void): () => void;
}

export function createSep60Discovery(
  target: Sep60EventTargetLike | null | undefined,
): Sep60Discovery {
  const byUuid = new Map<string, StellarProviderDetail>();
  const subscribers = new Set<(providers: StellarProviderDetail[]) => void>();
  let started = false;

  const snapshot = (): StellarProviderDetail[] => Array.from(byUuid.values());

  const notifySubscribers = () => {
    const providers = snapshot();
    for (const listener of subscribers) {
      try {
        listener(providers);
      } catch {
        // Isolate subscriber errors
      }
    }
  };

  const onAnnounce = (event: Event) => {
    const detail = (event as { detail?: unknown }).detail;
    if (!isValidSep60ProviderDetail(detail)) {
      return;
    }
    const uuid = detail.info.uuid;
    const existing = byUuid.get(uuid);
    if (existing) {
      // Ignore identical re-announcements; reject spoofing collisions with a different provider reference
      return;
    }
    byUuid.set(uuid, detail);
    notifySubscribers();
  };

  const dispatchRequest = () => {
    if (!target || typeof target.dispatchEvent !== "function") {
      return;
    }
    try {
      const requestEvent =
        typeof Event === "function"
          ? new Event(SEP60_REQUEST_PROVIDER)
          : ({ type: SEP60_REQUEST_PROVIDER } as Event);
      target.dispatchEvent(requestEvent);
    } catch {
      // Ignore incompatible event targets
    }
  };

  const start = () => {
    if (started) return;
    started = true;
    if (target && typeof target.addEventListener === "function") {
      target.addEventListener(SEP60_ANNOUNCE_PROVIDER, onAnnounce);
    }
    dispatchRequest();
  };

  const stop = () => {
    if (!started) return;
    started = false;
    if (target && typeof target.removeEventListener === "function") {
      target.removeEventListener(SEP60_ANNOUNCE_PROVIDER, onAnnounce);
    }
  };

  const request = () => {
    if (!started) {
      start();
      return;
    }
    dispatchRequest();
  };

  const findByRdns = (rdns: string): StellarProviderDetail | null => {
    const normalized = rdns.trim().toLowerCase();
    for (const detail of byUuid.values()) {
      if (detail.info.rdns.toLowerCase() === normalized) {
        return detail;
      }
    }
    return null;
  };

  const waitForProviderByRdns = (
    rdns: string,
    timeoutMs = 1500,
  ): Promise<StellarProviderDetail | null> => {
    start();
    const existing = findByRdns(rdns);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (match: StellarProviderDetail | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        resolve(match);
      };
      const unsubscribe = subscribe(() => {
        const match = findByRdns(rdns);
        if (match) {
          finish(match);
        }
      });
      const timer = setTimeout(() => finish(findByRdns(rdns)), timeoutMs);
      request();
    });
  };

  const subscribe = (listener: (providers: StellarProviderDetail[]) => void): (() => void) => {
    start();
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  };

  return {
    start,
    stop,
    request,
    getProviders: snapshot,
    findByRdns,
    waitForProviderByRdns,
    subscribe,
  };
}
