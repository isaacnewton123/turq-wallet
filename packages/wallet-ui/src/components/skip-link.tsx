"use client";

export interface SkipLinkProps {
  href?: string;
  label?: string;
}

export function SkipLink({
  href = "#main-workspace",
  label = "Skip to main workspace",
}: SkipLinkProps) {
  return (
    <nav aria-label="Skip links">
      <a href={href} className="skip-link">
        {label}
      </a>
    </nav>
  );
}
