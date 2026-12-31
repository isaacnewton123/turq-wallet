/**
 * Shared FakeDOM + React root mount harness for component tests running in
 * Vitest's `node` environment across `@turq/wallet-ui`, `apps/web`, and
 * `apps/extension`.
 *
 * Intentionally accepts `createRoot` and `act` as parameters instead of
 * importing `react` or `react-dom` directly so workspace packages on different
 * React patch versions (e.g. 19.2.4 vs 19.3.1) bind their own runtime.
 */

import { setupFakeDom, type FakeDocument, type FakeDomOptions, type FakeElement } from "./dom-shim";

export interface MountableReactRoot {
  unmount(): void;
}

export type ActFn = (callback: () => Promise<void>) => Promise<void> | void;

export interface FakeDomMountBindings<TRoot extends MountableReactRoot = MountableReactRoot> {
  createRoot: (container: Element) => TRoot;
  act: ActFn;
}

export interface FakeDomMountEnv<TRoot extends MountableReactRoot = MountableReactRoot> {
  win: Record<string, unknown>;
  doc: FakeDocument;
  container: FakeElement;
  root: TRoot;
  cleanup: () => Promise<void>;
}

export function createFakeDomMount<TRoot extends MountableReactRoot>(
  bindings: FakeDomMountBindings<TRoot>,
  options?: FakeDomOptions,
): FakeDomMountEnv<TRoot> {
  const dom = setupFakeDom(options);
  const root = bindings.createRoot(dom.container as unknown as Element);

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await bindings.act(async () => {
        root.unmount();
      });
    } finally {
      dom.cleanup();
    }
  };

  return {
    win: dom.win,
    doc: dom.doc,
    container: dom.container,
    root,
    cleanup,
  };
}
