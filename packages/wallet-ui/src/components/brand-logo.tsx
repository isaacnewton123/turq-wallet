"use client";

import { usePlatformServices } from "../context/platform-adapter";

export {
  BrandLogoPicture,
  resolveBrandLogoPictureSources,
  type BrandLogoPictureProps,
  type BrandLogoPictureSources,
} from "./brand-logo-picture";

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
  alwaysShowSubtitle?: boolean;
}

export function BrandLogo({
  size = 28,
  showWordmark = true,
  subtitle,
  alwaysShowSubtitle = false,
}: BrandLogoProps) {
  const { assets, surface } = usePlatformServices();
  const lightSrc = assets.resolveAssetUrl("/brand/light-mode-logo.png");
  const darkSrc = assets.resolveAssetUrl("/brand/dark-mode-logo.png");
  const ImageComponent = assets.Image;
  const isWeb = surface.surface === "web";

  return (
    <div
      className={`inline-flex items-center ${
        isWeb ? (alwaysShowSubtitle ? "gap-1.5 sm:gap-2.5" : "gap-2.5") : "gap-2"
      }`}
      translate="no"
    >
      <span data-testid="brand-logo-img" className="inline-flex shrink-0">
        <span className="turq-brand-logo-light shrink-0">
          <ImageComponent
            data-testid="brand-logo-img-light"
            src={lightSrc}
            alt="Turq Wallet logo"
            width={size}
            height={size}
            preload
            className="shrink-0 rounded-lg object-contain"
          />
        </span>
        <span className="turq-brand-logo-dark shrink-0">
          <ImageComponent
            data-testid="brand-logo-img-dark"
            src={darkSrc}
            alt="Turq Wallet logo"
            width={size}
            height={size}
            preload
            className="shrink-0 rounded-lg object-contain"
          />
        </span>
      </span>
      {showWordmark && (
        <div
          className={`flex items-center ${
            isWeb ? (alwaysShowSubtitle ? "gap-1.5 sm:gap-2" : "gap-2") : "gap-1.5"
          }`}
        >
          <span
            className={`text-base font-semibold tracking-tight text-ink ${
              isWeb ? "sm:text-[1.0625rem]" : ""
            }`}
          >
            Turq
          </span>
          {subtitle && (
            <span
              className={`${
                isWeb && !alwaysShowSubtitle ? "hidden sm:inline" : "inline"
              } turq-pill-badge whitespace-nowrap rounded-full bg-secondary-container px-1.5 py-0.5 text-2xs font-semibold tracking-wide text-on-secondary-container sm:px-2`}
            >
              {subtitle}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
