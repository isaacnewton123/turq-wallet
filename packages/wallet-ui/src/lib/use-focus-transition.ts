"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { restoreFocus } from "./dialog-focus";

export type FocusTransitionKey = string | number | boolean | null | undefined;

export type FocusTransitionTarget = HTMLElement | null | undefined | RefObject<HTMLElement | null>;

export interface UseFocusTransitionOptions<TKey extends FocusTransitionKey = FocusTransitionKey> {
  /** Current state key whose post-mount changes trigger a focus handoff. */
  transitionKey: TKey;
  /**
   * Resolves the element (or ref) to focus for the new `transitionKey`.
   * Return `null` or `undefined` to fall back via `restoreFocus` (`main h1` -> `h1` -> `main`).
   */
  resolveTarget: (key: TKey, prevKey: TKey) => FocusTransitionTarget;
  /**
   * When `true`, focus moves only if `arm()` was called before `transitionKey` changed.
   * When `false` (default), focus moves if `arm()` was called OR if focus was lost
   * (`document.activeElement` is `null`, `document.body`, `document.documentElement`, or disconnected).
   */
  requireArmed?: boolean;
  /**
   * When `false`, disables focus movement for the current `transitionKey` while still
   * keeping the tracked previous key synchronized. Defaults to `true`.
   */
  enabled?: boolean;
}

export interface UseFocusTransitionResult {
  /** Marks the next `transitionKey` change as user-initiated so focus moves to the resolved target. */
  arm: () => void;
  /** Clears a pending armed transition if an async action aborts before changing `transitionKey`. */
  disarm: () => void;
}

function unwrapTarget(target: FocusTransitionTarget): HTMLElement | null {
  if (!target) return null;
  if ("current" in target) {
    return target.current;
  }
  return target;
}

function isNativelyFocusable(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase();
  if (
    tag === "BUTTON" ||
    tag === "INPUT" ||
    tag === "SELECT" ||
    tag === "TEXTAREA" ||
    tag === "SUMMARY"
  ) {
    return true;
  }
  if ((tag === "A" || tag === "AREA") && el.hasAttribute("href")) {
    return true;
  }
  return false;
}

function isFocusLost(doc: Document): boolean {
  const active = doc.activeElement;
  return !active || active === doc.body || active === doc.documentElement || !active.isConnected;
}

export function useFocusTransition<TKey extends FocusTransitionKey = FocusTransitionKey>({
  transitionKey,
  resolveTarget,
  requireArmed = false,
  enabled = true,
}: UseFocusTransitionOptions<TKey>): UseFocusTransitionResult {
  const resolveTargetRef = useRef(resolveTarget);
  const prevKeyRef = useRef<TKey>(transitionKey);
  const armedRef = useRef(false);

  useEffect(() => {
    resolveTargetRef.current = resolveTarget;
  }, [resolveTarget]);

  const arm = useCallback(() => {
    armedRef.current = true;
  }, []);

  const disarm = useCallback(() => {
    armedRef.current = false;
  }, []);

  useEffect(() => {
    if (Object.is(transitionKey, prevKeyRef.current)) {
      return;
    }

    const prevKey = prevKeyRef.current;
    prevKeyRef.current = transitionKey;

    const wasArmed = armedRef.current;
    armedRef.current = false;

    if (!enabled || typeof document === "undefined") {
      return;
    }

    if (requireArmed) {
      if (!wasArmed) return;
    } else if (!wasArmed && !isFocusLost(document)) {
      return;
    }

    const target = unwrapTarget(resolveTargetRef.current(transitionKey, prevKey));
    if (
      target &&
      target.isConnected &&
      !target.hasAttribute("hidden") &&
      !isNativelyFocusable(target) &&
      !target.hasAttribute("tabindex")
    ) {
      target.setAttribute("tabindex", "-1");
    }

    restoreFocus(target, document);
  }, [enabled, requireArmed, transitionKey]);

  return { arm, disarm };
}
