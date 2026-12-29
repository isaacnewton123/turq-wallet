export type ToastKind = "success" | "info" | "error";

export interface ToastAction {
  label: string;
  href: string;
  external?: boolean;
}

export interface AnnounceNoticeOptions {
  action?: ToastAction;
  durationMs?: number;
}

export interface ToastMessage {
  id: string;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
  durationMs: number;
  createdAt: number;
}

export const MAX_VISIBLE_TOASTS = 3;

export function defaultToastDurationMs(kind: ToastKind, hasAction: boolean): number {
  switch (kind) {
    case "error":
      return 6000;
    case "info":
      return 4500;
    case "success":
      return hasAction ? 5200 : 4000;
  }
}

export function enqueueToast(
  queue: ToastMessage[],
  next: Omit<ToastMessage, "durationMs"> & { durationMs?: number },
): ToastMessage[] {
  const cleanText = next.text.trim();
  if (!cleanText) return queue;

  const entry: ToastMessage = {
    id: next.id,
    kind: next.kind,
    text: cleanText,
    action: next.action,
    durationMs: next.durationMs ?? defaultToastDurationMs(next.kind, Boolean(next.action)),
    createdAt: next.createdAt,
  };

  const deduped = queue.filter(
    (item) => !(item.kind === entry.kind && item.text === entry.text),
  );
  const appended = [...deduped, entry];
  if (appended.length <= MAX_VISIBLE_TOASTS) {
    return appended;
  }
  return appended.slice(appended.length - MAX_VISIBLE_TOASTS);
}

export function removeToast(queue: ToastMessage[], id: string): ToastMessage[] {
  return queue.filter((item) => item.id !== id);
}
