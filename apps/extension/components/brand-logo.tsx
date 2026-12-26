import { useTurqTheme } from "@/components/theme-toggle";

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
}

export function BrandLogo({
  size = 26,
  showWordmark = true,
  subtitle,
}: BrandLogoProps) {
  const { theme } = useTurqTheme();
  const relPath =
    theme === "dark" ? "/brand/dark-mode-logo.png" : "/brand/light-mode-logo.png";
  const src =
    typeof browser !== "undefined" && browser.runtime?.getURL
      ? browser.runtime.getURL(relPath as "/brand/dark-mode-logo.png")
      : relPath;

  return (
    <div className="inline-flex items-center gap-2" translate="no">
      <img
        data-testid="brand-logo-img"
        src={src}
        alt="Turq Wallet logo"
        width={size}
        height={size}
        className="shrink-0 rounded-lg object-contain"
        style={{ width: size, height: size }}
      />
      {showWordmark && (
        <div className="flex items-center gap-1.5">
          <span className="text-base font-semibold tracking-tight text-ink">Turq</span>
          {subtitle && (
            <span className="rounded-full bg-secondary-container px-2 py-0.5 text-[10px] font-semibold tracking-wide text-on-secondary-container">
              {subtitle}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
