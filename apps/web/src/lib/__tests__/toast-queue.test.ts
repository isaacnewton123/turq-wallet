import { describe, expect, it } from "vitest";
import {
  MAX_VISIBLE_TOASTS,
  defaultToastDurationMs,
  enqueueToast,
  removeToast,
  type ToastMessage,
} from "@/lib/toast-queue";

describe("toast-queue", () => {
  it("uses expected default durations per toast kind and action presence", () => {
    expect(defaultToastDurationMs("success", false)).toBe(4000);
    expect(defaultToastDurationMs("success", true)).toBe(5200);
    expect(defaultToastDurationMs("info", false)).toBe(4500);
    expect(defaultToastDurationMs("error", false)).toBe(6000);
  });

  it("ignores empty or whitespace-only toast text", () => {
    const initial: ToastMessage[] = [];
    expect(
      enqueueToast(initial, {
        id: "t1",
        kind: "info",
        text: "   ",
        createdAt: 1000,
      }),
    ).toEqual([]);
  });

  it("deduplicates identical active (kind, text) toasts and refreshes timestamp", () => {
    let queue: ToastMessage[] = [];
    queue = enqueueToast(queue, {
      id: "t1",
      kind: "success",
      text: "Wallet address copied.",
      createdAt: 1000,
    });
    queue = enqueueToast(queue, {
      id: "t2",
      kind: "success",
      text: "Wallet address copied.",
      createdAt: 2000,
      durationMs: 2400,
    });

    expect(queue).toHaveLength(1);
    expect(queue[0]?.id).toBe("t2");
    expect(queue[0]?.createdAt).toBe(2000);
    expect(queue[0]?.durationMs).toBe(2400);
  });

  it("caps visible queue at MAX_VISIBLE_TOASTS and drops oldest entries", () => {
    let queue: ToastMessage[] = [];
    for (let i = 1; i <= MAX_VISIBLE_TOASTS + 2; i++) {
      queue = enqueueToast(queue, {
        id: `t${i}`,
        kind: "info",
        text: `Notice ${i}`,
        createdAt: i * 100,
      });
    }

    expect(queue).toHaveLength(MAX_VISIBLE_TOASTS);
    expect(queue.map((t) => t.id)).toEqual(["t3", "t4", "t5"]);

    const afterRemove = removeToast(queue, "t4");
    expect(afterRemove.map((t) => t.id)).toEqual(["t3", "t5"]);
  });
});
