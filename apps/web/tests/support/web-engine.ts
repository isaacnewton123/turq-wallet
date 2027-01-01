import type { WebEngine } from "@e2e-dev/web";

const WEB_ENGINE_SYMBOL = Symbol.for("turq.e2e.webEngine");

export function registerWebEngine(engine: WebEngine): void {
  (globalThis as Record<symbol, unknown>)[WEB_ENGINE_SYMBOL] = engine;
}

export function getRegisteredWebEngine(): WebEngine | undefined {
  return (globalThis as Record<symbol, unknown>)[WEB_ENGINE_SYMBOL] as WebEngine | undefined;
}
