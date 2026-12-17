import { Suspense } from "react";
import { PortfolioView } from "@/components/views/portfolio-view";

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Portfolio…
        </div>
      }
    >
      <PortfolioView />
    </Suspense>
  );
}
