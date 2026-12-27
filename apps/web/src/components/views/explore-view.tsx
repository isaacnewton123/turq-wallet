"use client";

import { ExternalLink, Search, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { formatActionableError, turqApi } from "@/lib/api-client";
import type { DappEntry } from "@/lib/types";
import { useWallet } from "@/context/wallet-context";

type CategoryChip = "all" | "live" | "defi" | "payments" | "oracles" | "rwa" | "agentic";

const CATEGORY_CHIPS: Array<{ id: CategoryChip; label: string }> = [
  { id: "all", label: "All" },
  { id: "live", label: "Live now" },
  { id: "defi", label: "Savings & DeFi" },
  { id: "payments", label: "Payments" },
  { id: "oracles", label: "Data" },
  { id: "rwa", label: "Assets" },
  { id: "agentic", label: "AI" },
];

const PULSE_APP_URL = "https://pulse.turqwallet.xyz";

export function ExploreView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { identity, pulseContractId, announceNotice } = useWallet();

  const rawCategory = (searchParams.get("category") ?? "all").toLowerCase();
  const activeCategory: CategoryChip = CATEGORY_CHIPS.some((c) => c.id === rawCategory)
    ? (rawCategory as CategoryChip)
    : "all";

  const [dapps, setDapps] = useState<DappEntry[]>([]);
  const [dappsLoading, setDappsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    let active = true;
    void turqApi
      .listDapps()
      .then((entries) => {
        if (active) setDapps(entries);
      })
      .catch((err) => {
        if (active) announceNotice("error", formatActionableError(err));
      })
      .finally(() => {
        if (active) setDappsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [announceNotice]);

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
      const catMatch =
        activeCategory === "all"
          ? true
          : activeCategory === "live"
            ? d.live_on_testnet
            : d.category === activeCategory;
      if (!catMatch) return false;
      if (!q) return true;
      const haystack = `${d.name} ${d.tagline} ${d.explorer_url} ${d.app_url ?? ""} ${d.contract_id ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [activeCategory, dapps, searchQuery]);

  if (!identity) return null;

  const setCategory = (chip: CategoryChip) => {
    router.replace(chip === "all" ? "/explore" : `/explore?category=${chip}`, { scroll: false });
  };

  return (
    <div className="w-full min-w-0 space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold text-ink sm:text-[28px]">Explore Stellar dApps</h1>
          <p className="text-sm text-muted">
            Discover verified Stellar apps and launch them in a new tab with Turq Wallet.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter apps by category"
          className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-hairline bg-well p-1 sm:rounded-full"
        >
          {CATEGORY_CHIPS.map((chip) => {
            const active = activeCategory === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(chip.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors duration-150 ${
                  active ? "bg-tab-active text-ink" : "text-muted hover:text-ink"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="Search and open dApp site" className="surface-sheet p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const raw = searchQuery.trim();
            if (!raw) return;
            try {
              const candidate = /^https?:\/\//i.test(raw)
                ? raw
                : `https://${raw.replace(/\s+/g, "")}`;
              const parsed = new URL(candidate);
              if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
                announceNotice("error", "Only http:// or https:// app URLs can be opened.");
                return;
              }
              window.open(parsed.toString(), "_blank", "noopener,noreferrer");
            } catch {
              announceNotice("error", "Enter a valid domain or URL (for example, pulse.turqwallet.xyz).");
            }
          }}
          className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center"
        >
          <div className="relative flex min-w-0 w-full items-center sm:flex-1">
            <Search
              className="pointer-events-none absolute left-4 h-4 w-4 text-muted"
              aria-hidden="true"
            />
            <label htmlFor="dapp-search-input" className="sr-only">
              Search dApps or enter dApp site URL
            </label>
            <input
              id="dapp-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search apps by name or paste a dApp URL (e.g. pulse.turqwallet.xyz)"
              className="w-full rounded-full border border-hairline bg-well py-2.5 pl-10 pr-4 text-sm text-ink placeholder:text-muted/60"
            />
          </div>
          <button
            type="submit"
            disabled={!searchQuery.trim()}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            Open site
          </button>
        </form>
      </section>

      {/* Featured Standalone dApp: TurqPulse */}
      <section
        data-testid="turq-pulse-featured-card"
        className="surface-sheet flex min-w-0 flex-col justify-between gap-5 p-6 sm:flex-row sm:items-center sm:p-7"
      >
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-ink">TurqPulse</h2>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-2.5 py-0.5 text-[11px] font-semibold text-on-secondary-container">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              Live on Testnet
            </span>
          </div>
          <p className="max-w-[54ch] text-xs leading-relaxed text-muted sm:text-sm">
            Post-quantum XLM and USDC savings vault and SHA-256 attestation registry on Stellar Protocol 30. Connect with Turq Wallet to deposit, withdraw, or anchor notes on-chain.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          <a
            href={pulseLaunchUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="launch-turq-pulse-link"
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
          >
            Launch TurqPulse
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <a
            href={pulseExplorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-well px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high"
          >
            Contract
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </section>

      {/* Curated Directory */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink">Stellar Ecosystem Directory</h2>
          <span className="text-xs text-muted">{filteredDapps.length} apps</span>
        </div>

        {dappsLoading ? (
          <div className="surface-sheet p-6 text-xs text-muted">Loading Stellar apps…</div>
        ) : filteredDapps.length === 0 ? (
          <div className="surface-sheet p-6 text-center text-xs text-muted">
            No apps matched your filter.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {filteredDapps.map((entry) => {
              const primaryHref = entry.app_url || entry.explorer_url;
              const primaryLabel = entry.app_url ? "Open app" : "View details";
              return (
                <article
                  key={entry.id}
                  className="surface-sheet flex min-w-0 flex-col justify-between gap-4 p-6"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-semibold text-ink break-words">{entry.name}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-muted break-words [overflow-wrap:anywhere]">
                        {entry.tagline}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        entry.live_on_testnet
                          ? "bg-secondary-container text-on-secondary-container"
                          : "bg-well text-muted"
                      }`}
                    >
                      {entry.live_on_testnet ? "Live" : entry.category}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3.5">
                    {entry.app_url && entry.explorer_url !== entry.app_url ? (
                      <a
                        href={entry.explorer_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1.5 text-xs font-medium text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink"
                      >
                        Contract <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="text-[11px] text-muted">Stellar Testnet</span>
                    )}
                    <a
                      href={primaryHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                    >
                      {primaryLabel} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
