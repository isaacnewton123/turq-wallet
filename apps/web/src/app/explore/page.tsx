import type { Metadata } from "next";
import { Suspense } from "react";
import { WALLET_ROUTE_TITLES } from "@turq/wallet-ui/route-titles";
import { ExploreView } from "@turq/wallet-ui/views/explore-view";

export const metadata: Metadata = {
  title: WALLET_ROUTE_TITLES["/explore"],
};

export default function ExplorePage() {
  return (
    <Suspense fallback={<div className="surface-sheet p-6 text-sm text-muted">Loading apps…</div>}>
      <ExploreView />
    </Suspense>
  );
}
