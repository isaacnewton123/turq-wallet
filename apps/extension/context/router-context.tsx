import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type RoutePath =
  | "/"
  | "/send"
  | "/explore"
  | "/agents"
  | "/audit"
  | "/settings"
  | "/pair"
  | "/approve"
  | "/connect-preview";

export interface ParsedRoute {
  pathname: RoutePath;
  searchParams: URLSearchParams;
  full: string;
}

const VALID_PATHS = new Set<string>([
  "/",
  "/send",
  "/explore",
  "/agents",
  "/audit",
  "/settings",
  "/pair",
  "/approve",
  "/connect-preview",
]);

function parseHash(rawHash: string): ParsedRoute {
  const cleaned = rawHash.replace(/^#/, "");
  const [rawPath, rawQuery = ""] = cleaned.split("?");
  const normalizedPath = rawPath && VALID_PATHS.has(rawPath) ? (rawPath as RoutePath) : "/";
  const searchParams = new URLSearchParams(rawQuery);
  const full = rawQuery ? `${normalizedPath}?${rawQuery}` : normalizedPath;
  return { pathname: normalizedPath, searchParams, full };
}

interface RouterContextValue {
  pathname: RoutePath;
  searchParams: URLSearchParams;
  fullPath: string;
  push: (href: string) => void;
  replace: (href: string) => void;
}

const RouterContext = createContext<RouterContextValue | null>(null);

export function ExtensionRouterProvider({ children }: { children: React.ReactNode }) {
  const [route, setRoute] = useState<ParsedRoute>(() =>
    typeof window !== "undefined" ? parseHash(window.location.hash) : parseHash(""),
  );

  useEffect(() => {
    const onHashChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((href: string, mode: "push" | "replace") => {
    const normalized = href.startsWith("/") ? href : `/${href}`;
    const parsed = parseHash(normalized);
    if (typeof window !== "undefined") {
      const nextHash = `#${parsed.full}`;
      if (mode === "replace") {
        window.history.replaceState(null, "", nextHash);
      } else {
        window.history.pushState(null, "", nextHash);
      }
    }
    setRoute(parsed);
  }, []);

  const push = useCallback((href: string) => navigate(href, "push"), [navigate]);
  const replace = useCallback((href: string) => navigate(href, "replace"), [navigate]);

  const value = useMemo<RouterContextValue>(
    () => ({
      pathname: route.pathname,
      searchParams: route.searchParams,
      fullPath: route.full,
      push,
      replace,
    }),
    [push, replace, route],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useExtensionRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error("useExtensionRouter must be used inside <ExtensionRouterProvider>");
  }
  return ctx;
}

interface ExtLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
}

export function ExtLink({ href, onClick, children, ...props }: ExtLinkProps) {
  const router = useExtensionRouter();
  const isExternal = /^https?:\/\//i.test(href);
  if (isExternal) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick} {...props}>
        {children}
      </a>
    );
  }
  return (
    <a
      href={`#${href.startsWith("/") ? href : `/${href}`}`}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          return;
        }
        e.preventDefault();
        router.push(href);
      }}
      {...props}
    >
      {children}
    </a>
  );
}
