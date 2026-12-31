"use client";

const BRAND_LOGO_PNG_RE = /^(.*\/brand\/(?:dark|light)-mode-logo)\.png$/;

export interface BrandLogoPictureSources {
  readonly base: string;
  readonly avifSrcSet: string;
  readonly webpSrcSet: string;
  readonly pngSrcSet: string;
  readonly fallbackSrc: string;
}

export interface BrandLogoPictureProps {
  src: string;
  alt: string;
  width: number;
  height: number;
  fetchPriority?: "high" | "low" | "auto";
  className?: string;
  pictureClassName?: string;
  "data-testid"?: string;
}

export function resolveBrandLogoPictureSources(src: string): BrandLogoPictureSources | null {
  const base = BRAND_LOGO_PNG_RE.exec(src)?.[1];
  if (!base) {
    return null;
  }

  return {
    base,
    avifSrcSet: `${base}-64.avif 1x, ${base}-128.avif 2x`,
    webpSrcSet: `${base}-64.webp 1x, ${base}-128.webp 2x`,
    pngSrcSet: `${base}-64.png 1x, ${src} 2x`,
    fallbackSrc: src,
  };
}

export function BrandLogoPicture({
  src,
  alt,
  width,
  height,
  fetchPriority,
  className,
  pictureClassName,
  "data-testid": testId,
}: BrandLogoPictureProps) {
  const sources = resolveBrandLogoPictureSources(src);
  const img = (
    <img
      src={src}
      srcSet={sources?.pngSrcSet}
      alt={alt}
      width={width}
      height={height}
      fetchPriority={fetchPriority}
      className={className}
      data-testid={testId}
    />
  );

  if (!sources) {
    return img;
  }

  return (
    <picture className={pictureClassName}>
      <source type="image/avif" srcSet={sources.avifSrcSet} />
      <source type="image/webp" srcSet={sources.webpSrcSet} />
      {img}
    </picture>
  );
}
