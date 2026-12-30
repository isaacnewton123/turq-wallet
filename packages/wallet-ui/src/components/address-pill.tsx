"use client";

import { Check, Copy, KeyRound } from "lucide-react";
import { useState } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions } from "../context/wallet-context";

interface AddressPillProps {
  address: string;
  labelPrefix?: string;
  className?: string;
}

export function AddressPill({
  address,
  labelPrefix = "Address",
  className = "",
}: AddressPillProps) {
  const { services } = usePlatformServices();
  const { announceNotice } = useWalletActions();
  const [copied, setCopied] = useState(false);
  const visibleLabel = services.stroops.formatAddressPillLabel(address);
  const actionText = services.stroops.formatAddressPillActionText(labelPrefix);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      announceNotice("success", `${labelPrefix} copied.`, { durationMs: 2400 });
    } catch {
      // Clipboard API can fail in restricted browser contexts.
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={address}
      translate="no"
      className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-well px-2.5 font-mono text-xs text-ink transition-colors duration-150 ease-out hover:border-primary/40 hover:bg-container-high sm:h-9 sm:px-3 ${className}`}
    >
      <KeyRound className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="truncate">{visibleLabel}</span>
      <span className="sr-only">{` ${actionText}`}</span>
      {copied ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </button>
  );
}
