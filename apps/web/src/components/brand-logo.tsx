"use client";

import Image from "next/image";
import { useTurqTheme } from "@/components/theme-toggle";

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
}

export function BrandLogo({
  size = 28,
  showWordmark = true,
  subtitle,
}: BrandLogoProps) {
  const { theme } = useTurqTheme();
  const src =
    theme === "dark" ? "/brand/dark-mode-logo.png" : "/brand/light-mode-logo.png";

  return (
    <div className="inline-flex items-center gap-2.5" translate="no">
      <Image
        data-testid="brand-logo-img"
        src={src}
        alt="Turq Wallet logo"
        width={size}
        height={size}
        priority
        className="shrink-0 rounded-lg object-contain"
      />
      {showWordmark && (
        <div className="flex items-center gap-2">
          <span className="text-base font-semibold tracking-tight text-ink sm:text-[17px]">
            Turq
          </span>
          {subtitle && (
            <span className="hidden rounded-full bg-secondary-container px-2 py-0.5 text-[10px] font-semibold tracking-wide text-on-secondary-container sm:inline">
              {subtitle}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
