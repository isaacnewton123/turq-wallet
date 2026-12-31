"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

export type LiveRegionPoliteness = "polite" | "assertive";

export interface LiveRegionNode {
  textContent: string | null;
}

export interface LiveRegionTargets {
  polite: LiveRegionNode | null;
  assertive: LiveRegionNode | null;
}

export type ToastLiveRegionTargets = LiveRegionTargets;

export type AriaNotifyPriority = "normal" | "high";

export interface AriaNotifyOptions {
  priority?: AriaNotifyPriority;
}

export type AriaNotifyFn = (announcement: string, options?: AriaNotifyOptions) => void;

type DocumentWithAriaNotify = Document & {
  ariaNotify?: AriaNotifyFn;
};

export const REPEAT_ANNOUNCE_DELAY_MS = 20;
export const QUEUE_ANNOUNCE_DELAY_MS = 50;

export interface CreateLiveAnnouncerOptions {
  schedule?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancel?: (handle: ReturnType<typeof setTimeout>) => void;
  ariaNotify?: AriaNotifyFn | null;
  sequenceDelayMs?: number;
}

export interface LiveAnnouncer {
  announce: (politeness: LiveRegionPoliteness, text: string, targets: LiveRegionTargets) => void;
  dispose: () => void;
}

export interface LiveAnnouncerContextValue {
  announceLive: (politeness: LiveRegionPoliteness, text: string) => void;
}

const NOOP_ANNOUNCE_LIVE: LiveAnnouncerContextValue["announceLive"] = () => {};
const NOOP_LIVE_ANNOUNCER_CONTEXT: LiveAnnouncerContextValue = Object.freeze({
  announceLive: NOOP_ANNOUNCE_LIVE,
});

export const LiveAnnouncerContext = createContext<LiveAnnouncerContextValue | null>(null);

function getDocumentAriaNotify(): AriaNotifyFn | null {
  if (typeof document === "undefined") return null;
  const doc = document as DocumentWithAriaNotify;
  if (typeof doc.ariaNotify !== "function") return null;
  return (announcement, options) => {
    doc.ariaNotify!(announcement, options);
  };
}

export function createLiveAnnouncer(options: CreateLiveAnnouncerOptions = {}): LiveAnnouncer {
  const schedule =
    options.schedule ?? ((fn: () => void, delayMs: number) => setTimeout(fn, delayMs));
  const cancel =
    options.cancel ?? ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
  const ariaNotify = options.ariaNotify;
  const sequenceDelayMs = options.sequenceDelayMs ?? QUEUE_ANNOUNCE_DELAY_MS;

  const pendingTimers: Partial<Record<LiveRegionPoliteness, ReturnType<typeof setTimeout>>> = {};
  const busy: Record<LiveRegionPoliteness, boolean> = {
    polite: false,
    assertive: false,
  };
  const queues: Record<LiveRegionPoliteness, string[]> = {
    polite: [],
    assertive: [],
  };
  const lastText: Record<LiveRegionPoliteness, string> = {
    polite: "",
    assertive: "",
  };

  const resolveAriaNotify = (): AriaNotifyFn | null => {
    if (typeof ariaNotify === "function") return ariaNotify;
    if (ariaNotify === null) return null;
    return getDocumentAriaNotify();
  };

  const drainNext = (channel: LiveRegionPoliteness, node: LiveRegionNode) => {
    const next = queues[channel].shift();
    if (next !== undefined) {
      deliver(channel, node, next);
    }
  };

  const scheduleCooldown = (channel: LiveRegionPoliteness, node: LiveRegionNode) => {
    if (sequenceDelayMs <= 0) {
      busy[channel] = false;
      delete pendingTimers[channel];
      drainNext(channel, node);
      return;
    }

    busy[channel] = true;
    pendingTimers[channel] = schedule(() => {
      delete pendingTimers[channel];
      busy[channel] = false;
      drainNext(channel, node);
    }, sequenceDelayMs);
  };

  const deliver = (channel: LiveRegionPoliteness, node: LiveRegionNode, text: string) => {
    if (lastText[channel] === text || node.textContent === text) {
      node.textContent = "";
      busy[channel] = true;
      pendingTimers[channel] = schedule(() => {
        delete pendingTimers[channel];
        node.textContent = text;
        lastText[channel] = text;
        scheduleCooldown(channel, node);
      }, REPEAT_ANNOUNCE_DELAY_MS);
    } else {
      node.textContent = text;
      lastText[channel] = text;
      scheduleCooldown(channel, node);
    }
  };

  return {
    announce(politeness: LiveRegionPoliteness, text: string, targets: LiveRegionTargets) {
      const normalized = text.trim();
      if (!normalized) return;

      const notify = resolveAriaNotify();
      if (notify) {
        const priority: AriaNotifyPriority = politeness === "assertive" ? "high" : "normal";
        notify(normalized, { priority });
        return;
      }

      const node = targets[politeness];
      if (!node) return;

      if (sequenceDelayMs > 0 && busy[politeness]) {
        queues[politeness].push(normalized);
        return;
      }

      const existingTimer = pendingTimers[politeness];
      if (existingTimer !== undefined) {
        cancel(existingTimer);
        delete pendingTimers[politeness];
      }

      deliver(politeness, node, normalized);
    },
    dispose() {
      for (const channel of ["polite", "assertive"] as const) {
        const timer = pendingTimers[channel];
        if (timer !== undefined) {
          cancel(timer);
          delete pendingTimers[channel];
        }
        busy[channel] = false;
        queues[channel].length = 0;
      }
    },
  };
}

export interface LiveAnnouncerProviderProps {
  children: ReactNode;
  ariaNotify?: AriaNotifyFn | null;
  sequenceDelayMs?: number;
  onRegisterAnnouncer?: (announceLive: LiveAnnouncerContextValue["announceLive"] | null) => void;
}

export function LiveAnnouncerProvider({
  children,
  ariaNotify,
  sequenceDelayMs = QUEUE_ANNOUNCE_DELAY_MS,
  onRegisterAnnouncer,
}: LiveAnnouncerProviderProps) {
  const politeRef = useRef<HTMLDivElement>(null);
  const assertiveRef = useRef<HTMLDivElement>(null);
  const announcerRef = useRef<LiveAnnouncer | null>(null);
  const ariaNotifyRef = useRef(ariaNotify);
  const sequenceDelayRef = useRef(sequenceDelayMs);

  useEffect(() => {
    ariaNotifyRef.current = ariaNotify;
    sequenceDelayRef.current = sequenceDelayMs;
    if (announcerRef.current) {
      announcerRef.current.dispose();
      announcerRef.current = null;
    }
  }, [ariaNotify, sequenceDelayMs]);

  const announceLive = useCallback((politeness: LiveRegionPoliteness, text: string) => {
    if (!announcerRef.current) {
      announcerRef.current = createLiveAnnouncer({
        ariaNotify: ariaNotifyRef.current,
        sequenceDelayMs: sequenceDelayRef.current,
      });
    }
    announcerRef.current.announce(politeness, text, {
      polite: politeRef.current,
      assertive: assertiveRef.current,
    });
  }, []);

  useEffect(() => {
    onRegisterAnnouncer?.(announceLive);
    return () => {
      onRegisterAnnouncer?.(null);
      announcerRef.current?.dispose();
    };
  }, [announceLive, onRegisterAnnouncer]);

  const contextValue = useMemo<LiveAnnouncerContextValue>(() => ({ announceLive }), [announceLive]);

  return (
    <LiveAnnouncerContext value={contextValue}>
      {children}
      <div
        ref={politeRef}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-announcer-polite"
        className="sr-only"
      />
      <div
        ref={assertiveRef}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="live-announcer-assertive"
        className="sr-only"
      />
    </LiveAnnouncerContext>
  );
}

export function useOptionalLiveAnnouncer(): LiveAnnouncerContextValue | null {
  return useContext(LiveAnnouncerContext);
}

export function useLiveAnnouncer(): LiveAnnouncerContextValue {
  return useContext(LiveAnnouncerContext) ?? NOOP_LIVE_ANNOUNCER_CONTEXT;
}
