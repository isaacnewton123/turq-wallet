export const WALLET_APP_NAME = "Turq Wallet";
export const WALLET_TITLE_TEMPLATE = `%s | ${WALLET_APP_NAME}`;

export type WalletRoutePath =
  "/" | "/send" | "/explore" | "/agents" | "/audit" | "/settings" | "/pair" | "/approve";

export const WALLET_ROUTE_TITLES: Readonly<Record<WalletRoutePath, string>> = Object.freeze({
  "/": "Portfolio",
  "/send": "Send",
  "/explore": "Explore",
  "/agents": "AI Assistants",
  "/audit": "Safety Check & Upgrade",
  "/settings": "Settings",
  "/pair": "Pair Assistant",
  "/approve": "Approve Request",
});

export function formatWalletDocumentTitle(routeOrTitle: string): string {
  const viewTitle =
    routeOrTitle in WALLET_ROUTE_TITLES
      ? WALLET_ROUTE_TITLES[routeOrTitle as WalletRoutePath]
      : routeOrTitle;
  return `${viewTitle} | ${WALLET_APP_NAME}`;
}
