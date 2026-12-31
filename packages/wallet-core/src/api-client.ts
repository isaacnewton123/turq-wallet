import {
  HEALTH_CHECK_TIMEOUT_MS,
  TX_BROADCAST_TIMEOUT_MS,
  fetchWithTimeout,
  isAbortError,
  isTimeoutError,
} from "./fetch-with-timeout";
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

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const CRYPTO_ERROR_MESSAGES: Record<string, string> = {
  "vault cryptography failed": "Incorrect password. Try again.",
  "invalid 24-word bip-39 mnemonic":
    "Check your 24-word recovery phrase for typos or missing words.",
  "vault integrity mismatch":
    "Your saved wallet data couldn't be verified. Reset the wallet on this device and re-import your 24-word recovery phrase.",
  "passphrase must not be empty": "Enter your password to continue.",
  "entropy generation failed":
    "Couldn't generate secure randomness in this browser. Refresh the page and try again.",
  "hkdf key derivation failed": "Couldn't derive your wallet keys. Refresh the page and try again.",
  "ml-dsa-65 signing failed": "Couldn't sign this request. Unlock your wallet and try again.",
  "invalid ml-dsa-65 signature": "Signature verification failed. Try signing again.",
  "invalid stellar contract address or network passphrase":
    "Invalid wallet address or network configuration.",
};

function mapCryptoErrorMessage(rawMessage: string): string | null {
  const normalized = rawMessage.trim().toLowerCase();
  const mapped = CRYPTO_ERROR_MESSAGES[normalized];
  if (mapped) {
    return mapped;
  }
  if (normalized.startsWith("invalid message or administrative proof:")) {
    return "Couldn't verify the signed request. Please try again.";
  }
  return null;
}

export function formatActionableError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "RATE_LIMITED":
        return `${err.message}. Wait for the cooldown timer before retrying.`;
      case "ACCOUNT_NOT_DEPLOYED":
        return "Your wallet isn't activated yet. Select Activate wallet on the Wallet tab to activate it.";
      case "WALLET_FROZEN":
        return "Wallet is paused. Select Unpause wallet in Settings or the account menu before signing.";
      case "TOKEN_REVOKED":
        return "This approval belongs to a revoked AI assistant token and can no longer be executed.";
      case "ADMIN_PROOF_REPLAYED":
        return "Signature nonce was already used. Retry to sign a fresh proof.";
      case "APPROVAL_SUBMISSION_IN_PROGRESS":
        return "Approval submission is already in progress. Wait for confirmation.";
      case "APPROVAL_NOT_PENDING":
        return "This approval request has already resolved and is no longer pending.";
      case "PAIRING_NOT_FOUND":
        return "Pairing request not found. Ask your assistant to start a new connection.";
      case "PAIRING_EXPIRED":
        return "This pairing link has expired. Ask your assistant to start a new connection.";
      case "PAIRING_NOT_PENDING":
        return "This pairing request has already been handled.";
      case "SIMULATION_FAILED":
      case "TX_FAILED_ONCHAIN":
        return `${err.message}. Check your XLM balance (select Get free test XLM if empty) and try again.`;
      default:
        return err.message;
    }
  }
  if (isTimeoutError(err)) {
    return "Request timed out. The server took too long to respond. Check your connection and retry.";
  }
  if (isAbortError(err)) {
    return "Request was cancelled.";
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  return mapCryptoErrorMessage(rawMessage) ?? rawMessage;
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
      try {
        const payload = (await resp.json()) as {
          error?: { code?: string; message?: string };
        };
        if (payload?.error?.code) code = payload.error.code;
        if (payload?.error?.message) message = payload.error.message;
      } catch {
        // Keep generic HTTP error details
      }
      throw new ApiError(resp.status, code, message);
    }

    return (await resp.json()) as T;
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
      throwIfAborted(signal);
      const path = `/api/v1/tokens/${encodeURIComponent(cAddress)}`;
      const adminProof = await signProof("GET", path, "");
      throwIfAborted(signal);
      const res = await apiRequest<{ tokens: ScopedTokenSummary[] }>(
        path,
        signal ? { adminProof, signal } : { adminProof },
      );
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
      const adminProof = await signProof("GET", path, "");
      const res = await apiRequest<{ approvals: ApprovalSummary[] }>(
        path,
        signal ? { adminProof, signal } : { adminProof },
      );
      return res.approvals;
    },

    async getApprovalItem(
      approvalId: string,
      signProof: AdminProofSigner,
      signal?: AbortSignal,
    ): Promise<ApprovalItemResponse> {
      throwIfAborted(signal);
      const path = `/api/v1/approvals/item/${encodeURIComponent(approvalId)}`;
      const adminProof = await signProof("GET", path, "");
      throwIfAborted(signal);
      return apiRequest(path, signal ? { adminProof, signal } : { adminProof });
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
