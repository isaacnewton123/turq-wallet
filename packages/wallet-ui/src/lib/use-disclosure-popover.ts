"use client";

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";

export interface DisclosureContainer {
  contains(node: Node | null): boolean;
}

export interface DisclosureEventTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface BindDisclosurePopoverEventsOptions {
  eventTarget: DisclosureEventTarget;
  container: DisclosureContainer | null;
  onEscape: () => void;
  onOutsidePointerDown: () => void;
}

export function bindDisclosurePopoverEvents({
  eventTarget,
  container,
  onEscape,
  onOutsidePointerDown,
}: BindDisclosurePopoverEventsOptions): () => void {
  const handlePointerDown: EventListener = (event) => {
    const target = event.target as Node | null;
    if (!container || !target) return;
    if (!container.contains(target)) {
      onOutsidePointerDown();
    }
  };

  const handleKeyDown: EventListener = (event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === "Escape") {
      keyEvent.preventDefault();
      onEscape();
    }
  };

  eventTarget.addEventListener("pointerdown", handlePointerDown);
  eventTarget.addEventListener("mousedown", handlePointerDown);
  eventTarget.addEventListener("keydown", handleKeyDown);

  return () => {
    eventTarget.removeEventListener("pointerdown", handlePointerDown);
    eventTarget.removeEventListener("mousedown", handlePointerDown);
    eventTarget.removeEventListener("keydown", handleKeyDown);
  };
}

export interface DisclosureTriggerProps {
  id: string;
  type: "button";
  "aria-expanded": boolean;
  "aria-controls": string;
  onClick: () => void;
}

export interface DisclosurePopoverProps {
  id: string;
  role: "region";
  "aria-labelledby": string;
}

export function getDisclosureTriggerProps(params: {
  triggerId: string;
  popoverId: string;
  open: boolean;
  onClick: () => void;
}): DisclosureTriggerProps {
  return {
    id: params.triggerId,
    type: "button",
    "aria-expanded": params.open,
    "aria-controls": params.popoverId,
    onClick: params.onClick,
  };
}

export function getDisclosurePopoverProps(params: {
  popoverId: string;
  triggerId: string;
}): DisclosurePopoverProps {
  return {
    id: params.popoverId,
    role: "region",
    "aria-labelledby": params.triggerId,
  };
}

export interface CloseDisclosureOptions {
  restoreFocus?: boolean;
}

export interface UseDisclosurePopoverOptions {
  id?: string;
  initialOpen?: boolean;
}

export interface UseDisclosurePopoverResult {
  open: boolean;
  setOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  openPopover: () => void;
  close: (options?: CloseDisclosureOptions) => void;
  toggle: () => void;
  containerRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  triggerId: string;
  popoverId: string;
  triggerProps: DisclosureTriggerProps;
  popoverProps: DisclosurePopoverProps;
}

export function useDisclosurePopover(
  options: UseDisclosurePopoverOptions = {},
): UseDisclosurePopoverResult {
  const reactId = useId();
  const baseId = options.id ?? reactId;
  const triggerId = `${baseId}-trigger`;
  const popoverId = `${baseId}-popover`;

  const [open, setOpen] = useState(options.initialOpen ?? false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openPopover = useCallback(() => {
    setOpen(true);
  }, []);

  const close = useCallback((closeOptions?: CloseDisclosureOptions) => {
    setOpen(false);
    if (closeOptions?.restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const toggle = useCallback(() => {
    setOpen((prev) => !prev);
  }, []);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    return bindDisclosurePopoverEvents({
      eventTarget: window,
      container: containerRef.current,
      onEscape: () => close({ restoreFocus: true }),
      onOutsidePointerDown: () => close({ restoreFocus: false }),
    });
  }, [open, close]);

  const triggerProps = getDisclosureTriggerProps({
    triggerId,
    popoverId,
    open,
    onClick: toggle,
  });

  const popoverProps = getDisclosurePopoverProps({
    popoverId,
    triggerId,
  });

  return {
    open,
    setOpen,
    openPopover,
    close,
    toggle,
    containerRef,
    triggerRef,
    triggerId,
    popoverId,
    triggerProps,
    popoverProps,
  };
}
