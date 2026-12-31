"use client";

import { isAbortError } from "@turq/wallet-core/fetch-with-timeout";
import { ExternalLink, Search, Sparkles } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLiveAnnouncer } from "../../context/live-announcer";
import { usePlatformServices } from "../../context/platform-adapter";
import { useWalletActions, useWalletAuth } from "../../context/wallet-context";
import { NON_PROSE_INPUT_PROPS } from "../../lib/non-prose-input";
import type { DappEntry } from "../../types";
import { fluidButtonClassName } from "../fluid-button";
import { StatusMessage } from "../status-message";
import { TestnetBadge } from "../testnet-badge";

const PULSE_APP_URL = "https://pulse.turqwallet.xyz";
const HIDDEN_TOKEN_IDS = new Set(["native-xlm-sac", "circle-usdc-sac", "turq-pulse"]);

export function ExploreView() {
  const { services } = usePlatformServices();
  const { identity, pulseContractId } = useWalletAuth();
  const { announceNotice } = useWalletActions();
  const { announceLive } = useLiveAnnouncer();

  const [dapps, setDapps] = useState<DappEntry[]>([]);
  const [dappsLoading, setDappsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchErrorId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void services.api
      .listDapps(undefined, controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) setDapps(entries);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        announceNotice("error", services.formatActionableError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDappsLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [announceNotice, services]);

  const pulseEntry = useMemo(() => dapps.find((d) => d.id === "turq-pulse") ?? null, [dapps]);
  const pulseLaunchUrl = pulseEntry?.app_url || PULSE_APP_URL;
  const pulseExplorerUrl =
    pulseEntry?.explorer_url ||
    (pulseContractId
      ? `https://stellar.expert/explorer/testnet/contract/${pulseContractId}`
      : "https://stellar.expert/explorer/testnet");

  const filteredDapps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dapps.filter((d) => {
      if (HIDDEN_TOKEN_IDS.has(d.id)) return false;
      if (!q) return true;
      const haystack = `${d.name} ${d.tagline} ${d.explorer_url} ${d.app_url ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [dapps, searchQuery]);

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

      <search
        aria-label="Search and open dApp site"
        className="surface-sheet block p-3 @sm/wallet:p-3.5"
      >
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const raw = searchQuery.trim();
            if (!raw) {
              const msg = "Enter an app name or website URL to open.";
              setSearchError(msg);
              announceLive("assertive", msg);
              searchInputRef.current?.focus();
              return;
            }
            try {
              const candidate = /^https?:\/\//i.test(raw)
                ? raw
                : `https://${raw.replace(/\s+/g, "")}`;
              const parsed = new URL(candidate);
              if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
                const msg = "Only http:// or https:// app URLs can be opened.";
                setSearchError(msg);
                announceLive("assertive", msg);
                searchInputRef.current?.focus();
                return;
              }
              setSearchError(null);
              window.open(parsed.toString(), "_blank", "noopener,noreferrer");
            } catch {
              const msg = "Enter a valid domain or URL (for example, pulse.turqwallet.xyz).";
              setSearchError(msg);
              announceLive("assertive", msg);
              searchInputRef.current?.focus();
            }
          }}
        >
          <div className="flex flex-col gap-2 @md/wallet:flex-row @md/wallet:items-center">
            <div className="relative flex min-w-0 w-full items-center @md/wallet:flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted"
                aria-hidden="true"
              />
              <label htmlFor="dapp-search-input" className="sr-only">
                Search apps or enter site URL
              </label>
              <input
                ref={searchInputRef}
                id="dapp-search-input"
                name="query"
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (searchError) setSearchError(null);
                }}
                placeholder="Search apps or paste a URL"
                {...NON_PROSE_INPUT_PROPS}
                enterKeyHint="search"
                required
                aria-invalid={Boolean(searchError)}
                aria-describedby={searchError ? searchErrorId : undefined}
                className={`w-full rounded-full border bg-well py-2 pl-10 pr-3.5 text-xs text-ink placeholder:text-muted @sm/wallet:py-2.5 @sm/wallet:pr-4 @sm/wallet:text-sm ${
                  searchError ? "border-danger" : "border-input-border"
                }`}
              />
            </div>
            <button
              type="submit"
              className={fluidButtonClassName(
                "md-to-lg-wallet",
                "shrink-0 gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/wallet:px-5",
              )}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open
            </button>
          </div>
          {searchError && (
            <p id={searchErrorId} className="mt-2 px-1 text-xs text-danger">
              {searchError}
            </p>
          )}
        </form>
      </search>

      <section
        data-testid="turq-pulse-featured-card"
        className="surface-sheet flex min-w-0 flex-col justify-between gap-3.5 p-4 @sm/wallet:gap-4 @sm/wallet:p-6 @md/wallet:flex-row @md/wallet:items-center"
      >
        <div className="min-w-0 space-y-1 @sm/wallet:space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink @sm/wallet:text-lg">TurqPulse</h2>
            <TestnetBadge tone="accent" data-testid="explore-testnet-badge" />
          </div>
          <p className="text-xs leading-relaxed text-muted @sm/wallet:text-sm">
            Post-quantum XLM and USDC savings vault on Stellar Protocol 30.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <a
            href={pulseExplorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={fluidButtonClassName(
              "md-to-lg-wallet",
              "gap-1 rounded-full bg-well px-3.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @sm/wallet:gap-1.5 @sm/wallet:px-4",
            )}
          >
            Contract
            <span className="sr-only"> for TurqPulse on StellarExpert</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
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
      </section>

      <section className="surface-sheet overflow-hidden px-4 py-1 @sm/wallet:px-5">
        <StatusMessage
          debounceMs={dappsLoading || !searchQuery.trim() ? 0 : 300}
          className={
            dappsLoading
              ? "py-4 text-xs text-muted @sm/wallet:py-5"
              : "py-4 text-center text-xs text-muted @sm/wallet:py-5"
          }
        >
          {dappsLoading
            ? "Loading apps…"
            : filteredDapps.length === 0
              ? "No apps matched your search."
              : null}
        </StatusMessage>
        {!dappsLoading && filteredDapps.length > 0 && (
          <div className="divide-y divide-hairline">
            {filteredDapps.map((entry) => {
              const primaryHref = entry.app_url || entry.explorer_url;
              return (
                <a
                  key={entry.id}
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
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
