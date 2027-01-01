import { WalletCryptoError, parseWasmCryptoError } from "./crypto/worker-protocol";
import {
  WalletClientError,
  formatAmountValidationError,
  formatCryptoError,
  formatKnownApiError,
  formatWalletError,
  isKnownApiErrorCode,
} from "./error-catalog";
import {
  HEALTH_CHECK_TIMEOUT_MS,
  TX_BROADCAST_TIMEOUT_MS,
  fetchWithTimeout,
  isAbortError,
  isTimeoutError,
} from "./fetch-with-timeout";
import { AmountValidationError } from "./stroops-format";
import type {
  AccountInfoResponse,
  ApprovalItemResponse,
  ApprovalRecord,
  ApprovalSseEvent,
  ApprovalSummary,
  ApprovePairingInput,
  ApprovePairingResponse,
  ClassicAuditReport,
  CreateTokenInput,
  CreateTokenResponse,
  DappEntry,
  DeployAccountResponse,
  FundAccountResponse,
  HealthResponse,
  PairingSessionPublic,
  ScopedTokenSummary,
  SponsorTxResponse,
  WalletActivityItem,
} from "./types";

export interface AdminProofHeaders {
  address: string;
  timestamp: number;
  nonce: string;
  signatureHex: string;
}

export type AdminProofSigner = (
  method: string,
  pathAndQuery: string,
  rawBody: string,
) => Promise<AdminProofHeaders>;

export interface ActionableErrorDetail {
  summary: string;
  technicalDetail?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly technicalDetail?: string;

  constructor(status: number, code: string, message: string, technicalDetail?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    const trimmed = technicalDetail?.trim();
    this.technicalDetail = trimmed ? trimmed : undefined;
  }
}

const RAW_FALLBACK_API_ERROR_CODES: ReadonlySet<string> = new Set([
  "SIMULATION_FAILED",
  "TX_FAILED_ONCHAIN",
  "TX_REJECTED_BY_RPC",
  "RELAYER_FEE_CEILING_EXCEEDED",
  "UPSTREAM_STELLAR_ERROR",
  "UNSUPPORTED_ENVELOPE_TYPE",
  "RELAYER_SINGLE_OP_REQUIRED",
  "RELAYER_OP_SOURCE_FORBIDDEN",
  "RELAYER_HOST_FN_FORBIDDEN",
  "RELAYER_OPERATION_FORBIDDEN",
  "RELAYER_AUTH_FORBIDDEN",
]);

export function formatActionableErrorDetail(err: unknown): ActionableErrorDetail {
  if (err instanceof ApiError) {
    const summary = isKnownApiErrorCode(err.code)
      ? formatKnownApiError(err.code, err.message)
      : err.message;
    if (err.code === "INTERNAL_ERROR") {
      return { summary };
    }
    const rawFallback =
      !err.technicalDetail &&
      RAW_FALLBACK_API_ERROR_CODES.has(err.code) &&
      err.message.trim().length > 0 &&
      err.message.trim() !== summary
        ? err.message.trim()
        : undefined;
    const technicalDetail = err.technicalDetail ?? rawFallback;
    return technicalDetail ? { summary, technicalDetail } : { summary };
  }
  if (err instanceof WalletClientError) {
    const summary = formatWalletError(err.code);
    return err.technicalDetail ? { summary, technicalDetail: err.technicalDetail } : { summary };
  }
  if (err instanceof WalletCryptoError) {
    return { summary: formatCryptoError(err.code) };
  }
  if (err instanceof AmountValidationError) {
    return { summary: formatAmountValidationError(err.code) };
  }
  if (isTimeoutError(err)) {
    return {
      summary:
        "Request timed out. The server took too long to respond. Check your connection and retry.",
    };
  }
  if (isAbortError(err)) {
    return { summary: "Request was cancelled." };
  }
  const parsedCrypto = parseWasmCryptoError(err);
  if (parsedCrypto.code) {
    return { summary: formatCryptoError(parsedCrypto.code) };
  }
  return { summary: err instanceof Error ? err.message : String(err) };
}

export function formatActionableError(err: unknown): string {
  return formatActionableErrorDetail(err).summary;
}

/**
 * Detects whether a simulation or submission failure indicates that the user's
 * wallet contract has not been deployed on-chain yet, using typed error codes
 * and structured `technicalDetail` rather than user-facing summary copy.
 */
export function isUndeployedAccountError(err: unknown): boolean {
  if (err instanceof ApiError && err.code === "ACCOUNT_NOT_DEPLOYED") {
    return true;
  }

  let diagnostic = "";
  if (err instanceof ApiError) {
    diagnostic = err.technicalDetail ?? "";
  } else if (err instanceof WalletClientError) {
    diagnostic = err.technicalDetail ?? "";
  } else if (err instanceof Error) {
    diagnostic = err.message;
  }

  if (!diagnostic) {
    diagnostic = formatActionableErrorDetail(err).technicalDetail ?? "";
  }

  const normalized = diagnostic.toLowerCase();
  return (
    normalized.includes("missing") ||
    normalized.includes("not found") ||
    normalized.includes("non-existing") ||
    normalized.includes("account_not_deployed")
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const abortErr = new Error(
    "Request was cancelled",
    signal.reason !== undefined ? { cause: signal.reason } : undefined,
  );
  abortErr.name = "AbortError";
  throw abortErr;
}

export function createTurqApiClient(getBaseUrl: () => string) {
  async function apiRequest<T>(
    path: string,
    init?: RequestInit & { adminProof?: AdminProofHeaders; baseUrl?: string; timeoutMs?: number },
  ): Promise<T> {
    const { adminProof, baseUrl, ...fetchInit } = init ?? {};
    const base = (baseUrl ?? getBaseUrl()).replace(/\/+$/, "");
    const url = `${base}${path}`;
    const headers = new Headers(fetchInit.headers);
    if (fetchInit.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    if (adminProof) {
      headers.set("x-turq-address", adminProof.address);
      headers.set("x-turq-timestamp", String(adminProof.timestamp));
      headers.set("x-turq-nonce", adminProof.nonce);
      headers.set("x-turq-signature", adminProof.signatureHex);
    }

    const resp = await fetchWithTimeout(url, {
      ...fetchInit,
      headers,
      cache: "no-store",
    });

    if (!resp.ok) {
      let code = "HTTP_ERROR";
      let message = `Request failed (${resp.status})`;
      let technicalDetail: string | undefined;
      try {
        const payload = (await resp.json()) as {
          error?: { code?: string; message?: string; technical_detail?: string };
        };
        if (payload?.error?.code) code = payload.error.code;
        if (payload?.error?.message) message = payload.error.message;
        if (
          typeof payload?.error?.technical_detail === "string" &&
          payload.error.technical_detail.trim().length > 0
        ) {
          technicalDetail = payload.error.technical_detail.trim();
        }
      } catch {
        // Keep generic HTTP error details
      }
      throw new ApiError(resp.status, code, message, technicalDetail);
    }

    return (await resp.json()) as T;
  }

  async function signedGetRequest<T>(
    path: string,
    signProof: AdminProofSigner,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    const adminProof = await signProof("GET", path, "");
    throwIfAborted(signal);
    return apiRequest<T>(path, signal ? { adminProof, signal } : { adminProof });
  }

  return {
    getHealth(
      baseUrl?: string,
      options?: { signal?: AbortSignal; priority?: "high" | "low" | "auto" },
    ): Promise<HealthResponse> {
      return apiRequest("/api/v1/health", {
        baseUrl,
        timeoutMs: HEALTH_CHECK_TIMEOUT_MS,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.priority ? { priority: options.priority } : {}),
      });
    },

    deployAccount(mlDsaPublicKeyHex: string): Promise<DeployAccountResponse> {
      return apiRequest("/api/v1/accounts/deploy", {
        method: "POST",
        body: JSON.stringify({ ml_dsa_public_key_hex: mlDsaPublicKeyHex }),
        timeoutMs: TX_BROADCAST_TIMEOUT_MS,
      });
    },

    fundAccount(cAddress: string): Promise<FundAccountResponse> {
      return apiRequest(`/api/v1/accounts/${encodeURIComponent(cAddress)}/fund`, {
        method: "POST",
        timeoutMs: TX_BROADCAST_TIMEOUT_MS,
      });
    },

    getAccount(cAddress: string, signal?: AbortSignal): Promise<AccountInfoResponse> {
      return apiRequest(
        `/api/v1/accounts/${encodeURIComponent(cAddress)}`,
        signal ? { signal } : undefined,
      );
    },

    async listAccountActivity(
      cAddress: string,
      limit = 50,
      signal?: AbortSignal,
    ): Promise<WalletActivityItem[]> {
      const res = await apiRequest<{ c_address: string; items: WalletActivityItem[] }>(
        `/api/v1/accounts/${encodeURIComponent(cAddress)}/activity?limit=${limit}`,
        signal ? { signal } : undefined,
      );
      return res.items;
    },

    sponsorTx(signedTxXdr: string): Promise<SponsorTxResponse> {
      return apiRequest("/api/v1/tx/sponsor", {
        method: "POST",
        body: JSON.stringify({ signed_tx_xdr: signedTxXdr }),
        timeoutMs: TX_BROADCAST_TIMEOUT_MS,
      });
    },

    auditClassicAccount(gAddress: string, signal?: AbortSignal): Promise<ClassicAuditReport> {
      return apiRequest(
        `/api/v1/audit/${encodeURIComponent(gAddress)}`,
        signal ? { signal } : undefined,
      );
    },

    async listDapps(category?: string, signal?: AbortSignal): Promise<DappEntry[]> {
      const query =
        category && category !== "all" ? `?category=${encodeURIComponent(category)}` : "";
      const res = await apiRequest<{ dapps: DappEntry[] }>(
        `/api/v1/dapps${query}`,
        signal ? { signal } : undefined,
      );
      return res.dapps;
    },

    async createScopedToken(
      input: CreateTokenInput,
      signProof: AdminProofSigner,
    ): Promise<CreateTokenResponse> {
      const path = "/api/v1/tokens";
      const rawBody = JSON.stringify(input);
      const adminProof = await signProof("POST", path, rawBody);
      return apiRequest(path, {
        method: "POST",
        body: rawBody,
        adminProof,
      });
    },

    async listTokens(
      cAddress: string,
      signProof: AdminProofSigner,
      signal?: AbortSignal,
    ): Promise<ScopedTokenSummary[]> {
      const path = `/api/v1/tokens/${encodeURIComponent(cAddress)}`;
      const res = await signedGetRequest<{ tokens: ScopedTokenSummary[] }>(path, signProof, signal);
      return res.tokens;
    },

    async revokeToken(
      tokenId: string,
      signProof: AdminProofSigner,
    ): Promise<{ token_id: string; revoked: boolean; cancelled_approvals: number }> {
      const path = `/api/v1/tokens/${encodeURIComponent(tokenId)}`;
      const adminProof = await signProof("DELETE", path, "");
      return apiRequest(path, {
        method: "DELETE",
        adminProof,
      });
    },

    async listApprovals(
      cAddress: string,
      signProof: AdminProofSigner,
      status?: string,
      signal?: AbortSignal,
    ): Promise<ApprovalSummary[]> {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const path = `/api/v1/approvals/${encodeURIComponent(cAddress)}${query}`;
      const res = await signedGetRequest<{ approvals: ApprovalSummary[] }>(path, signProof, signal);
      return res.approvals;
    },

    getApprovalItem(
      approvalId: string,
      signProof: AdminProofSigner,
      signal?: AbortSignal,
    ): Promise<ApprovalItemResponse> {
      const path = `/api/v1/approvals/item/${encodeURIComponent(approvalId)}`;
      return signedGetRequest<ApprovalItemResponse>(path, signProof, signal);
    },

    submitApproval(
      approvalId: string,
      signedTxXdr: string,
    ): Promise<{ approval: ApprovalRecord; stellar_lab_url: string }> {
      return apiRequest(`/api/v1/approvals/${encodeURIComponent(approvalId)}/submit`, {
        method: "POST",
        body: JSON.stringify({ signed_tx_xdr: signedTxXdr }),
        timeoutMs: TX_BROADCAST_TIMEOUT_MS,
      });
    },

    async rejectApproval(
      approvalId: string,
      reason: string | undefined,
      signProof: AdminProofSigner,
    ): Promise<ApprovalRecord> {
      const path = `/api/v1/approvals/${encodeURIComponent(approvalId)}/reject`;
      const rawBody = JSON.stringify({ reason });
      const adminProof = await signProof("POST", path, rawBody);
      return apiRequest(path, {
        method: "POST",
        body: rawBody,
        adminProof,
      });
    },

    async freezeWallet(
      cAddress: string,
      isFrozen: boolean,
      txHash: string | undefined,
      signProof: AdminProofSigner,
    ): Promise<{ c_address: string; is_frozen: boolean; cancelled_approvals: number }> {
      const path = `/api/v1/wallets/${encodeURIComponent(cAddress)}/freeze`;
      const rawBody = JSON.stringify({ is_frozen: isFrozen, tx_hash: txHash });
      const adminProof = await signProof("POST", path, rawBody);
      return apiRequest(path, {
        method: "POST",
        body: rawBody,
        adminProof,
      });
    },

    getPairingSession(pairingId: string, signal?: AbortSignal): Promise<PairingSessionPublic> {
      return apiRequest(
        `/api/v1/pairing/${encodeURIComponent(pairingId)}`,
        signal ? { signal } : undefined,
      );
    },

    async approvePairing(
      pairingId: string,
      input: ApprovePairingInput,
      signProof: AdminProofSigner,
    ): Promise<ApprovePairingResponse> {
      const path = `/api/v1/pairing/${encodeURIComponent(pairingId)}/approve`;
      const rawBody = JSON.stringify(input);
      const adminProof = await signProof("POST", path, rawBody);
      return apiRequest(path, {
        method: "POST",
        body: rawBody,
        adminProof,
      });
    },

    async rejectPairing(
      pairingId: string,
      reason: string | undefined,
      signProof: AdminProofSigner,
    ): Promise<PairingSessionPublic> {
      const path = `/api/v1/pairing/${encodeURIComponent(pairingId)}/reject`;
      const rawBody = JSON.stringify({ reason });
      const adminProof = await signProof("POST", path, rawBody);
      return apiRequest(path, {
        method: "POST",
        body: rawBody,
        adminProof,
      });
    },

    subscribeApprovalStream(
      cAddress: string,
      signProof: AdminProofSigner,
      onEvent: (ev: ApprovalSseEvent) => void,
      onError?: () => void,
      onReconnect?: () => void,
    ): () => void {
      const path = `/api/v1/approvals/${encodeURIComponent(cAddress)}/stream`;
      let closed = false;
      let hadDisconnect = false;
      let controller: AbortController | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let attempt = 0;

      const scheduleReconnect = () => {
        if (closed) return;
        const delayMs = Math.min(1000 * 2 ** attempt, 15_000);
        attempt = Math.min(attempt + 1, 10);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connect();
        }, delayMs);
      };

      const dispatchBlock = (block: string) => {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const rawLine of block.split("\n")) {
          if (!rawLine || rawLine.startsWith(":")) continue;
          if (rawLine.startsWith("event:")) {
            eventName = rawLine.slice(6).trim();
          } else if (rawLine.startsWith("data:")) {
            dataLines.push(rawLine.slice(5).trimStart());
          }
        }
        if (eventName !== "approval" || dataLines.length === 0) return;
        try {
          const parsed = JSON.parse(dataLines.join("\n")) as ApprovalSseEvent;
          if (parsed?.approval_id) {
            onEvent(parsed);
          }
        } catch {
          // Ignore keepalive or malformed frame
        }
      };

      const connect = async () => {
        if (closed) return;
        const currentController = new AbortController();
        controller = currentController;
        try {
          const adminProof = await signProof("GET", path, "");
          if (closed || currentController.signal.aborted) return;

          const base = getBaseUrl().replace(/\/+$/, "");
          const resp = await fetch(`${base}${path}`, {
            method: "GET",
            headers: {
              accept: "text/event-stream",
              "x-turq-address": adminProof.address,
              "x-turq-timestamp": String(adminProof.timestamp),
              "x-turq-nonce": adminProof.nonce,
              "x-turq-signature": adminProof.signatureHex,
            },
            cache: "no-store",
            priority: "low",
            signal: currentController.signal,
          });

          if (!resp.ok || !resp.body) {
            hadDisconnect = true;
            onError?.();
            if (resp.status === 401 || resp.status === 403) {
              return;
            }
            scheduleReconnect();
            return;
          }

          attempt = 0;
          if (hadDisconnect) {
            hadDisconnect = false;
            onReconnect?.();
          }

          const reader = resp.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          while (!closed) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
            let sepIdx = buffer.indexOf("\n\n");
            while (sepIdx !== -1) {
              const block = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              dispatchBlock(block);
              sepIdx = buffer.indexOf("\n\n");
            }
          }

          if (!closed) {
            hadDisconnect = true;
            scheduleReconnect();
          }
        } catch {
          if (closed || currentController.signal.aborted) return;
          hadDisconnect = true;
          onError?.();
          scheduleReconnect();
        }
      };

      void connect();

      return () => {
        closed = true;
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        controller?.abort();
        controller = null;
      };
    },
  };
}
