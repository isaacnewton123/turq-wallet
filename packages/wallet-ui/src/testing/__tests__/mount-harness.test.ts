import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createFakeDomMount } from "../mount-harness";

describe("shared FakeDOM mount harness", () => {
  it("installs fake DOM globals with windowOverrides, mounts a root, and cleans up idempotently", async () => {
    const g = globalThis as Record<string, unknown>;
    const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");

    const env = createFakeDomMount(
      { createRoot, act },
      { windowOverrides: { location: { origin: "http://localhost:3000" } } },
    );

    try {
      expect(g.window).toBe(env.win);
      expect(g.document).toBe(env.doc);
      expect((env.win.location as { origin: string }).origin).toBe("http://localhost:3000");

      await act(async () => {
        env.root.render("mounted");
      });
      expect(env.container.textContent).toBe("mounted");
    } finally {
      await env.cleanup();
      await env.cleanup();
    }

    expect(Object.prototype.hasOwnProperty.call(g, "window")).toBe(hadWindow);
  });

  it("restores fake DOM globals even if unmount throws", async () => {
    const g = globalThis as Record<string, unknown>;
    const hadDocument = Object.prototype.hasOwnProperty.call(g, "document");
    const unmount = vi.fn(() => {
      throw new Error("unmount failed");
    });

    const env = createFakeDomMount({
      createRoot: () => ({ unmount }),
      act: async (cb) => {
        await cb();
      },
    });

    await expect(env.cleanup()).rejects.toThrow("unmount failed");
    expect(unmount).toHaveBeenCalledTimes(1);
    expect(Object.prototype.hasOwnProperty.call(g, "document")).toBe(hadDocument);
  });
});
