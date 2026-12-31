import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_COPY_RESET_MS,
  useCopyToClipboard,
  type UseCopyToClipboardOptions,
  type UseCopyToClipboardResult,
} from "../use-copy-to-clipboard";
import { setupFakeDom, type FakeDomEnv } from "../../testing/dom-shim";

describe("useCopyToClipboard", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    dom = setupFakeDom();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function mountHook<K extends string = string>(options?: UseCopyToClipboardOptions<K>) {
    let latest!: UseCopyToClipboardResult<K>;
    function Harness() {
      latest = useCopyToClipboard<K>(options);
      return null;
    }
    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    return {
      get current() {
        return latest;
      },
      unmount: async () => {
        if (root) {
          await act(async () => {
            root?.unmount();
          });
          root = null;
        }
      },
    };
  }

  it("resolves to copied on success, calls onSuccess, and resets after resetMs", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSuccess = vi.fn();
    const onError = vi.fn();

    const hook = mountHook({ resetMs: 1200, onSuccess, onError });
    expect(hook.current.status).toBe("idle");
    expect(hook.current.copied).toBe(false);

    let ok = false;
    await act(async () => {
      ok = await hook.current.copy("hello-world");
    });

    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello-world");
    expect(hook.current.status).toBe("copied");
    expect(hook.current.copied).toBe(true);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1199);
    });
    expect(hook.current.status).toBe("copied");

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(hook.current.status).toBe("idle");
    expect(hook.current.copied).toBe(false);
  });

  it("resets the pending timer on rapid repeat clicks", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const hook = mountHook({ resetMs: DEFAULT_COPY_RESET_MS });

    await act(async () => {
      await hook.current.copy("first");
    });
    expect(hook.current.status).toBe("copied");

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(hook.current.status).toBe("copied");

    await act(async () => {
      await hook.current.copy("second");
    });
    expect(hook.current.status).toBe("copied");

    // 1000ms after the second click (2000ms after the first), status should still be copied
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(hook.current.status).toBe("copied");

    // Remaining 800ms elapses -> resets to idle
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    expect(hook.current.status).toBe("idle");
  });

  it("clears the active timer on unmount without leaving pending timers", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

    const hook = mountHook({ resetMs: 1800 });

    await act(async () => {
      await hook.current.copy("to-unmount");
    });
    expect(vi.getTimerCount()).toBe(1);

    await hook.unmount();

    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    clearTimeoutSpy.mockRestore();
  });

  it("enters error state and calls onError when navigator.clipboard is missing", async () => {
    vi.stubGlobal("navigator", {});
    const onSuccess = vi.fn();
    const onError = vi.fn();

    const hook = mountHook({ resetMs: 1800, onSuccess, onError });

    let ok = true;
    await act(async () => {
      ok = await hook.current.copy("missing-api");
    });

    expect(ok).toBe(false);
    expect(hook.current.status).toBe("error");
    expect(hook.current.error).toBe(true);
    expect(hook.current.copied).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);

    await act(async () => {
      vi.advanceTimersByTime(1800);
    });
    expect(hook.current.status).toBe("idle");
  });

  it("enters error state and calls onError when writeText rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Permission denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSuccess = vi.fn();
    const onError = vi.fn();

    const hook = mountHook({ onSuccess, onError });

    let ok = true;
    await act(async () => {
      ok = await hook.current.copy("denied");
    });

    expect(ok).toBe(false);
    expect(hook.current.status).toBe("error");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe("Permission denied");
  });

  it("supports keyed multi-target state for views with multiple copy controls", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSuccess = vi.fn();

    const hook = mountHook<"cli" | "xdr">({ onSuccess });

    await act(async () => {
      await hook.current.copy("stellar tx ...", "cli");
    });

    expect(hook.current.activeKey).toBe("cli");
    expect(hook.current.getStatus("cli")).toBe("copied");
    expect(hook.current.isCopied("cli")).toBe(true);
    expect(hook.current.getStatus("xdr")).toBe("idle");
    expect(onSuccess).toHaveBeenCalledWith("cli");

    await act(async () => {
      await hook.current.copy("AAAA_XDR", "xdr");
    });

    expect(hook.current.activeKey).toBe("xdr");
    expect(hook.current.getStatus("cli")).toBe("idle");
    expect(hook.current.getStatus("xdr")).toBe("copied");
    expect(onSuccess).toHaveBeenCalledWith("xdr");
  });
});
