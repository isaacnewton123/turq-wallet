"use client";

import { AlertCircle, Check, Copy, KeyRound } from "lucide-react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions } from "../context/wallet-context";
import { useCopyToClipboard } from "../lib/use-copy-to-clipboard";
import { fluidButtonSizeClassName } from "./fluid-button";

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
  const { status, copy } = useCopyToClipboard({
    onSuccess: () => {
      announceNotice("success", `${labelPrefix} copied.`, { durationMs: 2400 });
    },
    onError: () => {
      announceNotice(
        "error",
        `Could not copy ${labelPrefix.toLowerCase()}. Select and copy it manually.`,
      );
    },
  });
  const visibleLabel = services.stroops.formatAddressPillLabel(address);
  const actionText = services.stroops.formatAddressPillActionText(labelPrefix);

  return (
    <button
      type="button"
      onClick={() => void copy(address)}
      title={address}
      translate="no"
      data-copy-status={status}
      className={`inline-flex ${fluidButtonSizeClassName("sm-to-md")} items-center gap-1.5 rounded-full border border-hairline bg-well px-2.5 font-mono text-xs text-ink transition-colors duration-150 ease-out hover:border-primary/40 hover:bg-container-high sm:px-3 ${
        status === "error" ? "border-danger/60 text-danger" : ""
      } ${className}`}
    >
      <KeyRound className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="truncate">{visibleLabel}</span>
      <span className="sr-only">{` ${actionText}`}</span>
      {status === "copied" ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
      ) : status === "error" ? (
        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
      )}
    </button>
  );
}
