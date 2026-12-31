/**
 * Shared approval review mocks and async client render helper for tests across
 * `@turq/wallet-ui`, `apps/web`, and `apps/extension`.
 *
 * Intentionally avoids importing `vitest` or `react-dom` so it stays compatible
 * across packages running different Vitest / React patch versions. Pass
 * `createRoot` and `act` from the calling test package and `vi.fn(...)` spies
 * where assertions on callbacks are needed.
 */

import React from "react";
import { serializeFakeNode, setupFakeDom } from "./dom-shim";
import { TEST_WALLET_C } from "./soroban-fixtures";

export interface MockFullReviewScaffoldProps {
  children?: React.ReactNode;
  footer?: React.ReactNode;
  testId?: string;
}

export function MockFullReviewScaffold({
  children,
  footer,
  testId = "full-approval-screen",
}: MockFullReviewScaffoldProps) {
  return (
    <div data-testid={testId}>
      {children}
      {footer}
    </div>
  );
}

export interface UnlockedWalletContextMockOptions {
  walletCAddress?: string | (() => string);
  publicKeyHex?: string;
  announceNotice?: (...args: unknown[]) => void;
}

export function createUnlockedWalletContextMock(options: UnlockedWalletContextMockOptions = {}) {
  const resolveWalletCAddress = () =>
    typeof options.walletCAddress === "function"
      ? options.walletCAddress()
      : (options.walletCAddress ?? TEST_WALLET_C);
  const publicKeyHex = options.publicKeyHex ?? "aa".repeat(32);
  const announceNotice = options.announceNotice ?? (() => {});

  return {
    useWalletAuth: () => ({
      status: "unlocked" as const,
      identity: {
        c_address: resolveWalletCAddress(),
        public_key_hex: publicKeyHex,
      },
    }),
    useWalletActions: () => ({
      announceNotice,
    }),
  };
}

export interface AsyncClientRoot {
  render(children: React.ReactNode): void;
  unmount(): void;
}

export interface RenderAsyncClientMarkupOptions {
  createRoot: (container: HTMLElement) => AsyncClientRoot;
  act: (callback: () => Promise<void>) => Promise<void>;
  windowOverrides?: Record<string, unknown>;
}

export async function renderAsyncClientMarkup(
  element: React.ReactElement,
  options: RenderAsyncClientMarkupOptions,
): Promise<string> {
  const { createRoot, act, windowOverrides } = options;
  const dom = setupFakeDom(windowOverrides ? { windowOverrides } : undefined);
  const root = createRoot(dom.container as unknown as HTMLElement);
  try {
    await act(async () => {
      root.render(element);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return dom.container.childNodes.map(serializeFakeNode).join("");
  } finally {
    await act(async () => {
      root.unmount();
    });
    dom.cleanup();
  }
}
