"use client";

import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import { ExternalLink, Search, Sparkles } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLiveAnnouncer } from "../../context/live-announcer";
import { usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import type { DappEntry } from "../../types";
import { fluidButtonClassName } from "../fluid-button";
import { StatusBanner } from "../status-banner";
import { StatusMessage } from "../status-message";
import { TechDetails } from "../tech-details";
import { TestnetBadge } from "../testnet-badge";

const EAGER_DAPP_ROW_COUNT = 8;
const PULSE_APP_URL = "https://pulse.turqwallet.xyz";
const DEFAULT_PULSE_TAGLINE = "Save XLM and USDC in a quantum-resistant savings vault.";
const HIDDEN_TOKEN_IDS = new Set(["native-xlm-sac", "circle-usdc-sac", "turq-pulse"]);

function validateCustomAppUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter an app URL starting with https:// or http://." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Enter a valid http:// or https:// URL (for example, https://pulse.turqwallet.xyz).",
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http:// or https:// app URLs can be opened." };
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLocalhost = hostname === "localhost";
  const labels = hostname.split(".");
  const isValidDottedHost =
    !hostname.startsWith(".") &&
    !hostname.endsWith(".") &&
    labels.length >= 2 &&
    labels.every((label) => label.length > 0);
  if (!isLocalhost && !isValidDottedHost) {
    return {
      ok: false,
      error: "Enter a valid http:// or https:// URL with a full domain name or localhost.",
    };
  }
  return { ok: true, url: parsed.toString() };
}

export function ExploreView() {
  const { services } = usePlatformServices();
  const { identity, pulseContractId } = useWalletAuth();
  const { announceNotice } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();

  const [dapps, setDapps] = useState<DappEntry[]>([]);
  const [dappsLoading, setDappsLoading] = useState(true);
  const [dappsError, setDappsError] = useState<string | null>(null);
  const [dappsRetryCount, setDappsRetryCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [customUrlError, setCustomUrlError] = useState<string | null>(null);
  const customUrlLabelId = useId();
  const customUrlHintId = useId();
  const customUrlErrorId = useId();
  const customUrlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void services.api
      .listDapps(undefined, controller.signal)
      .then((entries) => {
        if (controller.signal.aborted) return;
        setDapps(entries);
        setDappsError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        const message = services.formatActionableError(err);
        setDappsError(message);
        announceNotice("error", message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setDappsLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [announceNotice, dappsRetryCount, services]);

  const handleRetryDapps = () => {
    setDappsError(null);
    setDappsLoading(true);
    setDappsRetryCount((count) => count + 1);
  };

  const pulseEntry = useMemo(() => dapps.find((d) => d.id === "turq-pulse") ?? null, [dapps]);
  const pulseTagline = pulseEntry?.tagline || DEFAULT_PULSE_TAGLINE;
  const pulseLaunchUrl = pulseEntry?.app_url || PULSE_APP_URL;
  const pulseExplorerUrl =
    pulseEntry?.explorer_url ||
    (pulseContractId
      ? `https://stellar.expert/explorer/testnet/contract/${pulseContractId}`
      : "https://stellar.expert/explorer/testnet");
  const pulseContractDisplayId = pulseEntry?.contract_id || pulseContractId;

  const showPulseCard = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    const haystack =
      `TurqPulse ${pulseEntry?.name ?? ""} ${pulseTagline} ${pulseEntry?.technical_details ?? ""} ${pulseExplorerUrl} ${pulseLaunchUrl}`.toLowerCase();
    return haystack.includes(q);
  }, [pulseEntry, pulseExplorerUrl, pulseLaunchUrl, pulseTagline, searchQuery]);

  const filteredDapps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dapps.filter((d) => {
      if (HIDDEN_TOKEN_IDS.has(d.id)) return false;
      if (!q) return true;
      const haystack =
        `${d.name} ${d.tagline} ${d.technical_details ?? ""} ${d.explorer_url} ${d.app_url ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [dapps, searchQuery]);

  const hasNoMatches = !dappsLoading && !dappsError && !showPulseCard && filteredDapps.length === 0;
  const showDirectorySheet =
    dappsLoading || Boolean(dappsError) || filteredDapps.length > 0 || hasNoMatches;
  const showPulseTechDetails = Boolean(
    pulseEntry?.technical_details || pulseContractDisplayId || pulseExplorerUrl,
  );

  if (!identity) return null;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[640px] space-y-3.5 @sm/wallet:space-y-5">
      <div className="space-y-0.5 @sm/wallet:space-y-1">
        <h1 className="text-xl font-semibold text-ink @sm/wallet:text-2xl @md/wallet:text-display-sm">
          Explore
        </h1>
        <p className="text-xs text-muted @sm/wallet:text-sm">
          Launch Stellar apps directly in a new tab.
        </p>
      </div>

      <div className="space-y-2.5">
        <search aria-label="Search apps" className="surface-sheet block p-3 @sm/wallet:p-3.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <div className="relative flex min-w-0 w-full items-center">
              <Search
                className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted"
                aria-hidden="true"
              />
              <label htmlFor="dapp-search-input" className="sr-only">
                Search apps
              </label>
              <input
                id="dapp-search-input"
                name="query"
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                placeholder="Search apps"
                {...NON_PROSE_INPUT_PROPS}
                enterKeyHint="search"
                className="w-full rounded-full border border-input-border bg-well py-2 pl-10 pr-3.5 text-xs text-ink placeholder:text-muted @sm/wallet:py-2.5 @sm/wallet:pr-4 @sm/wallet:text-sm"
              />
            </div>
          </form>
        </search>

        <TechDetails
          label="Open a custom app URL"
          labelId={customUrlLabelId}
          testId="custom-app-url-disclosure"
          className="px-1"
        >
          <form
            noValidate
            aria-labelledby={customUrlLabelId}
            onSubmit={(e) => {
              e.preventDefault();
              const result = validateCustomAppUrl(customUrl);
              if (!result.ok) {
                setCustomUrlError(result.error);
                announceLive("assertive", result.error);
                customUrlInputRef.current?.focus();
                return;
              }
              setCustomUrlError(null);
              window.open(result.url, "_blank", "noopener,noreferrer");
            }}
            className="space-y-2.5"
          >
            <div className="space-y-0.5">
              <label htmlFor="custom-app-url-input" className="block text-xs font-medium text-ink">
                App URL
              </label>
              <p id={customUrlHintId} className="text-xs text-muted">
                Enter a full http:// or https:// website address.
              </p>
            </div>
            <div className="flex flex-col gap-2 @md/wallet:flex-row @md/wallet:items-center">
              <input
                ref={customUrlInputRef}
                id="custom-app-url-input"
                name="customUrl"
                type="url"
                inputMode="url"
                value={customUrl}
                onChange={(e) => {
                  setCustomUrl(e.target.value);
                  if (customUrlError) setCustomUrlError(null);
                }}
                placeholder="https://pulse.turqwallet.xyz"
                {...NON_PROSE_INPUT_PROPS}
                enterKeyHint="go"
                required
                aria-invalid={customUrlError ? "true" : "false"}
                aria-describedby={
                  customUrlError ? `${customUrlHintId} ${customUrlErrorId}` : customUrlHintId
                }
                className={`min-w-0 w-full rounded-full border bg-surface px-3.5 py-2 text-xs text-ink placeholder:text-muted @sm/wallet:px-4 @sm/wallet:py-2.5 @sm/wallet:text-sm @md/wallet:flex-1 ${
                  customUrlError ? "border-danger" : "border-input-border"
                }`}
              />
              <button
                type="submit"
                className={fluidButtonClassName(
                  "md-to-lg-wallet",
                  "shrink-0 gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/wallet:px-5",
                )}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Open site
              </button>
            </div>
            {customUrlError && (
              <p id={customUrlErrorId} className="px-1 text-xs text-danger">
                {customUrlError}
              </p>
            )}
          </form>
        </TechDetails>
      </div>

      {showPulseCard && (
        <section
          data-testid="turq-pulse-featured-card"
          className="surface-sheet flex min-w-0 flex-col gap-3 p-4 @sm/wallet:gap-4 @sm/wallet:p-6"
        >
          <div className="flex min-w-0 flex-col justify-between gap-3.5 @sm/wallet:gap-4 @md/wallet:flex-row @md/wallet:items-center">
            <div className="min-w-0 space-y-1 @sm/wallet:space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">TurqPulse</h2>
                <TestnetBadge tone="accent" data-testid="explore-testnet-badge" />
              </div>
              <p className="text-xs leading-relaxed text-muted @sm/wallet:text-sm">
                {pulseTagline}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <a
                href={pulseLaunchUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="launch-turq-pulse-link"
                className={fluidButtonClassName(
                  "md-to-lg-wallet",
                  "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/wallet:px-5",
                )}
              >
                Open
                <span className="sr-only"> TurqPulse</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
          {showPulseTechDetails && (
            <TechDetails label="Technical details" testId="turq-pulse-tech-details">
              <div className="space-y-1.5">
                {pulseEntry?.technical_details && (
                  <p className="leading-relaxed text-ink">{pulseEntry.technical_details}</p>
                )}
                {pulseContractDisplayId && (
                  <p className="break-all font-mono text-xs text-muted">
                    Contract: <span translate="no">{pulseContractDisplayId}</span>
                  </p>
                )}
                {pulseExplorerUrl && (
                  <a
                    href={pulseExplorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    View on StellarExpert
                    <span className="sr-only"> for TurqPulse</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </TechDetails>
          )}
        </section>
      )}

      <section
        className={
          showDirectorySheet ? "surface-sheet overflow-clip px-4 py-1 @sm/wallet:px-5" : undefined
        }
      >
        <StatusMessage
          debounceMs={dappsLoading || !searchQuery.trim() ? 0 : 300}
          className={
            dappsLoading
              ? "py-4 text-xs text-muted @sm/wallet:py-5"
              : "py-4 text-center text-xs text-muted @sm/wallet:py-5"
          }
        >
          {dappsLoading ? "Loading apps…" : hasNoMatches ? "No apps matched your search." : null}
        </StatusMessage>
        {!dappsLoading && dappsError && (
          <StatusBanner
            tone="alert"
            live={false}
            data-testid="explore-dapps-error"
            className="my-3 flex flex-col gap-2.5 rounded-2xl border border-danger/35 bg-well p-3.5 text-xs text-danger @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4"
          >
            <p className="min-w-0 leading-relaxed">{dappsError}</p>
            <button
              type="button"
              data-testid="explore-dapps-retry-btn"
              onClick={handleRetryDapps}
              className={fluidButtonClassName(
                "md-to-lg-wallet",
                "shrink-0 rounded-full bg-surface px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
              )}
            >
              Retry
            </button>
          </StatusBanner>
        )}
        {!dappsLoading && filteredDapps.length > 0 && (
          <ul role="list" className="m-0 list-none divide-y divide-hairline p-0">
            {filteredDapps.map((entry, idx) => {
              const primaryHref = entry.app_url || entry.explorer_url;
              const isDeferred = idx >= EAGER_DAPP_ROW_COUNT;
              return (
                <li
                  key={entry.id}
                  className={isDeferred ? "turq-deferred-row" : undefined}
                  style={
                    isDeferred
                      ? ({ "--turq-row-intrinsic-height": "72px" } as CSSProperties)
                      : undefined
                  }
                >
                  <a
                    href={primaryHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-3 py-3.5 transition-colors duration-150 hover:opacity-85 @sm/wallet:gap-4 @sm/wallet:py-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink">{entry.name}</p>
                      <p className="mt-0.5 text-xs text-muted">{entry.tagline}</p>
                    </div>
                    <ExternalLink className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
