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
      className={`group rounded-lg border border-hairline bg-well ${className}`}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-muted transition-colors duration-100 ease-out hover:text-ink [&::-webkit-details-marker]:hidden">
        <span>{label}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-100 group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-hairline px-3.5 py-3 text-xs text-muted">{children}</div>
    </details>
  );
}
