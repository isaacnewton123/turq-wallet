"use client";

import { AlertCircle, Check, ChevronDown, ChevronUp, Copy, KeyRound } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions } from "../context/wallet-context";
import { bindPopoverFallbackPositioning } from "../lib/popover-position";
import { useCopyToClipboard } from "../lib/use-copy-to-clipboard";
import { fluidButtonSizeClassName } from "./fluid-button";

export type AddressPillPanelPlacement = "inline" | "popover";

export interface AddressPillProps {
  address: string;
  labelPrefix?: string;
  className?: string;
  panelPlacement?: AddressPillPanelPlacement;
}

type PopoverAnchorStyle = CSSProperties & {
  anchorName?: string;
  positionAnchor?: string;
};

export function AddressPill({
  address,
  labelPrefix = "Address",
  className = "",
  panelPlacement = "inline",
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

  const [expanded, setExpanded] = useState(false);
  const baseId = useId();
  const sanitizedId = baseId.replace(/[^a-zA-Z0-9_-]/g, "");
  const panelId = `${baseId}-full-address`;
  const anchorName = `--turq-address-pill-${sanitizedId}`;
  const disclosureButtonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const isPopover = panelPlacement === "popover";

  useEffect(() => {
    if (!isPopover) return;
    const popover = popoverRef.current;
    const trigger = disclosureButtonRef.current;
    if (!popover || !trigger) return;
    return bindPopoverFallbackPositioning({
      popover,
      trigger,
      onOpenChange: setExpanded,
      getRestoreFocusTarget: () => disclosureButtonRef.current,
    });
  }, [isPopover]);

  const visibleLabel = services.stroops.formatAddressPillLabel(address);
  const actionText = services.stroops.formatAddressPillActionText(labelPrefix);
  const disclosureLabel = expanded ? `Hide full ${labelPrefix}` : `Show full ${labelPrefix}`;
  const hasHiddenClass = /\bhidden\b/.test(className);
  const displayBaseClass = hasHiddenClass ? "" : "inline-flex";
  const containerLayoutClass = isPopover
    ? `${displayBaseClass} max-w-full min-w-0 items-center`
    : `${displayBaseClass} max-w-full min-w-0 flex-col items-end gap-1.5`;

  const triggerStyle: PopoverAnchorStyle | undefined = isPopover ? { anchorName } : undefined;
  const popoverStyle: PopoverAnchorStyle | undefined = isPopover
    ? { positionAnchor: anchorName }
    : undefined;

  return (
    <div className={`${containerLayoutClass} ${className}`.trim()}>
      <span className="inline-flex max-w-full min-w-0 items-stretch">
        <button
          type="button"
          onClick={() => void copy(address)}
          translate="no"
          data-copy-status={status}
          className={`inline-flex min-w-0 ${fluidButtonSizeClassName("sm-to-md")} touch-target-24 pointer-coarse:min-h-11! items-center gap-1.5 rounded-l-full border border-hairline bg-well px-2.5 font-mono text-xs text-ink transition-colors duration-150 ease-out hover:border-primary/40 hover:bg-container-high focus-visible:z-10 sm:px-3 ${
            status === "error" ? "border-danger/60 text-danger" : ""
          }`.trim()}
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

        <button
          ref={disclosureButtonRef}
          type="button"
          popoverTarget={isPopover ? panelId : undefined}
          onClick={isPopover ? undefined : () => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls={isPopover ? panelId : expanded ? panelId : undefined}
          aria-label={disclosureLabel}
          style={triggerStyle}
          className={`inline-flex shrink-0 ${fluidButtonSizeClassName("sm-to-md")} touch-target-24 pointer-coarse:min-h-11! items-center justify-center rounded-r-full border border-l-0 border-hairline bg-well px-2 text-muted transition-colors duration-150 ease-out hover:border-primary/40 hover:bg-container-high hover:text-ink focus-visible:z-10`}
        >
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
      </span>

      {isPopover ? (
        <div
          ref={popoverRef}
          id={panelId}
          popover="auto"
          role="region"
          aria-label={`Full ${labelPrefix}`}
          style={popoverStyle}
          className="turq-disclosure-popover surface-sheet w-72 max-w-[calc(100dvw-1.5rem)] rounded-2xl border border-hairline p-3 text-left text-ink"
        >
          <p className="text-2xs font-medium text-muted">{labelPrefix}</p>
          <span
            className="mt-1 block select-text break-all font-mono text-xs font-normal text-ink"
            translate="no"
          >
            {address}
          </span>
        </div>
      ) : (
        expanded && (
          <span
            id={panelId}
            className="flex w-full min-w-0 max-w-full flex-col items-end rounded-xl border border-hairline bg-card/80 px-2.5 py-1.5 text-right"
          >
            <span
              className="select-text break-all font-mono text-2xs font-normal text-ink"
              translate="no"
            >
              {address}
            </span>
          </span>
        )
      )}
    </div>
  );
}
