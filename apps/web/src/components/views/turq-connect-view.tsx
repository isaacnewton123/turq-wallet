"use client";

import { hash as stellarSha256 } from "@stellar/stellar-sdk";
import { AlertOctagon, CheckCircle2, KeyRound, Link2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { getStellarRpcUrl } from "@/lib/runtime-config";
import { createRpcServer, signAndEnforceEnvelope } from "@/lib/stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "@/lib/stroops";
import {
  buildCallbackResultUrl,
  decodeConnectRequestParam,
  validateCallbackUrl,
  type TurqConnectMethod,
  type TurqConnectRequestPayload,
} from "@/lib/turq-connect";
import { useWallet } from "@/context/wallet-context";

interface PostMessagePendingRequest {
  rpcId: string | number | null;
  origin: string;
  source: WindowProxy;
  payload: TurqConnectRequestPayload;
}

export function TurqConnectView({ defaultMode }: { defaultMode: "connect" | "sign" }) {
  const searchParams = useSearchParams();
  const { status, identity, unlock } = useWallet();

  const requestParam = searchParams.get("request");
  const callbackParam = searchParams.get("callback");

  const [unlockPassphrase, setUnlockPassphrase] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  const [postMsgReq, setPostMsgReq] = useState<PostMessagePendingRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [signedOutput, setSignedOutput] = useState<unknown>(null);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);

  const urlParsed = useMemo<{
    payload: TurqConnectRequestPayload | null;
    parseError: string | null;
  }>(() => {
    if (!requestParam) {
      if (defaultMode === "connect") {
        return {
          payload: {
            method: "turq:connect",
            appName: "External Stellar App",
            summary: "Share your Turq wallet address with this app.",
          },
          parseError: null,
        };
      }
      return { payload: null, parseError: null };
    }
    try {
      return { payload: decodeConnectRequestParam(requestParam), parseError: null };
    } catch (err) {
      return { payload: null, parseError: formatActionableError(err) };
    }
  }, [defaultMode, requestParam]);

  const callbackValidation = useMemo<{
    safeUrl: string | null;
    blockedError: string | null;
  }>(() => {
    if (!callbackParam) return { safeUrl: null, blockedError: null };
    try {
      return { safeUrl: validateCallbackUrl(callbackParam), blockedError: null };
    } catch (err) {
      return { safeUrl: null, blockedError: formatActionableError(err) };
    }
  }, [callbackParam]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.source || typeof event.data !== "object" || event.data === null) return;
      const data = event.data as {
        jsonrpc?: string;
        id?: string | number | null;
        method?: string;
        params?: Partial<TurqConnectRequestPayload>;
      };
      if (data.jsonrpc !== "2.0" || typeof data.method !== "string") return;
      const supported: TurqConnectMethod[] = [
        "turq:connect",
        "turq:sign_auth_entry",
        "turq:sign_transaction",
        "turq:sign_message",
      ];
      if (!supported.includes(data.method as TurqConnectMethod)) return;

      setPostMsgReq({
        rpcId: data.id ?? null,
        origin: event.origin,
        source: event.source as WindowProxy,
        payload: {
          method: data.method as TurqConnectMethod,
          origin: event.origin,
          appName: data.params?.appName,
          message: data.params?.message,
          unsignedXdr: data.params?.unsignedXdr,
          preimageXdr: data.params?.preimageXdr,
          networkPassphrase: data.params?.networkPassphrase,
          summary: data.params?.summary,
        },
      });
      setSignedOutput(null);
      setActionError(null);
      setRejected(false);
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const activeRequest = postMsgReq?.payload ?? urlParsed.payload;
  const requestingOrigin =
    postMsgReq?.origin ??
    callbackValidation.safeUrl ??
    activeRequest?.origin ??
    activeRequest?.appName ??
    "Direct App Link";

  const handleUnlockInline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unlockBusy || !unlockPassphrase) return;
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      await unlock(unlockPassphrase);
      setUnlockPassphrase("");
    } catch (err) {
      setUnlockError(formatActionableError(err));
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleReject = () => {
    setRejected(true);
    if (postMsgReq && postMsgReq.origin && postMsgReq.origin !== "null") {
      postMsgReq.source.postMessage(
        {
          jsonrpc: "2.0",
          id: postMsgReq.rpcId,
          error: { code: 4001, message: "User declined request in Turq Connect" },
        },
        postMsgReq.origin,
      );
    }
  };

  const handleApprove = async () => {
    if (!identity || !activeRequest || callbackValidation.blockedError || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      let result: unknown;
      switch (activeRequest.method) {
        case "turq:connect": {
          result = {
            cAddress: identity.c_address,
            publicKeyHex: identity.public_key_hex,
            network: "stellar:testnet",
          };
          break;
        }
        case "turq:sign_message": {
          const msg = activeRequest.message ?? "";
          let domain = activeRequest.appName ?? "turq.local";
          if (postMsgReq?.origin) {
            domain = postMsgReq.origin;
          } else if (callbackValidation.safeUrl) {
            domain = new URL(callbackValidation.safeUrl).origin;
          }
          result = await cryptoWorker.signOffchainMessage(domain, msg);
          break;
        }
        case "turq:sign_auth_entry": {
          const preimageB64 = activeRequest.preimageXdr ?? "";
          if (!preimageB64) {
            throw new Error("Missing preimageXdr in request");
          }
          const raw = Uint8Array.from(atob(preimageB64), (c) => c.charCodeAt(0));
          const digest = stellarSha256(Buffer.from(raw));
          const payloadHex = Array.from(digest, (b: number) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          const sigHex = await cryptoWorker.signSorobanAuth(payloadHex);
          result = {
            cAddress: identity.c_address,
            payloadHex,
            signatureHex: sigHex,
          };
          break;
        }
        case "turq:sign_transaction": {
          const unsignedXdr = activeRequest.unsignedXdr ?? "";
          if (!unsignedXdr) {
            throw new Error("Missing unsignedXdr in request");
          }
          const rpcUrl = getStellarRpcUrl();
          let expLedger = 60_000;
          try {
            const latest = await createRpcServer(rpcUrl).getLatestLedger();
            expLedger = latest.sequence + 60;
          } catch {
            // Use fallback expiration if RPC query unavailable
          }
          const enforced = await signAndEnforceEnvelope({
            rpcUrl,
            assembledXdrB64: unsignedXdr,
            walletCAddress: identity.c_address,
            networkPassphrase: activeRequest.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE,
            expirationLedger: expLedger,
            signPayloadHex: (hex) => cryptoWorker.signSorobanAuth(hex),
          });
          result = {
            cAddress: identity.c_address,
            signedXdr: enforced.enforcingTxXdr,
            minResourceFeeStroops: enforced.minResourceFeeStroops,
          };
          break;
        }
      }

      setSignedOutput(result);
      if (postMsgReq && postMsgReq.origin && postMsgReq.origin !== "null") {
        postMsgReq.source.postMessage(
          {
            jsonrpc: "2.0",
            id: postMsgReq.rpcId,
            result,
          },
          postMsgReq.origin,
        );
      } else if (callbackValidation.safeUrl) {
        setRedirectUrl(buildCallbackResultUrl(callbackValidation.safeUrl, result));
      }
    } catch (err) {
      setActionError(formatActionableError(err));
    } finally {
      setBusy(false);
    }
  };

  if (status === "loading") {
    return (
      <div className="surface-sheet mx-auto w-full min-w-0 max-w-[460px] p-6 text-sm text-muted">
        Loading Turq Connect…
      </div>
    );
  }

  if (status === "no_vault") {
    return (
      <article className="surface-sheet mx-auto w-full min-w-0 max-w-[460px] space-y-4 overflow-hidden p-7 sm:p-8">
        <h1 className="text-xl font-semibold text-ink">Set up your wallet first</h1>
        <p className="text-sm text-muted">
          Create or import a Turq wallet before connecting to external apps.
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
        >
          Go to Turq Setup
        </Link>
      </article>
    );
  }

  if (status === "locked") {
    return (
      <article className="surface-sheet mx-auto w-full min-w-0 max-w-[460px] space-y-5 overflow-hidden p-7 sm:p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
            <KeyRound className="h-4 w-4" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold text-ink">Unlock your wallet</h1>
        </div>
        <form onSubmit={(e) => void handleUnlockInline(e)} className="space-y-4">
          <label htmlFor="connect-unlock-passphrase" className="block text-xs font-medium text-ink">
            Password
          </label>
          <input
            id="connect-unlock-passphrase"
            type="password"
            value={unlockPassphrase}
            onChange={(e) => setUnlockPassphrase(e.target.value)}
            required
            className="w-full rounded-2xl border border-hairline bg-well px-4 py-3 text-sm text-ink"
          />
          {unlockError && (
            <p role="alert" className="text-xs text-danger">
              {unlockError}
            </p>
          )}
          <button
            type="submit"
            disabled={unlockBusy}
            className="h-11 w-full rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
          >
            {unlockBusy ? "Unlocking…" : "Unlock"}
          </button>
        </form>
      </article>
    );
  }

  return (
    <article className="surface-sheet mx-auto w-full min-w-0 max-w-[480px] space-y-5 overflow-hidden p-7 sm:p-8">
      <header className="flex flex-col items-center space-y-2.5 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
          <Link2 className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="text-2xl font-semibold text-ink">App Connection Request</h1>
        <p className="text-sm text-muted">
          Review what this app is asking before approving
        </p>
      </header>

      {callbackValidation.blockedError && (
        <div
          data-testid="blocked-callback-alert"
          role="alert"
          className="flex min-w-0 items-start gap-2.5 rounded-2xl border border-danger/30 bg-danger-container p-4 text-xs text-on-danger-container"
        >
          <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
            <p className="font-semibold">Unsafe Return Link Blocked</p>
            <p className="mt-1">{callbackValidation.blockedError}</p>
          </div>
        </div>
      )}

      {urlParsed.parseError && (
        <div
          role="alert"
          className="rounded-2xl border border-danger/30 bg-danger-container p-4 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
        >
          {urlParsed.parseError}
        </div>
      )}

      {activeRequest ? (
        <div className="min-w-0 space-y-4">
          <div className="min-w-0 divide-y divide-hairline overflow-hidden rounded-2xl bg-well px-4 py-1 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span className="shrink-0 text-muted">Requesting app</span>
              <span
                data-testid="connect-origin"
                className="min-w-0 break-all text-right font-semibold text-primary"
              >
                {requestingOrigin}
              </span>
            </div>
            {activeRequest.summary && (
              <p className="py-3 text-sm font-medium text-ink break-words [overflow-wrap:anywhere]">
                {activeRequest.summary}
              </p>
            )}
            {activeRequest.message && (
              <div className="min-w-0 py-3">
                <span className="text-muted">Message</span>
                <pre className="mt-1.5 w-full max-w-full overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-xl border border-hairline bg-card p-3 font-mono text-xs text-ink">
                  {activeRequest.message}
                </pre>
              </div>
            )}
          </div>

          <TechDetails label="View technical request details">
            <div className="min-w-0 space-y-2">
              <p>
                <span className="text-ink">Method:</span>{" "}
                <code className="break-all font-mono">{activeRequest.method}</code>
              </p>
              {activeRequest.unsignedXdr && (
                <pre className="max-h-24 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[10px] text-muted">
                  {activeRequest.unsignedXdr}
                </pre>
              )}
            </div>
          </TechDetails>

          {actionError && (
            <div
              role="alert"
              className="rounded-2xl border border-danger/30 bg-danger-container p-3.5 text-xs text-on-danger-container break-words [overflow-wrap:anywhere]"
            >
              {actionError}
            </div>
          )}

          {rejected && (
            <div
              role="status"
              className="rounded-2xl border border-caution/30 bg-container p-3.5 text-xs text-caution"
            >
              Declined. Nothing was signed.
            </div>
          )}

          {Boolean(signedOutput) && (
            <div
              data-testid="turq-connect-result"
              className="min-w-0 space-y-3 overflow-hidden rounded-2xl bg-secondary-container p-4 text-xs text-on-secondary-container"
            >
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                Approved &amp; Signed
              </div>
              <TechDetails label="View signed response">
                <pre className="max-h-40 w-full max-w-full overflow-auto break-all whitespace-pre-wrap rounded-xl border border-hairline bg-card p-2.5 font-mono text-[11px] text-ink">
                  {JSON.stringify(signedOutput, null, 2)}
                </pre>
              </TechDetails>
              {redirectUrl && (
                <a
                  href={redirectUrl}
                  className="inline-flex items-center rounded-full bg-primary px-4 py-2 font-semibold text-on-primary"
                >
                  Return to app
                </a>
              )}
            </div>
          )}

          {!signedOutput && !rejected && (
            <div className="grid grid-cols-2 gap-3 border-t border-hairline pt-4">
              <button
                type="button"
                onClick={handleReject}
                disabled={busy}
                className="h-11 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
              >
                Decline
              </button>
              <button
                type="button"
                data-testid="turq-connect-approve-btn"
                onClick={() => void handleApprove()}
                disabled={busy || Boolean(callbackValidation.blockedError)}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                {busy ? "Signing…" : "Approve"}
              </button>
            </div>
          )}
        </div>
      ) : (
        <p className="text-center text-xs text-muted">
          Waiting for a request from an external Stellar app.
        </p>
      )}
    </article>
  );
}
