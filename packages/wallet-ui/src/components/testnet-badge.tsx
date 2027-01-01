"use client";

import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { bindPopoverFallbackPositioning } from "../lib/popover-position";

export type TestnetBadgeTone = "neutral" | "accent";

export interface TestnetBadgeProps {
  /** Visible pill label. Defaults to "Testnet". */
  label?: string;
  /** Visual tone for the badge pill. Defaults to "neutral". */
  tone?: TestnetBadgeTone;
  /** Optional extra classes for the trigger button. */
  className?: string;
  /** Optional data-testid for the trigger button. Defaults to "testnet-badge". */
  "data-testid"?: string;
}

export const TESTNET_BADGE_TITLE = "Practice mode (Testnet)";
export const TESTNET_BADGE_DESCRIPTION =
  "Testnet uses free practice tokens with no real-world value and no network fees. Do not send real Mainnet XLM or USDC here.";

type PopoverAnchorStyle = CSSProperties & {
  anchorName?: string;
  positionAnchor?: string;
};

const TONE_TRIGGER_CLASSES: Record<TestnetBadgeTone, string> = {
  neutral: "bg-well text-muted hover:bg-container-high hover:text-ink",
  accent: "bg-secondary-container font-semibold text-on-secondary-container hover:opacity-90",
};

const TONE_DOT_CLASSES: Record<TestnetBadgeTone, string> = {
  neutral: "turq-status-dot bg-success",
  accent: "turq-status-dot-accent bg-accent",
};

export function TestnetBadge({
  label = "Testnet",
  tone = "neutral",
  className = "",
  "data-testid": testId = "testnet-badge",
}: TestnetBadgeProps) {
  const baseId = useId();
  const sanitizedId = baseId.replace(/[^a-zA-Z0-9_-]/g, "");
  const triggerId = `${baseId}-trigger`;
  const popoverId = `${baseId}-popover`;
  const anchorName = `--turq-testnet-badge-${sanitizedId}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (!popover || !trigger) return;
    return bindPopoverFallbackPositioning({
      popover,
      trigger,
      onOpenChange: setOpen,
      getRestoreFocusTarget: () => triggerRef.current,
    });
  }, []);

  const triggerStyle: PopoverAnchorStyle = { anchorName };
  const popoverStyle: PopoverAnchorStyle = { positionAnchor: anchorName };

  return (
    <span className="inline-flex shrink-0 items-center">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        popoverTarget={popoverId}
        aria-controls={popoverId}
        aria-expanded={open}
        data-testid={testId}
        style={triggerStyle}
        className={`touch-target-24 inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption font-medium whitespace-nowrap transition-colors duration-150 ${TONE_TRIGGER_CLASSES[tone]} ${className}`.trim()}
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT_CLASSES[tone]}`}
          aria-hidden="true"
        />
        <span>{label}</span>
        <Info className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        role="region"
        aria-labelledby={triggerId}
        data-testid={`${testId}-popover`}
        style={popoverStyle}
        className="turq-disclosure-popover w-64 max-w-[calc(100dvw-1.5rem)] rounded-2xl border border-hairline bg-card p-3.5 text-left text-ink shadow-lg"
      >
        <p className="text-xs font-semibold text-ink">{TESTNET_BADGE_TITLE}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">{TESTNET_BADGE_DESCRIPTION}</p>
      </div>
    </span>
  );
}
