import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { FakeDomOptions } from "@turq/wallet-ui/testing/dom-shim";
import { createFakeDomMount, type FakeDomMountEnv } from "@turq/wallet-ui/testing/mount-harness";

export type PulseMountEnv = FakeDomMountEnv<Root>;

export interface PulseMountOptions extends FakeDomOptions {
  /**
   * When true (default), merges standard Pulse browser globals (`location`,
   * `matchMedia`, `addEventListener`, `removeEventListener`, `CSS.supports`)
   * before caller `windowOverrides`. Set to false to keep bare `setupFakeDom()`
   * defaults.
   */
  includePulseWindowDefaults?: boolean;
}

export function createPulseDefaultWindowOverrides(): Record<string, unknown> {
  return {
    location: { origin: "https://pulse.turqwallet.xyz", hostname: "pulse.turqwallet.xyz" },
    matchMedia: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    CSS: { supports: () => false },
  };
}

export function createPulseDomMount(options: PulseMountOptions = {}): PulseMountEnv {
  const { includePulseWindowDefaults = true, windowOverrides, ...restOptions } = options;
  const mergedWindowOverrides = includePulseWindowDefaults
    ? {
        ...createPulseDefaultWindowOverrides(),
        ...windowOverrides,
      }
    : windowOverrides;

  return createFakeDomMount(
    { createRoot, act },
    {
      ...restOptions,
      ...(mergedWindowOverrides ? { windowOverrides: mergedWindowOverrides } : {}),
    },
  );
}
