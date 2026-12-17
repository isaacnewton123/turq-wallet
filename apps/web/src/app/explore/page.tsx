import { Suspense } from "react";
import { ExploreView } from "@/components/views/explore-view";

export default function ExplorePage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Explore dApps…
        </div>
      }
    >
      <ExploreView />
    </Suspense>
  );
}
