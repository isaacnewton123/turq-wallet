"use client";

import { ChevronDown } from "lucide-react";

interface TechDetailsProps {
  label?: string;
  labelId?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  testId?: string;
  detailsRef?: React.RefObject<HTMLDetailsElement | null>;
}

export function TechDetails({
  label = "View technical details",
  labelId,
  children,
  defaultOpen = false,
  className = "",
  testId,
  detailsRef,
}: TechDetailsProps) {
  return (
    <details
      ref={detailsRef}
      open={defaultOpen}
      data-testid={testId}
      className={`group w-full min-w-0 max-w-full ${className}`}
    >
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full py-1 text-xs font-medium text-muted transition-colors duration-150 ease-out hover:text-ink [&::-webkit-details-marker]:hidden">
        <span id={labelId}>{label}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-muted motion-safe:transition-transform motion-safe:duration-150 group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="mt-2.5 min-w-0 max-w-full overflow-x-auto rounded-2xl border border-hairline bg-well p-4 text-xs text-muted">
        {children}
      </div>
    </details>
  );
}
