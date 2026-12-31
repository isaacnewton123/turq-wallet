"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type CopyStatus = "idle" | "copied" | "error";

export const DEFAULT_COPY_RESET_MS = 1800;

export interface UseCopyToClipboardOptions<K extends string = string> {
  resetMs?: number;
  onSuccess?: (key?: K) => void;
  onError?: (error: Error, key?: K) => void;
}

export interface UseCopyToClipboardResult<K extends string = string> {
  status: CopyStatus;
  copied: boolean;
  error: boolean;
  activeKey: K | null;
  copy: (text: string, key?: K) => Promise<boolean>;
  getStatus: (key: K) => CopyStatus;
  isCopied: (key: K) => boolean;
  isError: (key: K) => boolean;
  reset: () => void;
}

interface CopyState<K extends string> {
  status: CopyStatus;
  activeKey: K | null;
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(
    typeof value === "string" && value.length > 0 ? value : "Clipboard write failed.",
  );
}

export function useCopyToClipboard<K extends string = string>(
  options: UseCopyToClipboardOptions<K> = {},
): UseCopyToClipboardResult<K> {
  const { resetMs = DEFAULT_COPY_RESET_MS, onSuccess, onError } = options;

  const [state, setState] = useState<CopyState<K>>({
    status: "idle",
    activeKey: null,
  });

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const callbacksRef = useRef<{
    onSuccess?: (key?: K) => void;
    onError?: (error: Error, key?: K) => void;
  }>({ onSuccess, onError });

  useEffect(() => {
    callbacksRef.current = { onSuccess, onError };
  }, [onSuccess, onError]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const scheduleReset = useCallback(() => {
    clearTimer();
    if (resetMs <= 0) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (!mountedRef.current) return;
      setState({ status: "idle", activeKey: null });
    }, resetMs);
  }, [clearTimer, resetMs]);

  const reset = useCallback(() => {
    attemptIdRef.current += 1;
    clearTimer();
    if (!mountedRef.current) return;
    setState({ status: "idle", activeKey: null });
  }, [clearTimer]);

  const copy = useCallback(
    async (text: string, key?: K): Promise<boolean> => {
      const attemptId = ++attemptIdRef.current;
      clearTimer();

      try {
        if (
          typeof navigator === "undefined" ||
          typeof navigator.clipboard?.writeText !== "function"
        ) {
          throw new Error("Clipboard API is unavailable in this browser context.");
        }

        await navigator.clipboard.writeText(text);

        if (!mountedRef.current || attemptId !== attemptIdRef.current) {
          return true;
        }

        setState({ status: "copied", activeKey: key ?? null });
        scheduleReset();
        callbacksRef.current.onSuccess?.(key);
        return true;
      } catch (err) {
        const error = toError(err);

        if (!mountedRef.current || attemptId !== attemptIdRef.current) {
          return false;
        }

        setState({ status: "error", activeKey: key ?? null });
        scheduleReset();
        callbacksRef.current.onError?.(error, key);
        return false;
      }
    },
    [clearTimer, scheduleReset],
  );

  const getStatus = useCallback(
    (key: K): CopyStatus => (state.activeKey === key ? state.status : "idle"),
    [state.activeKey, state.status],
  );

  const isCopied = useCallback(
    (key: K): boolean => state.activeKey === key && state.status === "copied",
    [state.activeKey, state.status],
  );

  const isError = useCallback(
    (key: K): boolean => state.activeKey === key && state.status === "error",
    [state.activeKey, state.status],
  );

  return {
    status: state.status,
    copied: state.status === "copied",
    error: state.status === "error",
    activeKey: state.activeKey,
    copy,
    getStatus,
    isCopied,
    isError,
    reset,
  };
}
