"use client";

import { ArrowLeft, ArrowRight, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useOptionalPlatformNavigation } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletUi } from "../context/wallet-context";
import { supportsCssAnchorPositioning } from "../lib/popover-position";
import { AccessibleDialog } from "./accessible-dialog";
import { CompactIconButton, CompactTextButton } from "./compact-target";

interface TourStep {
  selector: string;
  title: string;
  description: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    selector: '[data-tour="action-receive"]',
    title: "Receive tokens",
    description:
      "Tap Receive anytime to view your wallet address or share a QR code when someone sends you tokens.",
  },
  {
    selector: '[data-tour="action-faucet"]',
    title: "Get free test XLM",
    description:
      "Need test funds? Tap Free XLM anytime to add 100 free practice XLM (no real-world value) so you can try transfers and apps.",
  },
  {
    selector: '[data-tour="action-send"]',
    title: "Send tokens for free",
    description: "Transfer practice XLM or USDC with no network fees on Testnet.",
  },
  {
    selector: '[data-tour="nav-explore"]',
    title: "Explore apps & savings",
    description:
      "Open verified Stellar apps like TurqPulse to deposit and withdraw test XLM or USDC anytime.",
  },
  {
    selector: '[data-tour="nav-agents"]',
    title: "AI assistants & safety",
    description:
      "Let AI tools like Claude Desktop propose actions within daily limits. Every transaction waits for your approval.",
  },
];

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function WalletTour() {
  const { tourOpen } = useWalletUi();
  const { closeTour } = useWalletActions();

  if (!tourOpen) return null;

  return <WalletTourOverlay onClose={closeTour} />;
}

function scrollTargetIntoViewIfOffscreen(el: Element, rect: DOMRect): boolean {
  const viewportHeight = window.innerHeight || 0;
  const viewportWidth = window.innerWidth || 0;
  const isOffscreen =
    viewportHeight > 0 &&
    viewportWidth > 0 &&
    (rect.top < 0 || rect.left < 0 || rect.bottom > viewportHeight || rect.right > viewportWidth);
  if (isOffscreen && typeof el.scrollIntoView === "function") {
    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: prefersReducedMotion ? "instant" : "smooth",
    });
    return true;
  }
  return false;
}

function WalletTourOverlay({ onClose }: { onClose: () => void }) {
  const { isCompact } = useWalletAuth();
  const pathname = useOptionalPlatformNavigation()?.pathname ?? "";
  const [stepIdx, setStepIdx] = useState(0);
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [hasAnchorTarget, setHasAnchorTarget] = useState(false);
  const [animateSpotlight, setAnimateSpotlight] = useState(true);

  const anchorPositioningSupported = supportsCssAnchorPositioning();
  const step = TOUR_STEPS[stepIdx] ?? TOUR_STEPS[0]!;

  useEffect(() => {
    const controller = new AbortController();
    let rafId: number | null = null;
    let observer: MutationObserver | null = null;
    let anchoredEl: Element | null = null;

    const disconnectObserver = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };

    const clearAnchor = () => {
      if (anchoredEl && typeof anchoredEl.removeAttribute === "function") {
        anchoredEl.removeAttribute("data-tour-anchor");
      }
      anchoredEl = null;
    };

    const setAnchor = (el: Element) => {
      if (anchoredEl === el) return;
      clearAnchor();
      if (typeof el.setAttribute === "function") {
        el.setAttribute("data-tour-anchor", "active");
        anchoredEl = el;
      }
    };

    const schedule = (fn: () => void) => {
      if (rafId !== null || controller.signal.aborted) return;
      if (typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(fn);
      } else {
        queueMicrotask(fn);
      }
    };

    const ensureObserver = (onMutate: () => void) => {
      if (
        observer ||
        controller.signal.aborted ||
        typeof MutationObserver !== "function" ||
        !document.body
      ) {
        return;
      }
      observer = new MutationObserver(() => {
        onMutate();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };

    if (anchorPositioningSupported) {
      const resolveAnchorTarget = () => {
        rafId = null;
        if (controller.signal.aborted) return;
        const candidates = document.querySelectorAll(step.selector);
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            disconnectObserver();
            scrollTargetIntoViewIfOffscreen(el, r);
            setAnchor(el);
            setHasAnchorTarget(true);
            return;
          }
        }
        clearAnchor();
        setHasAnchorTarget(false);
        ensureObserver(() => schedule(resolveAnchorTarget));
      };

      schedule(resolveAnchorTarget);

      return () => {
        controller.abort();
        disconnectObserver();
        clearAnchor();
        if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      };
    }

    let shouldAnimate = true;
    let hasScrolledIntoView = false;

    const measure = () => {
      rafId = null;
      if (controller.signal.aborted) return;
      const candidates = document.querySelectorAll(step.selector);
      for (const el of candidates) {
        let r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          disconnectObserver();
          if (!hasScrolledIntoView) {
            hasScrolledIntoView = true;
            if (scrollTargetIntoViewIfOffscreen(el, r)) {
              r = el.getBoundingClientRect();
            }
          }
          setAnchor(el);
          setAnimateSpotlight(shouldAnimate);
          setTargetRect({
            top: r.top,
            left: r.left,
            width: r.width,
            height: r.height,
          });
          return;
        }
      }
      clearAnchor();
      setTargetRect(null);
      ensureObserver(() => schedule(measure));
    };

    const handleViewportChange = () => {
      shouldAnimate = false;
      schedule(measure);
    };

    schedule(measure);
    window.addEventListener("resize", handleViewportChange, {
      passive: true,
      signal: controller.signal,
    });
    window.addEventListener("scroll", handleViewportChange, {
      capture: true,
      passive: true,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
      disconnectObserver();
      clearAnchor();
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
  }, [anchorPositioningSupported, step.selector, pathname]);

  const isLast = stepIdx === TOUR_STEPS.length - 1;
  const pad = isCompact ? 4 : 6;
  const isAnchored = anchorPositioningSupported ? hasAnchorTarget : targetRect !== null;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
  const fallbackPlacement =
    targetRect && viewportHeight > 0 && targetRect.top + targetRect.height / 2 > viewportHeight / 2
      ? "top"
      : "bottom";
  const fallbackPlacementClass = anchorPositioningSupported
    ? ""
    : fallbackPlacement === "top"
      ? "turq-tour-popover-fallback-top"
      : "turq-tour-popover-fallback-bottom";

  return (
    <>
      {anchorPositioningSupported
        ? hasAnchorTarget && (
            <div
              aria-hidden="true"
              data-testid="wallet-tour-spotlight"
              className={`turq-tour-spotlight pointer-events-none fixed z-40 rounded-3xl border-2 border-primary shadow-[0_0_0_9999px_rgba(7,10,12,0.56)] forced-colors:border-[Highlight] forced-colors:outline-2 forced-colors:outline-offset-2 forced-colors:outline-[Highlight]${
                isCompact ? " turq-tour-spotlight-compact" : ""
              }`}
            />
          )
        : targetRect && (
            <div
              aria-hidden="true"
              data-testid="wallet-tour-spotlight"
              className={`pointer-events-none fixed top-0 left-0 z-40 rounded-3xl border-2 border-primary shadow-[0_0_0_9999px_rgba(7,10,12,0.56)] forced-colors:border-[Highlight] forced-colors:outline-2 forced-colors:outline-offset-2 forced-colors:outline-[Highlight]${
                animateSpotlight ? " motion-safe:transition-transform motion-safe:duration-150" : ""
              }`}
              style={{
                transform: `translate3d(${Math.max(4, targetRect.left - pad)}px, ${Math.max(4, targetRect.top - pad)}px, 0)`,
                width: targetRect.width + pad * 2,
                height: targetRect.height + pad * 2,
              }}
            />
          )}

      <AccessibleDialog
        modal={false}
        onClose={onClose}
        labelledBy="wallet-tour-title"
        describedBy="wallet-tour-description"
        focusKey={stepIdx}
        testId="wallet-tour-card"
        className={`turq-tour-popover surface-sheet pointer-events-auto border-primary/40 ${
          isAnchored ? "turq-tour-popover-anchored" : ""
        } ${fallbackPlacementClass} ${
          isCompact ? "w-[calc(100dvw-1.5rem)] max-w-[22rem]" : "w-[min(22rem,calc(100dvw-1.5rem))]"
        }`}
      >
        <div className="@container/tour">
          <div className={isCompact ? "p-4" : "p-5"}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Step {stepIdx + 1} of {TOUR_STEPS.length}
                </span>
              </div>
              <CompactIconButton
                onClick={onClose}
                aria-label="Close wallet tour"
                className="p-1 text-muted hover:bg-well hover:text-ink @xs/tour:p-1.5"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </CompactIconButton>
            </div>

            <h2
              id="wallet-tour-title"
              className="mt-2 text-sm font-semibold text-ink @xs/tour:mt-2.5 @xs/tour:text-base"
            >
              {step.title}
            </h2>
            <p
              id="wallet-tour-description"
              className="mt-1 text-xs leading-relaxed text-muted @xs/tour:mt-1.5"
            >
              {step.description}
            </p>

            <div className="mt-3 flex items-center gap-1.5 @xs/tour:mt-4" aria-hidden="true">
              {TOUR_STEPS.map((item, idx) => (
                <span
                  key={item.title}
                  className={`h-1.5 rounded-full transition-colors duration-150 ${
                    idx === stepIdx
                      ? "turq-step-indicator-active w-5 bg-primary"
                      : "turq-step-indicator w-1.5 bg-hairline"
                  }`}
                />
              ))}
            </div>

            <div className="mt-3.5 flex items-center justify-between gap-2 @xs/tour:mt-4">
              <CompactTextButton
                onClick={onClose}
                className="rounded-md px-1 text-xs font-medium text-muted hover:text-ink"
              >
                Skip
              </CompactTextButton>
              <div className="flex items-center gap-2">
                {stepIdx > 0 && (
                  <button
                    type="button"
                    onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1 rounded-full bg-well px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high @xs/tour:px-3.5"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Back
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (isLast) {
                      onClose();
                    } else {
                      setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
                >
                  {isLast ? "Finish" : "Next"}
                  {!isLast && <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </AccessibleDialog>
    </>
  );
}
