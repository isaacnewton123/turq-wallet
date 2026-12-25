import { Suspense } from "react";
import { ExploreView } from "@/components/views/explore-view";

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
