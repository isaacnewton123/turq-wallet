import type {
  AccountInfoResponse,
  ApprovalItemResponse,
  ApprovalRecord,
  ApprovalSseEvent,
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

export function formatActionableError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "RATE_LIMITED":
        return `${err.message}. Wait for the cooldown timer before retrying.`;
      case "ACCOUNT_NOT_DEPLOYED":
        return "Smart Account is not deployed yet. Click Deploy Smart Account on Wallet to activate it.";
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
        return `${err.message}. Check your XLM balance (click Get Testnet XLM if empty) or retry simulation.`;
      default:
        return err.message;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export function createTurqApiClient(getBaseUrl: () => string) {
  async function apiRequest<T>(
    path: string,
    init?: RequestInit & { adminProof?: AdminProofHeaders; baseUrl?: string },
  ): Promise<T> {
    const base = (init?.baseUrl ?? getBaseUrl()).replace(/\/+$/, "");
    const url = `${base}${path}`;
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    if (init?.adminProof) {
      headers.set("x-turq-address", init.adminProof.address);
      headers.set("x-turq-timestamp", String(init.adminProof.timestamp));
      headers.set("x-turq-nonce", init.adminProof.nonce);
      headers.set("x-turq-signature", init.adminProof.signatureHex);
    }

    const resp = await fetch(url, {
      ...init,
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
    getHealth(baseUrl?: string): Promise<HealthResponse> {
      return apiRequest("/api/v1/health", { baseUrl });
    },

    deployAccount(mlDsaPublicKeyHex: string): Promise<DeployAccountResponse> {
      return apiRequest("/api/v1/accounts/deploy", {
        method: "POST",
        body: JSON.stringify({ ml_dsa_public_key_hex: mlDsaPublicKeyHex }),
      });
    },

    fundAccount(cAddress: string): Promise<FundAccountResponse> {
      return apiRequest(`/api/v1/accounts/${encodeURIComponent(cAddress)}/fund`, {
        method: "POST",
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
      });
    },

    auditClassicAccount(gAddress: string): Promise<ClassicAuditReport> {
      return apiRequest(`/api/v1/audit/${encodeURIComponent(gAddress)}`);
    },

    async listDapps(category?: string): Promise<DappEntry[]> {
      const query =
        category && category !== "all" ? `?category=${encodeURIComponent(category)}` : "";
      const res = await apiRequest<{ dapps: DappEntry[] }>(`/api/v1/dapps${query}`);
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
    ): Promise<ScopedTokenSummary[]> {
      const path = `/api/v1/tokens/${encodeURIComponent(cAddress)}`;
      const adminProof = await signProof("GET", path, "");
      const res = await apiRequest<{ tokens: ScopedTokenSummary[] }>(path, { adminProof });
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
    ): Promise<ApprovalRecord[]> {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const path = `/api/v1/approvals/${encodeURIComponent(cAddress)}${query}`;
      const adminProof = await signProof("GET", path, "");
      const res = await apiRequest<{ approvals: ApprovalRecord[] }>(
        path,
        signal ? { adminProof, signal } : { adminProof },
      );
      return res.approvals;
    },

    async getApprovalItem(
      approvalId: string,
      signProof: AdminProofSigner,
    ): Promise<ApprovalItemResponse> {
      const path = `/api/v1/approvals/item/${encodeURIComponent(approvalId)}`;
      const adminProof = await signProof("GET", path, "");
      return apiRequest(path, { adminProof });
    },

    submitApproval(
      approvalId: string,
      signedTxXdr: string,
    ): Promise<{ approval: ApprovalRecord; stellar_lab_url: string }> {
      return apiRequest(`/api/v1/approvals/${encodeURIComponent(approvalId)}/submit`, {
        method: "POST",
        body: JSON.stringify({ signed_tx_xdr: signedTxXdr }),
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

    getPairingSession(pairingId: string): Promise<PairingSessionPublic> {
      return apiRequest(`/api/v1/pairing/${encodeURIComponent(pairingId)}`);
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

export type TurqApiClient = ReturnType<typeof createTurqApiClient>;
