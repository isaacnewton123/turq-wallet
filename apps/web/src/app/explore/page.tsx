import type { Metadata } from "next";
import { Suspense } from "react";
import { ExploreView } from "@turq/wallet-ui/views/explore-view";

export const metadata: Metadata = {
  title: "Explore",
};

export default function ExplorePage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading apps…
        </div>
      }
    >
      <ExploreView />
    </Suspense>
  );
}
