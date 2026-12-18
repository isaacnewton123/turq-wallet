"use client";

import Image from "next/image";
import { useTurqTheme } from "@/components/theme-toggle";

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
}

export function BrandLogo({
  size = 32,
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
        className="shrink-0 object-contain"
      />
      {showWordmark && (
        <div className="flex items-baseline gap-1.5">
          <span className="font-display text-base font-bold tracking-tight text-ink sm:text-lg">
            Turq
          </span>
          <span className="hidden text-[11px] font-semibold tracking-wider text-primary sm:inline lg:hidden 2xl:inline">
            {subtitle ?? "WALLET"}
          </span>
        </div>
      )}
    </div>
  );
}
