"use client";

import { Check, Copy, KeyRound } from "lucide-react";
import { useState } from "react";
import { truncateStrKey } from "@/lib/stroops";

interface AddressPillProps {
  address: string;
  labelPrefix?: string;
  className?: string;
}

export function AddressPill({ address, labelPrefix = "Address", className = "" }: AddressPillProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in non-secure fallback contexts
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={`Copy ${labelPrefix} ${address}`}
      title={address}
      translate="no"
      className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-hairline bg-container px-2.5 font-mono text-xs text-ink transition-colors duration-100 ease-out hover:border-primary hover:bg-container-high sm:px-3 ${className}`}
    >
      <KeyRound className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="truncate">{truncateStrKey(address)}</span>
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
