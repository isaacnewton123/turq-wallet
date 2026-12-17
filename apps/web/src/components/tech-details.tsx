"use client";

import { ChevronDown } from "lucide-react";

interface TechDetailsProps {
  label?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  testId?: string;
}

export function TechDetails({
  label = "View technical details",
  children,
  defaultOpen = false,
  className = "",
  testId,
}: TechDetailsProps) {
  return (
    <details
      open={defaultOpen}
      data-testid={testId}
      className={`group rounded-xl border border-hairline bg-obsidian/60 ${className}`}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
        <span>{label}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-muted transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-hairline/80 px-3.5 py-3 text-xs text-muted">{children}</div>
    </details>
  );
}
