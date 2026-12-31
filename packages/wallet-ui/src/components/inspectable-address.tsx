"use client";

import { truncateStrKey } from "@turq/wallet-core/stroops-format";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useState } from "react";
import { CopyButton } from "./copy-button";

export interface InspectableAddressProps {
  value: string;
  label: string;
  head?: number;
  tail?: number;
  suffix?: string;
  className?: string;
  align?: "start" | "end";
}

export function InspectableAddress({
  value,
  label,
  head = 6,
  tail = 5,
  suffix,
  className = "",
  align = "end",
}: InspectableAddressProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const truncated = truncateStrKey(value, head, tail);
  const normalizedLabel = label.toLowerCase();

  return (
    <span
      className={`inline-flex max-w-full flex-col ${
        align === "end" ? "items-end" : "items-start"
      } gap-1`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        translate="no"
        className={`-mx-1 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 touch-target-24 font-mono underline decoration-hairline decoration-dotted underline-offset-2 transition-colors duration-150 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${className}`}
      >
        <span>
          {truncated}
          {suffix ?? ""}
        </span>
        {expanded ? (
          <ChevronUp className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <span
          id={panelId}
          className={`flex w-full max-w-full flex-col gap-1.5 rounded-lg border border-hairline bg-card/80 px-2 py-1.5 ${
            align === "end" ? "items-end text-right" : "items-start text-left"
          }`}
        >
          <span
            className="select-text break-all font-mono text-2xs font-normal text-ink"
            translate="no"
          >
            {value}
          </span>
          <CopyButton
            text={value}
            label="Copy"
            copiedLabel="Copied"
            errorLabel="Copy failed"
            srOnlyLabel={` ${normalizedLabel}`}
            iconClassName="h-3 w-3 shrink-0"
            idleIconClassName="text-muted"
            copiedIconClassName="text-success"
            errorIconClassName="text-danger"
            errorClassName="border-danger/60 text-danger"
            className="inline-flex items-center gap-1 rounded-md border border-hairline bg-well px-2 py-0.5 touch-target-24 font-sans text-2xs font-medium text-ink transition-colors duration-150 hover:border-primary/40 hover:bg-container-high"
            liveStatus={{
              copiedMessage: `${label} copied.`,
              errorMessage: `Could not copy ${normalizedLabel}. Select and copy it manually.`,
            }}
          />
        </span>
      )}
    </span>
  );
}
