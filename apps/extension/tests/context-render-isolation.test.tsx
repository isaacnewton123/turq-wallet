import React, { act, memo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  useOptionalPlatformServices,
  usePlatformNavigation,
  usePlatformServices,
  type PlatformServicesContextValue,
} from "@turq/wallet-ui";
import { setupFakeDom as installFakeDom } from "@turq/wallet-ui/testing/dom-shim";
import { ExtensionPlatformProvider } from "@/components/extension-platform-provider";
import { ExtensionRouterProvider, useExtensionRouter } from "@/context/router-context";

function setupFakeDom() {
  const location = { hash: "#/" };
  const dom = installFakeDom({
    windowOverrides: {
      location,
      history: {
        pushState: (_s: unknown, _t: string, url: string) => {
          location.hash = url;
        },
        replaceState: (_s: unknown, _t: string, url: string) => {
          location.hash = url;
        },
      },
    },
  });
  const root: Root = createRoot(dom.container as unknown as Element);
  return {
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      dom.cleanup();
    },
  };
}

describe("ExtensionPlatformProvider render isolation", () => {
  let env: ReturnType<typeof setupFakeDom>;

  beforeEach(() => {
    env = setupFakeDom();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it("keeps PlatformServicesContext referentially stable across extension route transitions without re-rendering service-only consumers", async () => {
    const serviceRefs: PlatformServicesContextValue[] = [];
    let serviceRenders = 0;
    let optionalServiceRenders = 0;
    let navRenders = 0;
    let latestFullPath = "";
    let pushRoute!: (href: string) => void;

    const ServiceOnlyConsumer = memo(function ServiceOnlyConsumer() {
      const ctx = usePlatformServices();
      serviceRefs.push(ctx);
      serviceRenders += 1;
      return React.createElement("span", null, ctx.surface.surface);
    });

    const OptionalServiceConsumer = memo(function OptionalServiceConsumer() {
      const ctx = useOptionalPlatformServices();
      optionalServiceRenders += 1;
      return React.createElement("span", null, String(ctx?.surface.isCompact ?? false));
    });

    const NavConsumer = memo(function NavConsumer() {
      const nav = usePlatformNavigation();
      const router = useExtensionRouter();
      pushRoute = router.push;
      navRenders += 1;
      latestFullPath = nav.fullPath;
      return React.createElement("span", null, nav.fullPath);
    });

    await act(async () => {
      env.root.render(
        <ExtensionRouterProvider>
          <ExtensionPlatformProvider surface="popup">
            <ServiceOnlyConsumer />
            <OptionalServiceConsumer />
            <NavConsumer />
          </ExtensionPlatformProvider>
        </ExtensionRouterProvider>,
      );
    });

    expect(serviceRenders).toBe(1);
    expect(optionalServiceRenders).toBe(1);
    expect(navRenders).toBe(1);
    expect(latestFullPath).toBe("/");

    await act(async () => {
      pushRoute("/send");
    });

    await act(async () => {
      pushRoute("/agents?tab=pending");
    });

    expect(latestFullPath).toBe("/agents?tab=pending");
    expect(navRenders).toBe(3);
    expect(serviceRenders).toBe(1);
    expect(optionalServiceRenders).toBe(1);
    expect(serviceRefs).toHaveLength(1);
    expect(serviceRefs[0]!.surface).toEqual({ surface: "popup", isCompact: true });
  });
});
