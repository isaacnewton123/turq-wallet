"use client";

import { createContext, useContext, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export type TechDetailsListLayout = "stacked" | "inline" | "grid";

const TechDetailsListLayoutContext = createContext<TechDetailsListLayout>("stacked");

export interface TechDetailsProps {
  label?: string;
  labelId?: string;
  children: ReactNode;
  className?: string;
  testId?: string;
  detailsRef?: React.RefObject<HTMLDetailsElement | null>;
}

export function TechDetails({
  label = "View technical details",
  labelId,
  children,
  className = "",
  testId,
  detailsRef,
}: TechDetailsProps) {
  return (
    <details
      ref={detailsRef}
      data-testid={testId}
      className={`group w-full min-w-0 max-w-full ${className}`}
    >
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full py-1.5 touch-target-24 text-xs font-medium text-muted transition-colors duration-150 ease-out hover:text-ink [&::-webkit-details-marker]:hidden">
        <span id={labelId}>{label}</span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-muted motion-safe:transition-transform motion-safe:duration-150 [details[open]>summary>&]:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="mt-2.5 min-w-0 max-w-full overflow-x-auto overscroll-x-contain rounded-2xl border border-hairline bg-well p-4 text-xs text-muted">
        {children}
      </div>
    </details>
  );
}

export interface TechDetailsListProps {
  layout?: TechDetailsListLayout;
  children: ReactNode;
  className?: string;
}

const TECH_DETAILS_LIST_LAYOUT_CLASSES: Record<TechDetailsListLayout, string> = {
  stacked: "m-0 min-w-0 space-y-2",
  inline: "m-0 min-w-0 space-y-2",
  grid: "m-0 grid grid-cols-1 gap-2 @sm/wallet:grid-cols-2",
};

export function TechDetailsList({
  layout = "stacked",
  children,
  className = "",
}: TechDetailsListProps) {
  return (
    <TechDetailsListLayoutContext.Provider value={layout}>
      <dl className={`${TECH_DETAILS_LIST_LAYOUT_CLASSES[layout]} ${className}`.trim()}>
        {children}
      </dl>
    </TechDetailsListLayoutContext.Provider>
  );
}

export interface TechDetailsRowProps {
  label: ReactNode;
  value: ReactNode;
  layout?: TechDetailsListLayout;
  code?: boolean;
  mono?: boolean;
  breakAll?: boolean;
  translateNo?: boolean;
  testId?: string;
  actions?: ReactNode;
  labelClassName?: string;
  valueClassName?: string;
  className?: string;
}

export function TechDetailsRow({
  label,
  value,
  layout,
  code = false,
  mono = false,
  breakAll = false,
  translateNo,
  testId,
  actions,
  labelClassName = "",
  valueClassName = "text-ink",
  className = "",
}: TechDetailsRowProps) {
  const inheritedLayout = useContext(TechDetailsListLayoutContext);
  const resolvedLayout = layout ?? inheritedLayout;
  const shouldTranslateNo = translateNo ?? (code || mono);
  const wrapClass = breakAll ? "break-all" : "wrap-anywhere";
  const fontClass = code || mono ? "font-mono" : "";

  const renderedValue = code ? (
    <code
      data-testid={testId}
      translate={shouldTranslateNo ? "no" : undefined}
      className={`${fontClass} ${wrapClass} ${valueClassName}`.trim()}
    >
      {value}
    </code>
  ) : (
    value
  );

  const ddProps = code
    ? {}
    : {
        "data-testid": testId,
        translate: shouldTranslateNo ? ("no" as const) : undefined,
      };

  const ddTypographyClass = code ? "" : `${fontClass} ${wrapClass} ${valueClassName}`.trim();

  if (resolvedLayout === "inline") {
    return (
      <div
        className={`flex min-w-0 flex-wrap items-center justify-between gap-2 ${className}`.trim()}
      >
        <dt className={`shrink-0 text-muted ${labelClassName}`.trim()}>{label}</dt>
        <dd {...ddProps} className={`m-0 min-w-0 ${ddTypographyClass}`.trim()}>
          {renderedValue}
        </dd>
        {actions ? (
          <div className="flex flex-wrap items-center gap-1.5 @sm:gap-2 pointer-coarse:gap-2">
            {actions}
          </div>
        ) : null}
      </div>
    );
  }

  if (resolvedLayout === "stacked" && actions) {
    return (
      <div className={`min-w-0 space-y-2 ${className}`.trim()}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <dt className={`font-medium text-muted ${labelClassName}`.trim()}>{label}</dt>
          <div className="flex flex-wrap items-center gap-1.5 @sm:gap-2 pointer-coarse:gap-2">
            {actions}
          </div>
        </div>
        <dd {...ddProps} className={`m-0 min-w-0 ${ddTypographyClass}`.trim()}>
          {renderedValue}
        </dd>
      </div>
    );
  }

  return (
    <div className={`min-w-0 ${className}`.trim()}>
      <dt className={`text-muted ${labelClassName}`.trim()}>{label}</dt>
      <dd {...ddProps} className={`m-0 mt-0.5 min-w-0 ${ddTypographyClass}`.trim()}>
        {renderedValue}
      </dd>
      {actions ? (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 @sm:gap-2 pointer-coarse:gap-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
